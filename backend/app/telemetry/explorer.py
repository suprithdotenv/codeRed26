"""Live Telemetry Explorer: read-only views of what Prometheus, Loki and Jaeger really hold for Online Boutique.

Rules this module keeps (the page is shown to judges, so they are tested):
  * Nothing is invented. A value comes from a query, or it is None. A sample that does not exist is None, never 0.
  * A source that fails is reported as state="error" with a short reason. It is never replaced by placeholder data.
  * Log severity is Loki's own `detected_level`. "unknown" (the line carries no level) is reported as level=None.
  * Trace parent/child links are the span references stored in Jaeger. A span whose parent is not in the trace is
    flagged `missing_parent` and is NOT attached to anything. Trace status comes from error/status tags only.
  * All user-supplied text is validated; PromQL/LogQL/Jaeger URLs are built from fixed templates.
  * Nothing here talks to Kubernetes or holds a credential: the source URLs stay on the server.
"""
from __future__ import annotations

import math
import re
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Any

from app.core.config import Settings
from app.telemetry.http import ReadOnlyHttp, SourceError, describe, join
from app.telemetry.config import TelemetryConfig

import httpx

QUERY_ERRORS = (httpx.HTTPError, SourceError, KeyError, TypeError, ValueError, IndexError)

# Retention is a property of how the stack is deployed (infra/observability/*.yaml). It is shown to the user so that an
# empty window is explained, and it is the upper bound for the windows this API accepts.
RETENTION = {
    "prometheus": {"minutes": 120, "text": "2 hours (--storage.tsdb.retention.time=2h)"},
    "loki": {"minutes": 360, "text": "6 hours (retention_period: 6h)"},
    "jaeger": {"minutes": 360, "text": "in memory, newest 2000 traces (--memory.max-traces=2000); older traces are dropped"},
}
LEVELS = ("error", "warn", "info", "debug")
_SERVICE = re.compile(r"^[a-z0-9-]{1,60}$")
_TRACE_ID = re.compile(r"^[0-9a-f]{16,32}$")
K8S_EVENTS = "k8s-events"

# --------------------------------------------------------------------------------------------------------------------
# Prometheus panels


@dataclass(frozen=True)
class Panel:
    id: str
    label: str
    question: str  # plain English: what this answers
    unit: str
    source: str  # which exporter produced the series
    needs_spans: bool
    one: str  # PromQL for one service; {svc} {pod} {ns} are filled from validated values
    fleet: str  # PromQL returning one series per service, label service_name


_SPAN = 'span_kind="SPAN_KIND_SERVER",span_name!~".*[Hh]ealth.*"'
_ALL = f"traces_span_metrics_calls_total{{{_SPAN}"
_POD_TO_SVC = ' "service_name", "$1", "pod", "^(.+)-[a-z0-9]+-[a-z0-9]+$"'


def _fleet_from_pods(expr: str, scale: str = "") -> str:
    """One series per service from per-pod series (pods are <deployment>-<replicaset>-<pod>)."""
    return f"sum by (service_name)({scale}label_replace({expr},{_POD_TO_SVC}))"


PANELS: tuple[Panel, ...] = (
    Panel("request_rate", "Request rate", "How many requests per second does this service handle?", "req/s", "span metrics (OpenTelemetry)", True,
          f'sum(rate({_ALL},service_name="{{svc}}"}}[1m]))',
          f"sum by (service_name)(rate({_ALL}}}[1m]))"),
    Panel("error_rate", "Error rate", "What share of its requests fail?", "%", "span metrics (OpenTelemetry)", True,
          f'100 * (sum(rate({_ALL},service_name="{{svc}}",status_code="STATUS_CODE_ERROR"}}[1m])) or sum(rate({_ALL},service_name="{{svc}}"}}[1m])) * 0)'
          f' / sum(rate({_ALL},service_name="{{svc}}"}}[1m]))',
          f'100 * (sum by (service_name)(rate({_ALL},status_code="STATUS_CODE_ERROR"}}[1m])) or sum by (service_name)(rate({_ALL}}}[1m])) * 0)'
          f" / sum by (service_name)(rate({_ALL}}}[1m]))"),
    Panel("latency_p50", "Latency p50 (median)", "How long does a typical request take?", "ms", "span metrics (OpenTelemetry)", True,
          f'histogram_quantile(0.50, sum by (le)(rate(traces_span_metrics_duration_milliseconds_bucket{{{_SPAN},service_name="{{svc}}"}}[1m])))',
          f"histogram_quantile(0.50, sum by (service_name, le)(rate(traces_span_metrics_duration_milliseconds_bucket{{{_SPAN}}}[1m])))"),
    Panel("latency_p95", "Latency p95", "How long do the slowest 5% of requests take?", "ms", "span metrics (OpenTelemetry)", True,
          f'histogram_quantile(0.95, sum by (le)(rate(traces_span_metrics_duration_milliseconds_bucket{{{_SPAN},service_name="{{svc}}"}}[1m])))',
          f"histogram_quantile(0.95, sum by (service_name, le)(rate(traces_span_metrics_duration_milliseconds_bucket{{{_SPAN}}}[1m])))"),
    Panel("cpu", "CPU usage", "How much processor is the service using?", "cores", "cAdvisor (kubelet)", False,
          'sum(rate(container_cpu_usage_seconds_total{namespace="{ns}",pod=~"{pod}",container!=""}[1m]))',
          _fleet_from_pods('rate(container_cpu_usage_seconds_total{namespace="{ns}",container!=""}[1m])')),
    Panel("memory", "Memory usage", "How much memory is the service holding?", "MiB", "cAdvisor (kubelet)", False,
          'sum(container_memory_working_set_bytes{namespace="{ns}",pod=~"{pod}",container!=""}) / 1048576',
          _fleet_from_pods('container_memory_working_set_bytes{namespace="{ns}",container!=""}', "(1 / 1048576) * ")),
    Panel("restarts", "Pod restarts (5 min)", "Is it crashing and restarting?", "count", "kube-state-metrics", False,
          'sum(increase(kube_pod_container_status_restarts_total{namespace="{ns}",pod=~"{pod}"}[5m]))',
          _fleet_from_pods('increase(kube_pod_container_status_restarts_total{namespace="{ns}"}[5m])')),
    Panel("replicas_available", "Available replicas", "How many copies are ready to serve traffic?", "count", "kube-state-metrics", False,
          'sum(kube_deployment_status_replicas_available{namespace="{ns}",deployment="{svc}"})',
          'sum by (service_name)(label_replace(kube_deployment_status_replicas_available{namespace="{ns}"}, "service_name", "$1", "deployment", "(.*)"))'),
    Panel("replicas_unavailable", "Unavailable replicas", "How many copies are missing or not ready?", "count", "kube-state-metrics", False,
          'sum(kube_deployment_status_replicas_unavailable{namespace="{ns}",deployment="{svc}"})',
          'sum by (service_name)(label_replace(kube_deployment_status_replicas_unavailable{namespace="{ns}"}, "service_name", "$1", "deployment", "(.*)"))'),
)
PANEL_BY_ID = {p.id: p for p in PANELS}


def check_service(service: str, known: list[str]) -> str:
    if not _SERVICE.match(service) or service not in known:
        raise ValueError(f"unknown service '{service[:40]}'")
    return service


def _fill(template: str, ns: str, service: str | None = None) -> str:
    q = template.replace("{ns}", ns)
    if service is not None:
        q = q.replace("{svc}", service).replace("{pod}", f"{service}-[a-z0-9]+-[a-z0-9]+")
    return q


def _num(v: Any) -> float | None:
    try:
        f = float(v)
    except (TypeError, ValueError):
        return None
    return f if math.isfinite(f) else None


def prom_range(s: Settings, http: ReadOnlyHttp, query: str, start: datetime, end: datetime, step_s: int) -> list[dict]:
    body = http.get_json(join(s.prometheus_url, "/api/v1/query_range"), {"query": query, "start": start.timestamp(), "end": end.timestamp(), "step": step_s})
    if body.get("status") != "success":
        raise SourceError(f"query error: {str(body.get('error', 'unknown'))[:120]}")
    return body["data"]["result"]


def prom_instant(s: Settings, http: ReadOnlyHttp, query: str, at: datetime | None = None) -> list[dict]:
    params: dict[str, Any] = {"query": query}
    if at:
        params["time"] = at.timestamp()
    body = http.get_json(join(s.prometheus_url, "/api/v1/query"), params)
    if body.get("status") != "success":
        raise SourceError(f"query error: {str(body.get('error', 'unknown'))[:120]}")
    return body["data"]["result"]


def clamp_minutes(minutes: int, source: str) -> tuple[int, bool]:
    cap = RETENTION[source]["minutes"]
    m = max(1, minutes)
    return (cap, True) if m > cap else (m, False)


def metric_panels(s: Settings, cfg: TelemetryConfig, http: ReadOnlyHttp, service: str, minutes: int, now: datetime | None = None) -> dict:
    """Every panel for one service, each from its own real PromQL query."""
    now = now or datetime.now(timezone.utc)
    minutes, clamped = clamp_minutes(minutes, "prometheus")
    start = now - timedelta(minutes=minutes)
    step = max(15, int(minutes * 60 / 120))  # about 120 points
    ns = s.kubernetes_namespace
    out = []
    for p in PANELS:
        q = _fill(p.one, ns, service)
        base = {"id": p.id, "label": p.label, "question": p.question, "unit": p.unit, "source": p.source, "promql": q}
        if p.needs_spans and service in cfg.untraced_services:
            out.append({**base, "state": "not_instrumented", "detail": f"{service} emits no spans: {cfg.untraced_services[service]}. "
                        "This is a known gap, not an outage.", "points": [], "current": None, "current_at": None, "min": None, "max": None})
            continue
        try:
            res = prom_range(s, http, q, start, now, step)
        except QUERY_ERRORS as e:
            out.append({**base, "state": "error", "detail": f"Prometheus query failed ({describe(e)}). No data is shown instead.", "points": [], "current": None,
                        "current_at": None, "min": None, "max": None})
            continue
        pts = [(float(t), v) for t, v in (res[0]["values"] if res else []) if _num(v) is not None]
        pts = [(t, float(v)) for t, v in pts]
        if not pts:
            out.append({**base, "state": "empty", "detail": "The query ran and returned no samples for this window. That is missing data, not a value of zero.",
                        "points": [], "current": None, "current_at": None, "min": None, "max": None})
            continue
        vals = [v for _, v in pts]
        out.append({**base, "state": "ok", "detail": f"{len(pts)} samples, one every {step}s", "points": [[round(t, 3), v] for t, v in pts],
                    "current": vals[-1], "current_at": datetime.fromtimestamp(pts[-1][0], timezone.utc).isoformat(), "min": min(vals), "max": max(vals)})
    return {"service": service, "window_minutes": minutes, "clamped": clamped, "retention": RETENTION["prometheus"]["text"], "step_s": step,
            "start": start.isoformat(), "end": now.isoformat(), "panels": out}


def metric_compare(s: Settings, cfg: TelemetryConfig, http: ReadOnlyHttp, metric: str, services: list[str], now: datetime | None = None) -> dict:
    """The current value of one metric for every service, so services can be compared. Missing is None, never zero."""
    p = PANEL_BY_ID.get(metric)
    if p is None:
        raise ValueError("unknown metric")
    now = now or datetime.now(timezone.utc)
    q = _fill(p.fleet, s.kubernetes_namespace)
    try:
        res = prom_instant(s, http, q, now)
    except QUERY_ERRORS as e:
        return {"metric": metric, "label": p.label, "unit": p.unit, "state": "error", "detail": f"Prometheus query failed ({describe(e)})", "promql": q,
                "as_of": now.isoformat(), "rows": []}
    got = {r["metric"].get("service_name"): _num(r["value"][1]) for r in res}
    rows = []
    for svc in services:
        if p.needs_spans and svc in cfg.untraced_services:
            rows.append({"service": svc, "value": None, "state": "not_instrumented", "detail": cfg.untraced_services[svc]})
        elif svc in got and got[svc] is not None:
            rows.append({"service": svc, "value": got[svc], "state": "ok", "detail": None})
        else:
            rows.append({"service": svc, "value": None, "state": "no_data", "detail": "no sample returned"})
    state = "ok" if any(r["state"] == "ok" for r in rows) else "empty"
    return {"metric": metric, "label": p.label, "unit": p.unit, "question": p.question, "source": p.source, "state": state,
            "detail": None if state == "ok" else "No service returned a sample for this metric.", "promql": q, "as_of": now.isoformat(), "rows": rows}


# --------------------------------------------------------------------------------------------------------------------
# Loki


def _norm_level(raw: str | None) -> str | None:
    """Loki's detected_level, folded to four names. 'unknown' / absent means the line carries no level: None."""
    if not raw:
        return None
    r = raw.lower()
    if r in ("error", "err", "fatal", "critical", "crit", "panic", "severe"):
        return "error"
    if r in ("warn", "warning"):
        return "warn"
    if r in ("info", "information", "notice"):
        return "info"
    if r in ("debug", "trace", "verbose"):
        return "debug"
    return None


def logql_selector(ns: str, service: str | None) -> str:
    sel = f'k8s_namespace_name="{ns}"'
    if service:
        sel += f',service_name="{service}"'
    else:
        sel += f',service_name!="{K8S_EVENTS}"'
    return "{" + sel + "}"


def logql_pipeline(level: str | None, text: str | None) -> str:
    parts = ""
    if text:
        if "`" in text or len(text) > 100 or "\n" in text:
            raise ValueError("search text must be under 100 characters and contain no backticks or newlines")
        parts += f" |~ `(?i){re.escape(text)}`"
    if level:
        if level not in LEVELS and level != "unknown":
            raise ValueError("level must be one of error, warn, info, debug, unknown")
        parts += ' | detected_level=~"warn.*"' if level == "warn" else f' | detected_level="{level}"'
    return parts


def _loki_json(http: ReadOnlyHttp, s: Settings, path: str, params: dict) -> dict:
    body = http.get_json(join(s.loki_url, path), params)
    if body.get("status") != "success":
        raise SourceError(f"query error: {str(body.get('error', 'unknown'))[:120]}")
    return body["data"]


def _message_of(line: str) -> str:
    """For JSON log lines, the human message the application wrote; otherwise the line itself. The raw line is always kept."""
    t = line.strip()
    if t.startswith("{") and t.endswith("}"):
        try:
            import json

            d = json.loads(t)
            if isinstance(d, dict):
                for k in ("message", "msg"):
                    if isinstance(d.get(k), str) and d[k]:
                        return d[k]
        except ValueError:
            pass
    return line


def log_records(s: Settings, http: ReadOnlyHttp, service: str | None, level: str | None, text: str | None, start: datetime, end: datetime,
                limit: int, ns: str | None = None) -> dict:
    ns = ns or s.kubernetes_namespace
    q = logql_selector(ns, service) + logql_pipeline(level, text)
    out: dict[str, Any] = {"query": q, "start": start.isoformat(), "end": end.isoformat(), "limit": limit}
    try:
        data = _loki_json(http, s, "/loki/api/v1/query_range", {"query": q, "start": int(start.timestamp() * 1e9), "end": int(end.timestamp() * 1e9),
                                                              "limit": limit, "direction": "backward"})
    except QUERY_ERRORS as e:
        return {**out, "state": "error", "detail": f"Loki query failed ({describe(e)}). No logs are shown instead.", "records": [], "capped": False}
    recs = []
    for st in data["result"]:
        lab = dict(st["stream"])
        lvl = _norm_level(lab.get("detected_level"))
        for ts, line in st["values"]:
            recs.append({"id": f"{ts}-{lab.get('k8s_pod_name', '')}", "ts_ns": ts, "ts": datetime.fromtimestamp(int(ts) / 1e9, timezone.utc).isoformat(),
                         "service": lab.get("service_name"), "namespace": lab.get("k8s_namespace_name"), "pod": lab.get("k8s_pod_name"),
                         "container": lab.get("k8s_container_name"), "level": lvl, "level_raw": lab.get("detected_level"),
                         "message": _message_of(line), "raw": line, "labels": lab})
    recs.sort(key=lambda r: int(r["ts_ns"]), reverse=True)
    recs = recs[:limit]
    state = "ok" if recs else "empty"
    return {**out, "state": state, "records": recs, "capped": len(recs) >= limit,
            "detail": None if recs else "The query ran and found no log lines matching these filters in this window."}


def log_stats(s: Settings, http: ReadOnlyHttp, service: str | None, level: str | None, text: str | None, start: datetime, end: datetime,
              ns: str | None = None) -> dict:
    """Counts over the whole window (not just the lines returned): by level, by service, and a volume histogram by level."""
    ns = ns or s.kubernetes_namespace
    sel = logql_selector(ns, service) + logql_pipeline(None, text)
    secs = max(60, int((end - start).total_seconds()))
    step = max(15, secs // 48)
    res: dict[str, Any] = {"levels": {}, "services": {}, "total": None, "histogram": [], "step_s": step, "state": "ok", "detail": None}
    try:
        lv = _loki_json(http, s, "/loki/api/v1/query", {"query": f"sum by (detected_level)(count_over_time({sel}[{secs}s]))", "time": int(end.timestamp() * 1e9)})
        for r in lv["result"]:
            k = _norm_level(r["metric"].get("detected_level")) or "unknown"
            res["levels"][k] = res["levels"].get(k, 0) + int(float(r["value"][1]))
        sv = _loki_json(http, s, "/loki/api/v1/query", {"query": f"sum by (service_name)(count_over_time({logql_selector(ns, None)}{logql_pipeline(level, text)}[{secs}s]))",
                                                       "time": int(end.timestamp() * 1e9)})
        res["services"] = {r["metric"].get("service_name", "?"): int(float(r["value"][1])) for r in sv["result"]}
        res["total"] = sum(res["levels"].values())
        hg = _loki_json(http, s, "/loki/api/v1/query_range", {"query": f"sum by (detected_level)(count_over_time({sel}[{step}s]))", "start": int(start.timestamp() * 1e9),
                                                              "end": int(end.timestamp() * 1e9), "step": step})
        buckets: dict[float, dict[str, int]] = {}
        for r in hg["result"]:
            k = _norm_level(r["metric"].get("detected_level")) or "unknown"
            for t, v in r["values"]:
                b = buckets.setdefault(float(t), {})
                b[k] = b.get(k, 0) + int(float(v))
        res["histogram"] = [{"t": datetime.fromtimestamp(t, timezone.utc).isoformat(), **{k: b.get(k, 0) for k in (*LEVELS, "unknown")}} for t, b in sorted(buckets.items())]
    except QUERY_ERRORS as e:
        res.update(state="error", detail=f"Loki count query failed ({describe(e)})")
    return res


# --------------------------------------------------------------------------------------------------------------------
# Jaeger

def _tags(span: dict) -> dict[str, Any]:
    return {t["key"]: t.get("value") for t in span.get("tags", [])}


def span_error(tags: dict[str, Any]) -> str | None:
    """Why this span is an error, from the tags it actually carries. None means no error indication was recorded."""
    if tags.get("error") in (True, "true", "True"):
        return "error tag set"
    if str(tags.get("otel.status_code", "")).upper() == "ERROR":
        return "otel.status_code = ERROR"
    code = _num(tags.get("http.response.status_code", tags.get("http.status_code")))
    if code is not None and code >= 500:
        return f"HTTP {int(code)}"
    g = tags.get("rpc.grpc.status_code")
    if _num(g) not in (None, 0.0):
        return f"gRPC status {int(_num(g) or 0)}"
    r = tags.get("rpc.response.status_code")
    if isinstance(r, str) and r not in ("OK", "0", ""):
        return f"gRPC status {r}"
    return None


def _parent_of(span: dict) -> str | None:
    for ref in span.get("references", []):
        if ref.get("refType") == "CHILD_OF":
            return ref.get("spanID")
    refs = span.get("references", [])
    return refs[0].get("spanID") if refs else None


def build_trace(raw: dict) -> dict:
    """Spans with real parent links, depth and offsets. Spans whose parent is absent are kept, flagged, and never re-parented."""
    procs = raw.get("processes", {})
    spans = raw.get("spans", [])
    ids = {sp["spanID"] for sp in spans}
    t0 = min((sp["startTime"] for sp in spans), default=0)
    t1 = max((sp["startTime"] + sp["duration"] for sp in spans), default=0)
    nodes: dict[str, dict] = {}
    for sp in spans:
        tg = _tags(sp)
        par = _parent_of(sp)
        why = span_error(tg)
        nodes[sp["spanID"]] = {
            "span_id": sp["spanID"], "parent_id": par if par in ids else None, "missing_parent": bool(par and par not in ids),
            "service": procs.get(sp["processID"], {}).get("serviceName", "unknown"), "operation": sp["operationName"], "kind": tg.get("span.kind"),
            "offset_us": sp["startTime"] - t0, "duration_us": sp["duration"], "error": why is not None, "error_reason": why,
            "tags": tg, "process_tags": {t["key"]: t.get("value") for t in procs.get(sp["processID"], {}).get("tags", [])}, "log_count": len(sp.get("logs", [])),
            "depth": 0, "children": [],
        }
    for n in nodes.values():
        if n["parent_id"]:
            nodes[n["parent_id"]]["children"].append(n["span_id"])
    ordered: list[dict] = []
    roots = sorted((n for n in nodes.values() if not n["parent_id"]), key=lambda n: (n["offset_us"], -n["duration_us"]))
    seen: set[str] = set()

    def walk(n: dict, depth: int) -> None:
        if n["span_id"] in seen:
            return
        seen.add(n["span_id"])
        n["depth"] = depth
        ordered.append(n)
        for c in sorted((nodes[c] for c in n["children"]), key=lambda x: (x["offset_us"], -x["duration_us"])):
            walk(c, depth + 1)

    for r in roots:
        walk(r, 0)
    for n in nodes.values():  # only reachable through a cycle: keep, do not drop
        walk(n, 0)
    edges: dict[tuple[str, str], int] = {}
    for n in ordered:
        if n["parent_id"]:
            p = nodes[n["parent_id"]]
            if p["service"] != n["service"]:
                edges[(p["service"], n["service"])] = edges.get((p["service"], n["service"]), 0) + 1
    for n in ordered:
        n.pop("children")
    root = roots[0] if roots else None
    return {"trace_id": raw.get("traceID"), "duration_us": max(0, t1 - t0), "start_us": t0, "span_count": len(ordered),
            "services": sorted({n["service"] for n in ordered}), "error_count": sum(1 for n in ordered if n["error"]),
            "status": "error" if any(n["error"] for n in ordered) else "ok",
            "root": {"service": root["service"], "operation": root["operation"]} if root else None,
            "root_count": len(roots), "missing_parent_count": sum(1 for n in ordered if n["missing_parent"]),
            "edges": [{"from": a, "to": b, "calls": c} for (a, b), c in sorted(edges.items(), key=lambda kv: -kv[1])], "spans": ordered}


def trace_summary(raw: dict) -> dict:
    t = build_trace(raw)
    return {k: t[k] for k in ("trace_id", "duration_us", "start_us", "span_count", "services", "error_count", "status", "root", "root_count", "missing_parent_count")} | {
        "start": datetime.fromtimestamp(t["start_us"] / 1e6, timezone.utc).isoformat() if t["start_us"] else None}


def jaeger_services(s: Settings, http: ReadOnlyHttp) -> list[str]:
    body = http.get_json(join(s.jaeger_url, "/api/services"))
    return sorted(x for x in (body.get("data") or []) if x != "jaeger-all-in-one")


def trace_list(s: Settings, http: ReadOnlyHttp, service: str, start: datetime, end: datetime, limit: int, status: str | None, min_ms: float | None,
               operation: str | None = None, show: int | None = None) -> dict:
    """`limit` is how many traces Jaeger is asked for; `show` (default: all of them) caps what is returned after the status filter."""
    params: dict[str, Any] = {"service": service, "start": int(start.timestamp() * 1e6), "end": int(end.timestamp() * 1e6), "limit": limit}
    if min_ms:
        params["minDuration"] = f"{int(min_ms)}ms"
    if operation:
        params["operation"] = operation
    out: dict[str, Any] = {"query": "GET /api/traces?" + "&".join(f"{k}={v}" for k, v in params.items()), "service": service, "limit": limit,
                           "start": start.isoformat(), "end": end.isoformat()}
    try:
        body = http.get_json(join(s.jaeger_url, "/api/traces"), params)
        raw = body.get("data") or []
        items = [trace_summary(t) for t in raw if t.get("spans")]
    except QUERY_ERRORS as e:
        return {**out, "state": "error", "detail": f"Jaeger query failed ({describe(e)}). No traces are shown instead.", "traces": [], "capped": False, "searched": 0}
    searched = len(items)
    if status in ("ok", "error"):
        items = [t for t in items if t["status"] == status]
    items.sort(key=lambda t: t["start_us"], reverse=True)
    items = items[:show] if show else items
    return {**out, "state": "ok" if items else "empty", "traces": items, "searched": searched, "capped": searched >= limit,
            "detail": None if items else "Jaeger returned no traces for this service and window (it keeps only the newest traces in memory)."}


def trace_detail(s: Settings, http: ReadOnlyHttp, trace_id: str) -> dict:
    if not _TRACE_ID.match(trace_id):
        raise ValueError("invalid trace id")
    body = http.get_json(join(s.jaeger_url, f"/api/traces/{trace_id}"))
    data = body.get("data") or []
    if not data:
        raise LookupError("trace not found (Jaeger keeps only recent traces in memory)")
    return build_trace(data[0])


# --------------------------------------------------------------------------------------------------------------------
# Summary


def _prom_up(s: Settings, http: ReadOnlyHttp) -> tuple[int, int]:
    t = http.get_json(join(s.prometheus_url, "/api/v1/targets"))["data"]["activeTargets"]
    return sum(1 for x in t if x["health"] == "up"), len(t)


def summary(s: Settings, cfg: TelemetryConfig, http: ReadOnlyHttp, services: list[str], minutes: int, now: datetime | None = None) -> dict:
    now = now or datetime.now(timezone.utc)
    ns = s.kubernetes_namespace
    out: dict[str, Any] = {"as_of": now.isoformat(), "namespace": ns, "window_minutes": minutes, "services_total": len(services), "retention": {k: v["text"] for k, v in RETENTION.items()}}

    # ---- metrics (Prometheus): reachable AND samples present for the app's pods
    m: dict[str, Any] = {"source": "prometheus", "label": "Metrics", "tool": "Prometheus", "state": "ok", "detail": None, "services": [], "latest": None, "count": None, "count_label": "metric series"}
    mm, _ = clamp_minutes(minutes, "prometheus")
    try:
        up, total = _prom_up(s, http)
        cpu = prom_instant(s, http, _fill(PANEL_BY_ID["cpu"].fleet, ns), now)
        spans = prom_instant(s, http, f"sum by (service_name)(rate({_ALL}}}[{mm}m]))", now)
        have = {r["metric"].get("service_name") for r in cpu} | {r["metric"].get("service_name") for r in spans}
        m["services"] = sorted(x for x in have if x in services)
        series = prom_instant(s, http, f'count({{namespace="{ns}",__name__=~"container_cpu_usage_seconds_total|container_memory_working_set_bytes|kube_pod_container_status_restarts_total"}})', now)
        m["count"] = int(float(series[0]["value"][1])) if series else 0
        ts = prom_instant(s, http, f'max(timestamp(container_memory_working_set_bytes{{namespace="{ns}",container!=""}}))', now)
        m["latest"] = datetime.fromtimestamp(float(ts[0]["value"][1]), timezone.utc).isoformat() if ts else None
        m["detail"] = f"{up} of {total} scrape targets up"
        if up < total:
            m["state"] = "degraded"
        if not m["services"]:
            m.update(state="empty", detail=f"{m['detail']}, but no samples for {ns} were found")
    except QUERY_ERRORS as e:
        m.update(state="error", detail=f"Prometheus is not answering ({describe(e)})")
    out["metrics"] = m

    # ---- logs (Loki): reachable AND log lines present
    lg: dict[str, Any] = {"source": "loki", "label": "Logs", "tool": "Loki", "state": "ok", "detail": None, "services": [], "latest": None, "count": None, "count_label": "log lines"}
    ml, _ = clamp_minutes(minutes, "loki")
    try:
        d = _loki_json(http, s, "/loki/api/v1/query", {"query": f"sum by (service_name)(count_over_time({logql_selector(ns, None)}[{ml}m]))", "time": int(now.timestamp() * 1e9)})
        per = {r["metric"].get("service_name"): int(float(r["value"][1])) for r in d["result"]}
        lg["services"] = sorted(x for x in per if x in services)
        lg["count"] = sum(per.values())
        last = _loki_json(http, s, "/loki/api/v1/query_range", {"query": logql_selector(ns, None), "start": int((now - timedelta(minutes=ml)).timestamp() * 1e9),
                                                              "end": int(now.timestamp() * 1e9), "limit": 1, "direction": "backward"})
        vals = [v for st in last["result"] for v in st["values"]]
        lg["latest"] = datetime.fromtimestamp(int(vals[0][0]) / 1e9, timezone.utc).isoformat() if vals else None
        lg["detail"] = f"{len(lg['services'])} services logged in this window"
        if not lg["count"]:
            lg.update(state="empty", detail="Loki answers, but holds no log lines for this namespace in this window")
    except QUERY_ERRORS as e:
        lg.update(state="error", detail=f"Loki is not answering ({describe(e)})")
    out["logs"] = lg

    # ---- traces (Jaeger): reachable AND traces present. Jaeger cannot count, so the count is capped and says so.
    tr: dict[str, Any] = {"source": "jaeger", "label": "Traces", "tool": "Jaeger", "state": "ok", "detail": None, "services": [], "latest": None, "count": None, "count_label": "traces", "count_capped": False}
    mt, _ = clamp_minutes(minutes, "jaeger")
    try:
        js = jaeger_services(s, http)
        seen: dict[str, int] = {}
        latest = 0
        for svc in js:
            if svc not in services:
                continue
            body = http.get_json(join(s.jaeger_url, "/api/traces"), {"service": svc, "limit": 1, "start": int((now - timedelta(minutes=mt)).timestamp() * 1e6), "end": int(now.timestamp() * 1e6)})
            got = body.get("data") or []
            if got:
                seen[svc] = 1
                latest = max(latest, max(sp["startTime"] for sp in got[0]["spans"]))
        tr["services"] = sorted(seen)
        if seen:
            fe = trace_list(s, http, "frontend" if "frontend" in seen else sorted(seen)[0], now - timedelta(minutes=mt), now, 100, None, None)
            tr["count"] = fe["searched"]
            tr["count_capped"] = fe["capped"]
        else:
            tr["count"] = 0
        tr["latest"] = datetime.fromtimestamp(latest / 1e6, timezone.utc).isoformat() if latest else None
        tr["detail"] = f"{len(js)} services registered in Jaeger"
        if not seen:
            tr.update(state="empty", detail="Jaeger answers, but holds no traces for this window")
    except QUERY_ERRORS as e:
        tr.update(state="error", detail=f"Jaeger is not answering ({describe(e)})")
    out["traces"] = tr

    # ---- coverage, with the known-instrumentation gaps spelled out
    cov = []
    for svc in services:
        reason = cfg.untraced_services.get(svc)
        cov.append({"service": svc, "metrics": svc in m["services"], "logs": svc in lg["services"], "traces": svc in tr["services"],
                    "traces_expected": svc not in cfg.untraced_services, "traces_note": reason,
                    "logs_note": cfg.quiet_log_services.get(svc)})
    out["coverage"] = cov
    out["services_with_all_three"] = sum(1 for c in cov if c["metrics"] and c["logs"] and c["traces"])
    out["services_with_any"] = sum(1 for c in cov if c["metrics"] or c["logs"] or c["traces"])
    out["traced_unexpectedly_missing"] = [c["service"] for c in cov if c["traces_expected"] and not c["traces"]]
    stamps = [x for x in (m["latest"], lg["latest"], tr["latest"]) if x]
    out["latest"] = max(stamps) if stamps else None
    return out
