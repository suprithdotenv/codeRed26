"""Read-only observability adapters (PDF §7): Prometheus, Loki, Jaeger, Kubernetes API.
Each returns a SourceOutcome with a truthful state (PDF §9.2) and normalised EvidenceDraft records (PDF §8.1).

  OK       data retrieved
  EMPTY    query ran, nothing matched   -> NOT "service healthy"
  ERROR    query failed / source down   -> NOT "service failed"
  SAMPLED  partial telemetry (result truncated by a bound, or part of the call path is not instrumented)

Safety: HTTP GET only; every query is a fixed template or an allow-listed, validated parameter; windows and
result sizes are bounded; every text field passes through redaction before it leaves this module."""
from __future__ import annotations

import json
import time
import re
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from statistics import median
from urllib.parse import quote, urlencode

import httpx

from app.core.config import Settings
from app.schemas.common import SourceState
from app.services import detection as det
from app.services.prom import CATALOG, query_range
from app.services.redaction import redact

MAX_WINDOW = timedelta(minutes=60)
LOG_ERROR_RE = ("(?i)(error|fail|timeout|timed out|exception|refused|unavailable|panic|exhaust|oom|killed|denied|"
                "unable|cannot|crash|deadline|reset by peer|too many)")
_SVC = re.compile(r"^[a-z0-9-]{1,60}$")
_TEXT = re.compile(r"^[A-Za-z0-9 _.:/=-]{2,60}$")


@dataclass
class EvidenceDraft:
    source: str
    kind: str
    source_record_id: str
    service: str | None
    timestamp: datetime
    content: str
    source_ref: str
    query: str
    value: float | None = None
    unit: str | None = None
    metric: str | None = None
    trace_id: str | None = None
    relevance: float = 0.0
    meta: dict = field(default_factory=dict)


@dataclass
class SourceOutcome:
    source: str
    label: str
    state: SourceState
    detail: str
    query: str
    start: datetime
    end: datetime
    records: list[EvidenceDraft] = field(default_factory=list)


def _clip(s: Settings, text: str) -> str:
    text = redact(text)
    return text if len(text) <= s.max_evidence_chars else text[: s.max_evidence_chars] + "…[truncated]"


def _iso(t: datetime) -> str:
    return t.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _bound(start: datetime, end: datetime) -> tuple[datetime, datetime]:
    if end - start > MAX_WINDOW:
        start = end - MAX_WINDOW
    return start, end


def _get(s: Settings, url: str, **kw) -> httpx.Response:
    """GET only, by construction. One retry on a transient failure (5xx / timeout / connection) — safe because GET is idempotent."""
    for attempt in (0, 1):
        try:
            r = httpx.get(url, timeout=s.source_probe_timeout_s * 5, **kw)
            if r.status_code >= 500 and attempt == 0:
                time.sleep(0.5)
                continue
            return r
        except (httpx.TimeoutException, httpx.TransportError):
            if attempt == 1:
                raise
            time.sleep(0.5)
    raise RuntimeError("unreachable")


def _why(e: Exception) -> str:
    """Short, non-sensitive failure description including the HTTP status when there is one."""
    if isinstance(e, httpx.HTTPStatusError):
        return f"HTTP {e.response.status_code}"
    return type(e).__name__


# ------------------------------------------------------------------ Prometheus
def fetch_metrics(s: Settings, services: list[str], start: datetime, end: datetime, env: str,
                  metrics: list[str] | None = None, label: str = "metrics") -> SourceOutcome:
    start, end = _bound(start, end)
    names = metrics or list(CATALOG)
    lookback = start - timedelta(minutes=30)
    out = SourceOutcome("prometheus", label, SourceState.EMPTY, "", "", start, end)
    errors, empties, queries = [], [], []
    for name in names:
        m = CATALOG[name]
        queries.append(m.promql)
        r = query_range(s, m.promql, lookback, end, s.poll_interval_s)
        if r.state == SourceState.ERROR:
            errors.append(f"{name}: {r.detail}")
            continue
        for svc in services:
            pts = r.series.get(svc)
            if not pts:
                empties.append(f"{svc}/{name}")
                continue
            pre = [v for t, v in pts if t < start]
            win = [(t, v) for t, v in pts if start <= t <= end]
            if not win:
                empties.append(f"{svc}/{name}")
                continue
            pick = min if m.direction == "down" else max
            pt, pv = pick(win, key=lambda x: x[1])
            last_t, last_v = win[-1]
            base = det.compute_baseline(pre, m.scale_floor) if pre else None
            z = det.robust_z(pv, base) if base else None
            rel = 0.15 if z is None else min(1.0, abs(z) / 12.0)
            bl = f"baseline median {base.median:.3g} {m.unit} over the preceding {len(pre)} samples" if base else \
                 "no baseline (too little history before the window)"
            ext = "minimum" if m.direction == "down" else "peak"
            content = (f"{m.label} for {svc}: {ext} {pv:.4g} {m.unit} at {_iso(pt)}; last {last_v:.4g} {m.unit} at {_iso(last_t)}; "
                       f"{bl}" + (f"; robust z={z:.1f}" if z is not None else ""))
            ref = f"{s.prometheus_url.rstrip('/')}/api/v1/query_range?" + urlencode(
                {"query": m.promql, "start": int(lookback.timestamp()), "end": int(end.timestamp()), "step": s.poll_interval_s})
            out.records.append(EvidenceDraft(
                "prometheus", "metric", f"{name}:{svc}@{_iso(pt)}", svc, pt, _clip(s, content), ref, m.promql,
                value=pv, unit=m.unit, metric=name, relevance=round(rel, 3),
                meta={"extreme": ext, "last_value": last_v, "last_at": _iso(last_t), "baseline_median": base.median if base else None,
                      "z": z, "window_samples": len(win)}))
    out.query = " | ".join(queries[:3]) + (" …" if len(queries) > 3 else "")
    if out.records:
        out.state = SourceState.OK
        notes = []
        if errors:
            notes.append(f"{len(errors)} metric queries failed ({'; '.join(errors[:2])})")
            out.state = SourceState.SAMPLED  # partial metric coverage
        if empties:
            notes.append(f"no samples for {len(empties)} service/metric pairs (e.g. {', '.join(empties[:3])}); "
                         "span-derived metrics do not exist for services without tracing")
        out.detail = f"{len(out.records)} metric summaries" + ("; " + "; ".join(notes) if notes else "")
    elif errors:
        out.state, out.detail = SourceState.ERROR, "; ".join(errors[:3]) + ". This is not evidence about the services."
    else:
        out.state, out.detail = SourceState.EMPTY, "Queries ran; no samples in window. This does not mean the services are healthy."
    return out


# ------------------------------------------------------------------ Loki
def _logql_filter(contains: str | None) -> str:
    if contains is None:
        return f'|~ "{LOG_ERROR_RE}"'
    if not _TEXT.match(contains):
        raise ValueError("log filter text must be 2-60 chars of [A-Za-z0-9 _.:/=-]")
    return f'|= "{contains}"'


def _norm_line(line: str) -> str:
    """A line with numbers, hex and long ids blanked, so repeated request lines collapse to one representative."""
    return re.sub(r"0x[0-9a-fA-F]+|[0-9a-fA-F-]{16,}|\d+", "#", line)[:90]


def _loki_get(s: Settings, path: str, params: dict) -> dict:
    r = _get(s, s.loki_url.rstrip("/") + path, params=params)
    r.raise_for_status()
    return r.json()


def _loki_failure(service: str, e: Exception) -> str:
    """Tell an unreachable Loki apart from a query Loki rejected: they mean different things to the engineer."""
    if isinstance(e, httpx.HTTPStatusError) and e.response.status_code < 500:
        return f"Loki query failed ({_why(e)}): Loki rejected the query. This is not evidence about {service}."
    return f"Loki is unavailable ({_why(e)}). This is not evidence about {service}."


def fetch_logs(s: Settings, service: str, start: datetime, end: datetime, env: str, contains: str | None = None,
               limit: int = 25) -> SourceOutcome:
    """Logs for one service in the incident window.

    Priority 1 is lines that look like errors (or lines containing `contains`). Most Online Boutique services log ordinary request lines, and
    many faults (probe failures, CPU throttling, restarts) leave no error wording in the application log, so an error-only query returns
    nothing even though Loki holds thousands of lines. When the priority query does not fill the limit, a de-duplicated sample of the
    window's other lines is added as CONTEXT, each marked as such. Nothing is invented: every record is a stored Loki line."""
    if not _SVC.match(service):
        raise ValueError("invalid service id")
    start, end = _bound(start, end)
    limit = max(1, min(limit, 50))
    base = f'{{service_name="{service}"}}'
    q = f"{base} {_logql_filter(contains)}"
    label = f"logs: {service}" + (f' contains "{contains}"' if contains else " (error-like lines)")
    out = SourceOutcome("loki", label, SourceState.EMPTY, "", q, start, end)
    span = {"start": int(start.timestamp() * 1e9), "end": int(end.timestamp() * 1e9), "direction": "backward"}
    try:
        body = _loki_get(s, "/loki/api/v1/query_range", {"query": q, "limit": limit, **span})
    except (httpx.HTTPError, ValueError) as e:
        out.state, out.detail = SourceState.ERROR, _loki_failure(service, e)
        return out
    rows = []
    for stream in body.get("data", {}).get("result", []):
        for ts, line in stream["values"]:
            rows.append((int(ts), line, stream["stream"], "match"))
    rows.sort(key=lambda x: -x[0])
    rows = rows[:limit]
    matched = len(rows)
    context_added = 0
    total: int | None = None
    if contains is None:                       # the automatic pass: also learn how many lines exist, and add context if the priority query is thin
        try:
            secs = max(1, int((end - start).total_seconds()))
            cnt = _loki_get(s, "/loki/api/v1/query", {"query": f"sum(count_over_time({base}[{secs}s]))", "time": int(end.timestamp() * 1e9)})
            res = cnt.get("data", {}).get("result", [])
            total = int(float(res[0]["value"][1])) if res else 0
        except (httpx.HTTPError, ValueError, KeyError, IndexError):
            total = None                       # the count is a nicety; its failure never hides the lines themselves
        if matched < limit and total != 0:
            try:
                ctx = _loki_get(s, "/loki/api/v1/query_range", {"query": base, "limit": 200, **span})
                have = {_norm_line(r[1]) for r in rows}
                extra = []
                for stream in ctx.get("data", {}).get("result", []):
                    for ts, line in stream["values"]:
                        extra.append((int(ts), line, stream["stream"], "context"))
                extra.sort(key=lambda x: -x[0])
                taken = {r[0] for r in rows}
                for r in extra:
                    k = _norm_line(r[1])
                    if r[0] in taken or k in have:
                        continue
                    have.add(k); taken.add(r[0]); rows.append(r); context_added += 1
                    if len(rows) >= limit:
                        break
            except (httpx.HTTPError, ValueError, KeyError):
                pass                           # context is optional; the error-line result stands on its own
    for ts, line, labels, kind in sorted(rows, key=lambda x: -x[0]):
        t = datetime.fromtimestamp(ts / 1e9, timezone.utc)
        pod = labels.get("k8s_pod_name", "?")
        ref = f"{s.loki_url.rstrip('/')}/loki/api/v1/query_range?" + urlencode({"query": q if kind == "match" else base, "start": ts - 1, "end": ts + 1, "limit": 5})
        errorish = bool(re.search(r"(?i)error|fail|panic|exhaust|oom|killed|crash", line))
        rel = 0.75 if errorish else (0.55 if kind == "match" else 0.3)
        out.records.append(EvidenceDraft("loki", "log", f"{pod}@{ts}", service, t, _clip(s, line), ref, q if kind == "match" else base,
                                         relevance=rel, meta={"pod": pod, "ts_ns": ts, "matched": kind, "window_lines": total}))
    seen = f" Loki holds {total} line(s) for {service} in this window." if total is not None else ""
    if not out.records:
        out.detail = (f"Query ran; Loki returned no log lines for {service} in the window.{seen} This does not mean {service} worked "
                      "correctly (the service may have been silent, or its logs may not be collected).")
    elif context_added and not matched:
        out.state, out.detail = SourceState.OK, (f"No error-like lines for {service}, so {context_added} representative ordinary line(s) are included as context, "
                                                 f"marked as such.{seen} Absence of error text is not proof of health.")
    elif context_added:
        out.state, out.detail = SourceState.OK, f"{matched} error-like line(s) plus {context_added} context line(s).{seen}"
    elif len(rows) >= limit:
        out.state, out.detail = SourceState.SAMPLED, f"{len(out.records)} lines returned; the per-query limit ({limit}) was reached, more may exist.{seen}"
    else:
        out.state, out.detail = SourceState.OK, f"{len(out.records)} matching lines.{seen}"
    return out


# ------------------------------------------------------------------ Jaeger
def _jaeger_services(s: Settings) -> set[str] | None:
    try:
        r = _get(s, s.jaeger_url.rstrip("/") + "/api/services")
        r.raise_for_status()
        return set(r.json().get("data") or [])
    except (httpx.HTTPError, ValueError):
        return None


def fetch_traces(s: Settings, service: str, start: datetime, end: datetime, env: str, related: list[str] | None = None,
                 errors_only: bool = False, min_duration_ms: float | None = None, limit: int = 8) -> SourceOutcome:
    if not _SVC.match(service):
        raise ValueError("invalid service id")
    start, end = _bound(start, end)
    limit = max(1, min(limit, 20))
    label = f"traces: {service}" + (" (errors)" if errors_only else "")
    qd = {"service": service, "start": int(start.timestamp() * 1e6), "end": int(end.timestamp() * 1e6), "limit": 60}
    if errors_only:
        qd["tags"] = json.dumps({"error": "true"})
    if min_duration_ms:
        qd["minDuration"] = f"{int(min_duration_ms)}ms"
    out = SourceOutcome("jaeger", label, SourceState.EMPTY, "", "GET /api/traces?" + urlencode(qd), start, end)
    try:
        r = _get(s, s.jaeger_url.rstrip("/") + "/api/traces", params=qd)
        r.raise_for_status()
        traces = r.json().get("data") or []
    except (httpx.HTTPError, ValueError) as e:
        out.state, out.detail = SourceState.ERROR, f"Jaeger query failed ({_why(e)}). This is not evidence about {service}."
        return out
    known = _jaeger_services(s)
    untraced = sorted(x for x in (related or []) if known is not None and x not in known and x != "loadgenerator")

    def summarise(t: dict):
        procs = {k: v["serviceName"] for k, v in t["processes"].items()}
        spans = t["spans"]
        errs = [sp for sp in spans if any(tg["key"] == "error" and tg["value"] in (True, "true") for tg in sp.get("tags", []))]
        longest = max(spans, key=lambda sp: sp["duration"])
        start_us = min(sp["startTime"] for sp in spans)
        total_ms = (max(sp["startTime"] + sp["duration"] for sp in spans) - start_us) / 1000
        return procs, spans, errs, longest, start_us, total_ms

    ranked = []
    for t in traces:
        procs, spans, errs, longest, start_us, total_ms = summarise(t)
        ranked.append((bool(errs), total_ms, t, procs, spans, errs, longest, start_us))
    ranked.sort(key=lambda x: (not x[0], -x[1]))
    for has_err, total_ms, t, procs, spans, errs, longest, start_us in ranked[:limit]:
        tid = t["traceID"]
        svcs = sorted(set(procs.values()))
        lsvc = procs[longest["processID"]]
        content = (f"Trace {tid}: {len(spans)} spans across {', '.join(svcs)}; total {total_ms:.1f} ms; slowest span "
                   f"{lsvc} {longest['operationName']} {longest['duration']/1000:.1f} ms"
                   + (f"; {len(errs)} error span(s): " + ", ".join(sorted({f'{procs[e['processID']]} {e['operationName']}' for e in errs})[:3]) if errs else "; no error spans"))
        out.records.append(EvidenceDraft(
            "jaeger", "trace", tid, service, datetime.fromtimestamp(start_us / 1e6, timezone.utc), _clip(s, content),
            f"{s.jaeger_url.rstrip('/')}/api/traces/{tid}", out.query, value=total_ms, unit="ms", trace_id=tid,
            relevance=0.9 if has_err else min(0.8, 0.3 + total_ms / 5000),
            meta={"services": svcs, "span_count": len(spans), "error_spans": len(errs), "slowest_service": lsvc,
                  "slowest_operation": longest["operationName"], "slowest_ms": longest["duration"] / 1000}))
    truncated = len(traces) >= 60
    if not out.records:
        out.detail = (f"No traces for {service} in the window. This does not mean no request failed: traces may be sampled, "
                      "delayed or lost" + (f"; no tracing from: {', '.join(untraced)}" if untraced else ""))
        if untraced:
            out.state = SourceState.SAMPLED
    elif untraced or truncated:
        out.state = SourceState.SAMPLED
        why = []
        if untraced:
            why.append(f"services with no trace data (not instrumented or not exporting): {', '.join(untraced)}")
        if truncated:
            why.append("trace search limit reached")
        out.detail = f"{len(out.records)} traces summarised; partial: " + "; ".join(why) + ". A missing trace is not proof of no failure."
    else:
        out.state, out.detail = SourceState.OK, f"{len(out.records)} traces summarised"
    return out


# ------------------------------------------------------------------ Kubernetes
def _k8s(s: Settings, path: str, **params) -> dict:
    r = _get(s, s.kubernetes_url.rstrip("/") + path, params=params or None)
    r.raise_for_status()
    return r.json()


def _ts(v: str | None) -> datetime | None:
    return datetime.fromisoformat(v.replace("Z", "+00:00")) if v else None


def fetch_kubernetes(s: Settings, service: str, start: datetime, end: datetime, env: str,
                     aspects: tuple[str, ...] = ("events", "pods", "rollout")) -> SourceOutcome:
    if not _SVC.match(service):
        raise ValueError("invalid service id")
    start, end = _bound(start, end)
    ns = s.kubernetes_namespace
    out = SourceOutcome("kubernetes", f"kubernetes: {service}", SourceState.EMPTY, "", f"GET {ns}/events,pods,replicasets,deployments for app={service}", start, end)
    if not s.kubernetes_enabled:
        out.state, out.detail = SourceState.ERROR, "Kubernetes integration disabled (TRACE_KUBERNETES_ENABLED=false)"
        return out
    base = s.kubernetes_url.rstrip("/")
    try:
        if "events" in aspects:
            evs = _k8s(s, f"/api/v1/namespaces/{ns}/events")["items"]
            for e in evs:
                name = e["involvedObject"].get("name", "")
                if not (name == service or name.startswith(service + "-")):
                    continue
                t = _ts(e.get("lastTimestamp") or e.get("eventTime") or e.get("firstTimestamp"))
                if t is None or not (start - timedelta(minutes=2) <= t <= end):
                    continue
                warn = e.get("type") == "Warning"
                out.records.append(EvidenceDraft(
                    "kubernetes", "k8s_event", f"event/{e['metadata']['uid']}", service, t,
                    _clip(s, f"Kubernetes {e.get('type')} event on {e['involvedObject'].get('kind')}/{name}: {e.get('reason')} - {e.get('message')} (count {e.get('count', 1)})"),
                    f"{base}/api/v1/namespaces/{ns}/events/{e['metadata']['name']}", out.query,
                    relevance=0.8 if warn else 0.35, meta={"reason": e.get("reason"), "type": e.get("type"), "count": e.get("count", 1)}))
        if "pods" in aspects:
            for p in _k8s(s, f"/api/v1/namespaces/{ns}/pods", labelSelector=f"app={service}")["items"]:
                st = p["status"]
                for c in st.get("containerStatuses", []):
                    last, waiting = c.get("lastState", {}).get("terminated"), c.get("state", {}).get("waiting")
                    bad = bool(waiting) or (last is not None and c["restartCount"] > 0)
                    desc = [f"pod {p['metadata']['name']}: phase {st.get('phase')}, ready={c['ready']}, restarts={c['restartCount']}"]
                    if waiting:
                        desc.append(f"waiting: {waiting.get('reason')}")
                    if last:
                        desc.append(f"last termination: {last.get('reason')} exit code {last.get('exitCode')} at {last.get('finishedAt')}")
                    t = _ts(last.get("finishedAt")) if last else None
                    t = t if (t and start <= t <= end) else end
                    out.records.append(EvidenceDraft(
                        "kubernetes", "k8s_state", f"pod/{p['metadata']['name']}", service, t, _clip(s, "; ".join(desc)),
                        f"{base}/api/v1/namespaces/{ns}/pods/{p['metadata']['name']}", out.query, value=float(c["restartCount"]), unit="count",
                        metric="restart_count", relevance=0.85 if bad and (waiting or (last and start <= _ts(last.get('finishedAt')) <= end)) else 0.3,
                        meta={"restart_count": c["restartCount"], "waiting": (waiting or {}).get("reason"),
                              "last_reason": (last or {}).get("reason"), "last_exit_code": (last or {}).get("exitCode")}))
        if "rollout" in aspects:
            dep = _k8s(s, f"/apis/apps/v1/namespaces/{ns}/deployments/{service}")
            rss = _k8s(s, f"/apis/apps/v1/namespaces/{ns}/replicasets", labelSelector=f"app={service}")["items"]
            hist = sorted(((_ts(r["metadata"]["creationTimestamp"]), int(r["metadata"]["annotations"].get("deployment.kubernetes.io/revision", 0)),
                            r["spec"]["template"]["spec"]["containers"][0]["image"], r["metadata"]["name"]) for r in rss), key=lambda x: x[0])
            if hist:
                latest = hist[-1]
                in_window = [h for h in hist if start - timedelta(minutes=2) <= h[0] <= end]
                st = dep["status"]
                spec_r, avail = dep["spec"].get("replicas"), st.get("availableReplicas", 0)
                if in_window:
                    for t, rev, img, name in in_window:
                        out.records.append(EvidenceDraft(
                            "kubernetes", "k8s_rollout", f"replicaset/{name}", service, t,
                            _clip(s, f"Rollout: Deployment {service} created ReplicaSet {name} (revision {rev}, image {img}) at {_iso(t)}; "
                                     f"desired replicas {spec_r}, available {avail}"),
                            f"{base}/apis/apps/v1/namespaces/{ns}/replicasets/{name}", out.query, relevance=0.9,
                            meta={"revision": rev, "image": img, "rollout_in_window": True}))
                else:
                    t, rev, img, name = latest
                    out.records.append(EvidenceDraft(
                        "kubernetes", "k8s_rollout", f"deployment/{service}", service, t,
                        _clip(s, f"No rollout of {service} within the investigation window ({_iso(start)} to {_iso(end)}). Current revision {rev} "
                                 f"(ReplicaSet {name}, image {img}) was created at {_iso(t)}; desired replicas {spec_r}, available {avail}"),
                        f"{base}/apis/apps/v1/namespaces/{ns}/deployments/{service}", out.query, relevance=0.4,
                        meta={"revision": rev, "image": img, "rollout_in_window": False, "desired": spec_r, "available": avail}))
    except (httpx.HTTPError, ValueError, KeyError) as e:
        status = getattr(getattr(e, "response", None), "status_code", None)
        out.state = SourceState.ERROR
        out.detail = f"Kubernetes API query failed ({type(e).__name__}{f' HTTP {status}' if status else ''}). This is not evidence about {service}."
        out.records = []
        return out
    if out.records:
        out.state, out.detail = SourceState.OK, f"{len(out.records)} records (events, pod state, rollout history)"
    else:
        out.detail = f"No Kubernetes events or workload state found for {service}. Events are only retained about 1 hour."
    return out
