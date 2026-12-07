"""Telemetry health: for every source, (1) is it reachable and (2) is real data arriving, per service.

Reachability alone is not enough: a Prometheus that answers but has no span metrics, or a Loki that is ready but
receives no logs, is a broken pipeline. Every check therefore runs a real query against recent data and reports
OK / EMPTY / ERROR / SAMPLED. A failed check is reported as a failure, never replaced by placeholder data.

Signals checked per service (the coverage matrix):
  container_metrics  cAdvisor series in Prometheus
  pod_state          kube-state-metrics in Prometheus, or the Kubernetes API
  span_metrics       spanmetrics connector output in Prometheus (needs OTel spans)
  traces             Jaeger trace search
  logs               Loki (OTel log agent)"""
from __future__ import annotations

import math
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from typing import Callable, TypeVar

import httpx

from app.core.config import Settings
from app.schemas.common import SourceState
from app.telemetry.config import TelemetryConfig, parse_duration
from app.telemetry.http import ReadOnlyHttp, SourceError, describe, join
from app.telemetry.schemas import (Check, Coverage, ServiceCoverage, SourceHealth, TelemetryHealthReport, worst)

T = TypeVar("T")
# Same pod-name -> service derivation as app/services/prom.py (pods are <deployment>-<rs-hash>-<pod-hash>).
POD_TO_SERVICE = '"^(.+)-[a-z0-9]+-[a-z0-9]+$"'
QUERY_ERRORS = (httpx.HTTPError, SourceError, KeyError, TypeError, ValueError, IndexError)
SIGNALS = ("container_metrics", "pod_state", "span_metrics", "traces", "logs")


@dataclass
class SourceResult:
    health: SourceHealth
    # signal -> services that delivered it; None = the source failed, so nothing is known.
    coverage: dict[str, set[str] | None] = field(default_factory=dict)
    extra: dict = field(default_factory=dict)  # cross-source facts (e.g. pod start times) used by build_report


FAILED = object()  # returned by _run when the query itself failed (distinct from "no series")


def _run(checks: list[Check], name: str, fn: Callable[[], T]):
    """Run one query. On failure record an ERROR check and return FAILED."""
    try:
        return fn()
    except QUERY_ERRORS as e:
        checks.append(Check(name=name, state=SourceState.ERROR, detail=f"Query failed ({describe(e)})"))
        return FAILED


def _source(name: str, endpoint: str | None, checks: list[Check]) -> SourceHealth:
    core = [c.state for c in checks if not c.informational]
    return SourceHealth(source=name, state=worst(core) if core else SourceState.OK, endpoint=endpoint, checks=checks)


def _listing(items, limit: int = 6) -> str:
    items = sorted(items)
    return ", ".join(items[:limit]) + (f" (+{len(items) - limit} more)" if len(items) > limit else "")


def _vector_query(http: ReadOnlyHttp, base: str, path: str, query: str) -> list[dict]:
    """Instant query against Prometheus or Loki (same response format)."""
    body = http.get_json(join(base, path), {"query": query})
    if body.get("status") != "success":
        raise SourceError(f"query error: {str(body.get('error', 'unknown'))[:120]}")
    return body["data"]["result"]


def _services_in(result: list[dict]) -> set[str]:
    return {r["metric"]["service_name"] for r in result if r.get("metric", {}).get("service_name")}


def _scalar(result: list[dict]) -> float | None:
    if not result:
        return None
    v = float(result[0]["value"][1])
    return None if math.isnan(v) or math.isinf(v) else v


def _coverage_check(name: str, what: str, seen: set[str], expected: set[str]) -> Check:
    missing = expected - seen
    if not seen:
        return Check(name=name, state=SourceState.EMPTY, value=0,
                     detail=f"No {what} arriving for any service. This does not mean the services are healthy.")
    if missing:
        return Check(name=name, state=SourceState.SAMPLED, value=len(seen),
                     detail=f"{what} arriving for {len(seen)} services; missing for: {_listing(missing)}")
    return Check(name=name, state=SourceState.OK, value=len(seen), detail=f"{what} arriving for all {len(seen)} expected services")


# ------------------------------------------------------------------ Prometheus
def check_prometheus(s: Settings, cfg: TelemetryConfig, http: ReadOnlyHttp, services: list[str]) -> SourceResult:
    url, ns, checks = s.prometheus_url, s.kubernetes_namespace, []
    unknown = {"container_metrics": None, "pod_state": None, "span_metrics": None}
    try:
        _, ms = http.get(join(url, "/-/ready"))
        checks.append(Check(name="ready", state=SourceState.OK, detail="Prometheus is ready", latency_ms=ms))
    except QUERY_ERRORS as e:
        checks.append(Check(name="ready", state=SourceState.ERROR, detail=f"Prometheus not reachable ({describe(e)})"))
        return SourceResult(_source("prometheus", url, checks), unknown)

    targets = _run(checks, "scrape_targets", lambda: http.get_json(join(url, "/api/v1/targets"), {"state": "active"})["data"]["activeTargets"])
    if targets is not FAILED:
        by_job: dict[str, list[dict]] = {}
        for t in targets:
            by_job.setdefault(t.get("labels", {}).get("job") or t.get("scrapePool", "?"), []).append(t)
        missing = [j for j in cfg.prometheus_jobs if j not in by_job]
        down = {j: [t for t in ts if t.get("health") != "up"] for j, ts in by_job.items()}
        down = {j: ts for j, ts in down.items() if ts}
        all_down = [j for j, ts in down.items() if len(ts) == len(by_job[j])]
        parts = [f"{sum(len(v) for v in by_job.values())} targets in {len(by_job)} jobs"]
        if missing:
            parts.append(f"jobs not configured: {', '.join(missing)}")
        for j, ts in down.items():
            parts.append(f"{j}: {len(ts)}/{len(by_job[j])} down ({str(ts[0].get('lastError') or 'no error text')[:100]})")
        state = SourceState.ERROR if (missing or all_down) else SourceState.SAMPLED if down else SourceState.OK
        checks.append(Check(name="scrape_targets", state=state, detail="; ".join(parts), value=float(len(targets))))

    expected = set(services)
    cov: dict[str, set[str] | None] = {}
    container = _run(checks, "container_metrics", lambda: _services_in(_vector_query(http, url, "/api/v1/query",
                     f'count by (service_name)(label_replace(container_memory_working_set_bytes{{namespace="{ns}",container!=""}},'
                     f' "service_name", "$1", "pod", {POD_TO_SERVICE}))')))
    if container is not FAILED:
        checks.append(_coverage_check("container_metrics", "cAdvisor container metrics", container, expected))
    cov["container_metrics"] = None if container is FAILED else container

    pods = _run(checks, "pod_state_metrics", lambda: _services_in(_vector_query(http, url, "/api/v1/query",
                f'count by (service_name)(label_replace(kube_pod_status_phase{{namespace="{ns}"}} == 1,'
                f' "service_name", "$1", "pod", {POD_TO_SERVICE}))')))
    if pods is not FAILED:
        checks.append(_coverage_check("pod_state_metrics", "kube-state-metrics pod state", pods, expected))
    cov["pod_state"] = None if pods is FAILED else pods

    w = cfg.freshness.span_metrics_window
    spans = _run(checks, "span_metrics", lambda: _services_in(_vector_query(http, url, "/api/v1/query",
                 f'sum by (service_name)(rate(traces_span_metrics_calls_total{{span_kind="SPAN_KIND_SERVER"}}[{w}])) > 0')))
    if spans is not FAILED:
        checks.append(_coverage_check("span_metrics", f"span metrics (last {w})", spans, set(cfg.traced_services)))
    cov["span_metrics"] = None if spans is FAILED else spans
    return SourceResult(_source("prometheus", url, checks), cov)


# ------------------------------------------------------------------ OTel Collector (gateway), via its self-metrics
def check_collector(s: Settings, cfg: TelemetryConfig, http: ReadOnlyHttp) -> SourceResult:
    url, w, checks = s.prometheus_url, cfg.freshness.collector_window, []

    def rate(metric: str) -> float | None:
        # Collector versions differ on the `_total` suffix of internal counters; match both.
        return _scalar(_vector_query(http, url, "/api/v1/query", f'sum(rate({{__name__=~"{metric}(_total)?"}}[{w}]))'))

    accepted = _run(checks, "spans_received", lambda: rate("otelcol_receiver_accepted_spans"))
    if accepted is FAILED:  # Prometheus is down: one clear failure instead of three identical ones
        checks[-1].detail = f"Cannot check the collector: its self-metrics are read from Prometheus, which failed ({checks[-1].detail})"
        return SourceResult(_source("otel-collector", "otel-collector.observability (self-metrics via Prometheus)", checks))
    if accepted is None:
        checks.append(Check(name="spans_received", state=SourceState.EMPTY,
                            detail="No collector self-metrics in Prometheus (is the otel-collector-self job scraped?)"))
    elif accepted == 0:
        checks.append(Check(name="spans_received", state=SourceState.EMPTY, value=0,
                            detail=f"Collector receives no spans (last {w}): tracing not enabled (90-enable-tracing.sh) or no traffic"))
    else:
        checks.append(Check(name="spans_received", state=SourceState.OK, value=round(accepted, 2),
                            detail=f"Receiving {accepted:.1f} spans/s over OTLP"))

    refused = _run(checks, "spans_refused", lambda: rate("otelcol_receiver_refused_spans"))
    if refused is not FAILED and refused:
        checks.append(Check(name="spans_refused", state=SourceState.SAMPLED, value=round(refused, 2),
                            detail=f"Refusing {refused:.1f} spans/s (memory_limiter or overload): traces are partial"))

    failed = _run(checks, "export_failures", lambda: rate("otelcol_exporter_send_failed_spans"))
    if failed is not FAILED:
        if failed:
            bad = isinstance(accepted, float) and accepted > 0 and failed >= 0.5 * accepted
            checks.append(Check(name="export_failures", state=SourceState.ERROR if bad else SourceState.SAMPLED,
                                value=round(failed, 2), detail=f"Failing to export {failed:.1f} spans/s (Jaeger unreachable or rejecting)"))
        else:
            checks.append(Check(name="export_failures", state=SourceState.OK, value=0, detail="No span export failures"))
    return SourceResult(_source("otel-collector", "otel-collector.observability (self-metrics via Prometheus)", checks))


# ------------------------------------------------------------------ Loki
def check_loki(s: Settings, cfg: TelemetryConfig, http: ReadOnlyHttp, services: list[str]) -> SourceResult:
    url, checks = s.loki_url, []
    ev = cfg.k8s_events.loki_service_name
    try:
        _, ms = http.get(join(url, "/ready"))
        checks.append(Check(name="ready", state=SourceState.OK, detail="Loki is ready", latency_ms=ms))
    except QUERY_ERRORS as e:
        checks.append(Check(name="ready", state=SourceState.ERROR, detail=f"Loki not reachable ({describe(e)})"))
        return SourceResult(_source("loki", url, checks), {"logs": None})

    w = cfg.freshness.logs_window
    logs = _run(checks, "log_streams", lambda: _services_in(_vector_query(http, url, "/loki/api/v1/query",
                f'sum by (service_name) (count_over_time({{service_name=~".+", service_name!="{ev}"}}[{w}]))')))
    if logs is not FAILED:
        checks.append(_coverage_check("log_streams", f"logs (last {w})", logs, set(services) - set(cfg.quiet_log_services)))

    # Quiet services (logs only at start-up / on errors): look back over Loki's whole retention instead.
    quiet = sorted(set(cfg.quiet_log_services) & set(services) - (logs if logs is not FAILED else set()))
    logs_long: set[str] | None = set()
    if quiet:
        qw = cfg.freshness.quiet_logs_window
        found = _run(checks, "quiet_services", lambda: _services_in(_vector_query(http, url, "/loki/api/v1/query",
                     f'sum by (service_name) (count_over_time({{service_name=~"{"|".join(quiet)}"}}[{qw}]))')))
        logs_long = None if found is FAILED else found

    # The collector replaces exactly this pattern with [REDACTED_PAN]; any remaining match means a line bypassed redaction.
    rw = cfg.freshness.redaction_window
    leaks = _run(checks, "redaction", lambda: _scalar(_vector_query(http, url, "/loki/api/v1/query",
                 f'sum(count_over_time({{service_name=~".+"}} |~ `(^|[^0-9A-Za-z])[0-9]{{15,19}}([^0-9A-Za-z]|$)` [{rw}]))')))
    if leaks is not FAILED:
        if leaks:
            checks.append(Check(name="redaction", state=SourceState.ERROR, value=leaks,
                                detail=f"{int(leaks)} stored lines (last {rw}) contain an unredacted 15-19 digit number: "
                                       "possible card numbers bypassed the collector's redaction"))
        else:
            checks.append(Check(name="redaction", state=SourceState.OK, value=0,
                                detail=f"No unredacted card-number patterns stored in the last {rw}"))
    return SourceResult(_source("loki", url, checks), {"logs": None if logs is FAILED else logs, "logs_long": logs_long})


# ------------------------------------------------------------------ the pipeline's own pods
def _when(v: str | None) -> datetime | None:
    return datetime.fromisoformat(v.replace("Z", "+00:00")) if v else None


def _mem_limit(pod: dict, container: str) -> str | None:
    for c in pod.get("spec", {}).get("containers", []):
        if c.get("name") == container:
            return (c.get("resources", {}).get("limits") or {}).get("memory")
    return None


def _jaeger_storage(pod: dict) -> str:
    for c in pod.get("spec", {}).get("containers", []):
        for e in c.get("env") or []:
            if e.get("name") == "SPAN_STORAGE_TYPE":
                return e.get("value") or "memory"
    return "memory"


def check_pipeline(s: Settings, cfg: TelemetryConfig, http: ReadOnlyHttp) -> SourceResult:
    """Restarts, OOM kills and readiness of the observability pods. A restart of Jaeger (in-memory store) silently
    loses every trace it held, so it must show up in the report together with what was lost."""
    pc, checks = cfg.pipeline, []
    if not s.kubernetes_enabled:
        checks.append(Check(name="pods", state=SourceState.SAMPLED, informational=True,
                            detail="Pipeline pods not checked (TRACE_KUBERNETES_ENABLED=false)"))
        return SourceResult(_source("pipeline", None, checks))
    url = join(s.kubernetes_url, f"/api/v1/namespaces/{pc.namespace}/pods")
    pods = _run(checks, "pods", lambda: http.get_json(url)["items"])
    if pods is FAILED:
        return SourceResult(_source("pipeline", url, checks))
    if not pods:
        checks.append(Check(name="pods", state=SourceState.ERROR, detail=f"No pods in namespace {pc.namespace}: the observability stack is not deployed"))
        return SourceResult(_source("pipeline", url, checks))

    now = datetime.now(timezone.utc)
    window = timedelta(minutes=pc.restart_window_minutes)
    healthy, older = [], []
    for p in pods:
        comp = pod_service(p)
        st = p.get("status", {})
        statuses = st.get("containerStatuses") or []
        restarts = sum(c.get("restartCount", 0) for c in statuses)
        waiting = next((c["state"]["waiting"].get("reason") for c in statuses if c.get("state", {}).get("waiting")), None)
        last_c = next((c for c in statuses if (c.get("lastState") or {}).get("terminated")), None)
        last = (last_c or {}).get("lastState", {}).get("terminated") or {}
        last_at = _when(last.get("finishedAt"))
        ready = bool(statuses) and all(c.get("ready") for c in statuses)
        loss = pc.data_loss_on_restart.get(comp, "unknown")
        if comp == "jaeger" and _jaeger_storage(p) == "badger":
            loss = pc.data_loss_on_restart.get("jaeger:badger", loss)
        why = ""
        if last:
            why = f"{last.get('reason') or 'terminated'}, exit code {last.get('exitCode')}"
            if last.get("reason") == "OOMKilled":
                why += f"; it hit its memory limit ({_mem_limit(p, last_c.get('name')) or 'unknown'})"
        if not ready:
            checks.append(Check(name=comp, state=SourceState.ERROR, value=float(restarts),
                                detail=f"{p['metadata']['name']} is not ready ({waiting or st.get('phase', 'Unknown')}); "
                                       f"{restarts} restarts" + (f"; last termination: {why}" if why else "")))
        elif last_at and now - last_at <= window:
            checks.append(Check(name=comp, state=SourceState.SAMPLED, value=float(restarts),
                                detail=f"restarted {restarts}x, last at {last_at:%H:%M:%S}Z ({why}). Lost on each restart: {loss}"))
        else:
            healthy.append(comp)
            if restarts:
                older.append(f"{comp} ({restarts}x, last {last_at:%H:%M}Z)" if last_at else f"{comp} ({restarts}x)")
    if healthy:
        detail = f"{len(healthy)} pods ready with no restart in the last {pc.restart_window_minutes} min: {_listing(healthy, 10)}"
        checks.append(Check(name="ready", state=SourceState.OK, value=float(len(healthy)),
                            detail=detail + (f"; older restarts: {', '.join(older)}" if older else "")))
    return SourceResult(_source("pipeline", url, checks))


# ------------------------------------------------------------------ Kubernetes events stored in Loki
COLLECTOR_COUNTERS = ("otelcol_receiver_accepted_log_records", "otelcol_receiver_refused_log_records",
                      "otelcol_exporter_sent_log_records", "otelcol_exporter_send_failed_log_records")


def parse_counters(text: str, names: tuple[str, ...] = COLLECTOR_COUNTERS) -> dict[str, float]:
    """Sum Prometheus text-format samples per metric name (with or without the `_total` suffix)."""
    out = {n: 0.0 for n in names}
    found: set[str] = set()
    for line in text.splitlines():
        if not line or line.startswith("#"):
            continue
        metric, _, rest = line.partition(" ")
        name = metric.split("{", 1)[0].removesuffix("_total")
        if name in out:
            try:
                out[name] += float(rest.split()[0])
                found.add(name)
            except (ValueError, IndexError):
                continue
    if not found:
        raise SourceError("collector exposes none of the expected counters")
    return out


def _newest_event(items: list[dict]) -> datetime | None:
    times = [_when(e.get("lastTimestamp") or e.get("eventTime") or e.get("metadata", {}).get("creationTimestamp")) for e in items]
    times = [x for x in times if x]
    return max(times) if times else None


def check_k8s_events(s: Settings, cfg: TelemetryConfig, http: ReadOnlyHttp) -> SourceResult:
    checks: list[Check] = []
    kc = cfg.k8s_events
    endpoint = join(s.kubernetes_url, kc.collector_health_path) if (kc.collector_health_path and s.kubernetes_enabled) else None
    healthy = False
    if endpoint:
        try:
            _, ms = http.get(endpoint)
            healthy = True
            checks.append(Check(name="collector", state=SourceState.OK, latency_ms=ms, detail="Events collector is healthy"))
        except QUERY_ERRORS as e:
            code = e.response.status_code if isinstance(e, httpx.HTTPStatusError) else None
            why = ("not deployed: the otel-k8s-events Service does not exist. Apply infra/observability/70-otel-k8s-events.yaml"
                   if code == 404 else "deployed but not ready (no ready pod behind its Service); see the pipeline checks"
                   if code == 503 else "not reachable; see the pipeline checks")
            checks.append(Check(name="collector", state=SourceState.ERROR, detail=f"Events collector {why} ({describe(e)})"))
    else:
        checks.append(Check(name="collector", state=SourceState.SAMPLED, informational=True,
                            detail="Collector health not checked (Kubernetes access disabled or no health path configured)"))

    if healthy and kc.collector_metrics_path:
        counters = _run(checks, "collector_counters",
                        lambda: parse_counters(http.get(join(s.kubernetes_url, kc.collector_metrics_path))[0].text))
        if counters is not FAILED:
            received = counters["otelcol_receiver_accepted_log_records"]
            sent = counters["otelcol_exporter_sent_log_records"]
            failed = counters["otelcol_exporter_send_failed_log_records"]
            summary = f"since the collector started: {int(received)} events received from the API, {int(sent)} sent to Loki, {int(failed)} failed"
            if failed:
                checks.append(Check(name="collector_counters", state=SourceState.ERROR, value=failed,
                                    detail=f"{summary}. Loki is rejecting or unreachable: kubectl -n observability logs deploy/otel-k8s-events"))
            elif received == 0:
                checks.append(_watch_check(s, cfg, http, summary))
            else:
                checks.append(Check(name="collector_counters", state=SourceState.OK, value=received, detail=summary))

    m = cfg.freshness.events_window_minutes
    n = _run(checks, "stored_events", lambda: _scalar(_vector_query(http, s.loki_url, "/loki/api/v1/query",
             f'sum(count_over_time({{service_name="{kc.loki_service_name}"}}[{m}m]))')))
    if n is not FAILED:
        if n:
            checks.append(Check(name="stored_events", state=SourceState.OK, value=n, detail=f"{int(n)} Kubernetes events stored in Loki (last {m} min)"))
        else:
            checks.append(Check(name="stored_events", state=SourceState.EMPTY, value=0, informational=True,
                                detail=f"No Kubernetes events stored in the last {m} min. Normal on a quiet cluster; "
                                       "the collector checks above say whether events were expected."))
    return SourceResult(_source("k8s-events", endpoint, checks))


def _watch_check(s: Settings, cfg: TelemetryConfig, http: ReadOnlyHttp, summary: str) -> Check:
    """The collector received nothing. Decide whether that is a quiet cluster or a failing watch by comparing the
    collector's start time with the newest event the API server has (its watch only sees events after it starts)."""
    try:
        events = http.get_json(join(s.kubernetes_url, f"/api/v1/namespaces/{s.kubernetes_namespace}/events"), {"limit": 500})["items"]
        pods = http.get_json(join(s.kubernetes_url, f"/api/v1/namespaces/{cfg.pipeline.namespace}/pods"),
                             {"labelSelector": "app=otel-k8s-events"})["items"]
    except QUERY_ERRORS as e:
        return Check(name="collector_counters", state=SourceState.EMPTY, value=0,
                     detail=f"{summary}. Could not compare with the API's events ({describe(e)})")
    started = None
    for p in pods:
        for c in p.get("status", {}).get("containerStatuses") or []:
            started = _when(((c.get("state") or {}).get("running") or {}).get("startedAt")) or started
    newest = _newest_event(events)
    if started and newest and newest > started + timedelta(seconds=30):
        return Check(name="collector_counters", state=SourceState.ERROR, value=0,
                     detail=f"{summary}, but the API server has an event in namespace {s.kubernetes_namespace} at {newest:%H:%M:%S}Z, "
                            f"after the collector started ({started:%H:%M:%S}Z). The watch is failing: check "
                            "`kubectl -n observability logs deploy/otel-k8s-events` (RBAC 'forbidden' or wrong namespace in 70-otel-k8s-events.yaml)")
    return Check(name="collector_counters", state=SourceState.EMPTY, value=0, informational=True,
                 detail=f"{summary}. No event has happened in namespace {s.kubernetes_namespace} since it started"
                        + (f" ({started:%H:%M:%S}Z)" if started else "") + "; its watch only sees new events. "
                        "Trigger one to test, e.g. `kubectl rollout restart deployment/adservice`.")


# ------------------------------------------------------------------ Jaeger
def check_jaeger(s: Settings, cfg: TelemetryConfig, http: ReadOnlyHttp, services: list[str]) -> SourceResult:
    url, checks = s.jaeger_url, []
    try:
        r, ms = http.get(join(url, "/api/services"))
        known = set(r.json().get("data") or [])
        checks.append(Check(name="services", state=SourceState.OK, latency_ms=ms, value=float(len(known)),
                            detail=f"Jaeger knows {len(known)} services: {_listing(known)}"))
    except QUERY_ERRORS as e:
        checks.append(Check(name="services", state=SourceState.ERROR, detail=f"Jaeger not reachable ({describe(e)})"))
        return SourceResult(_source("jaeger", url, checks), {"traces": None})

    end = datetime.now(timezone.utc)
    start = end - timedelta(minutes=cfg.freshness.traces_window_minutes)
    candidates = sorted(known & (set(services) | set(cfg.traced_services)))

    def recent(svc: str) -> bool:
        body = http.get_json(join(url, "/api/traces"), {"service": svc, "start": int(start.timestamp() * 1e6),
                                                         "end": int(end.timestamp() * 1e6), "limit": 1})
        return bool(body.get("data"))

    seen: set[str] = set()
    failures: list[str] = []
    with ThreadPoolExecutor(max_workers=4) as ex:
        for svc, res in zip(candidates, ex.map(lambda x: _safe(recent, x), candidates)):
            if isinstance(res, Exception):
                failures.append(f"{svc} ({describe(res)})")
            elif res:
                seen.add(svc)
    if failures and not seen:
        checks.append(Check(name="recent_traces", state=SourceState.ERROR, detail=f"Trace search failed for: {', '.join(failures)}"))
        return SourceResult(_source("jaeger", url, checks), {"traces": None})
    check = _coverage_check("recent_traces", f"traces (last {cfg.freshness.traces_window_minutes} min)", seen, set(cfg.traced_services))
    if failures:
        check.state = worst([check.state, SourceState.SAMPLED])
        check.detail += f"; search failed for: {', '.join(failures)}"
    checks.append(check)
    return SourceResult(_source("jaeger", url, checks), {"traces": seen})


def _safe(fn: Callable[[str], T], arg: str) -> T | Exception:
    try:
        return fn(arg)
    except QUERY_ERRORS as e:
        return e


# ------------------------------------------------------------------ Kubernetes API
def pod_service(pod: dict) -> str:
    labels = pod.get("metadata", {}).get("labels") or {}
    if labels.get("app"):
        return labels["app"]
    name = pod.get("metadata", {}).get("name", "")
    parts = name.rsplit("-", 2)
    return parts[0] if len(parts) == 3 else name


def check_kubernetes(s: Settings, cfg: TelemetryConfig, http: ReadOnlyHttp) -> SourceResult:
    url, ns, checks = s.kubernetes_url, s.kubernetes_namespace, []
    if not s.kubernetes_enabled:
        checks.append(Check(name="api", state=SourceState.ERROR, detail="Disabled (TRACE_KUBERNETES_ENABLED=false)"))
        return SourceResult(_source("kubernetes", None, checks), {"pod_state": None})
    try:
        _, ms = http.get(join(url, f"/api/v1/namespaces/{ns}"))
        checks.append(Check(name="api", state=SourceState.OK, latency_ms=ms, detail=f"API server reachable; namespace {ns} exists"))
    except QUERY_ERRORS as e:
        checks.append(Check(name="api", state=SourceState.ERROR, detail=f"Kubernetes API not reachable ({describe(e)})"))
        return SourceResult(_source("kubernetes", url, checks), {"pod_state": None})

    pods = _run(checks, "pods", lambda: http.get_json(join(url, f"/api/v1/namespaces/{ns}/pods"))["items"])
    seen: set[str] | None = None
    started: dict[str, datetime] = {}
    if pods is not FAILED:
        seen = {pod_service(p) for p in pods}
        for p in pods:  # most recent pod start per service
            at = _when(p.get("status", {}).get("startTime"))
            if at and (pod_service(p) not in started or at > started[pod_service(p)]):
                started[pod_service(p)] = at
        statuses = [c for p in pods for c in (p.get("status", {}).get("containerStatuses") or [])]
        not_ready = sorted({pod_service(p) for p in pods
                            if not all(c.get("ready") for c in (p.get("status", {}).get("containerStatuses") or [{}]))})
        restarts = sum(c.get("restartCount", 0) for c in statuses)
        detail = f"{len(pods)} pods, {len(pods) - len(not_ready)} fully ready, {restarts} container restarts in total"
        if not_ready:
            detail += f"; not ready: {_listing(not_ready)}"
        checks.append(Check(name="pods", state=SourceState.OK if pods else SourceState.EMPTY, value=float(len(pods)), detail=detail))

    events = _run(checks, "events", lambda: http.get_json(join(url, f"/api/v1/namespaces/{ns}/events"), {"limit": 500})["items"])
    if events is not FAILED:
        warnings = sum(1 for e in events if e.get("type") == "Warning")
        checks.append(Check(name="events", state=SourceState.OK if events else SourceState.EMPTY, informational=not events,
                            value=float(len(events)),
                            detail=f"{len(events)} events retained by the API server ({warnings} warnings); the API keeps about 1 hour"
                            if events else "No events retained (the API server keeps them about 1 hour)"))
    return SourceResult(_source("kubernetes", url, checks), {"pod_state": seen}, {"pod_started": started})


# ------------------------------------------------------------------ report
def _merge(*sets: set[str] | None) -> set[str] | None:
    known = [x for x in sets if x is not None]
    return set().union(*known) if known else None


def _cell(svc: str, seen: set[str] | None, expected_missing: dict[str, str]) -> Coverage:
    if seen is None:
        return "unknown"
    if svc in seen:
        return "ok"
    return "expected_missing" if svc in expected_missing else "missing"


PIPELINE_TO_SOURCE = {"jaeger": "jaeger", "prometheus": "prometheus", "kube-state-metrics": "prometheus", "loki": "loki",
                      "otel-logs": "loki", "otel-collector": "otel-collector", "otel-k8s-events": "k8s-events"}
LINKED = "pipeline:"  # prefix of checks copied from the pipeline section into the affected source


def _link_pipeline(sources: dict[str, SourceResult]) -> None:
    """A source whose own pod is restarting must not show OK: copy each non-OK pipeline check into that source's section."""
    pipe = sources.get("pipeline")
    if not pipe:
        return
    for c in pipe.health.checks:
        target = PIPELINE_TO_SOURCE.get(c.name)
        if target in sources and c.state != SourceState.OK and not c.informational:
            h = sources[target].health
            checks = h.checks + [c.model_copy(update={"name": f"{LINKED}{c.name}", "detail": f"{c.name} pod: {c.detail}"})]
            sources[target].health = _source(h.source, h.endpoint, checks)


def _log_cell(svc: str, sources: dict[str, SourceResult], cfg: TelemetryConfig, now: datetime) -> tuple[Coverage, str | None]:
    logs = sources["loki"].coverage.get("logs")
    if logs is None:
        return "unknown", None
    if svc in logs:
        return "ok", None
    if svc not in cfg.quiet_log_services:
        return "missing", None
    reason, window = cfg.quiet_log_services[svc], cfg.freshness.quiet_logs_window
    long = sources["loki"].coverage.get("logs_long")
    if long is not None and svc in long:
        return "expected_missing", f"quiet ({reason}); it did log within the last {window}"
    started = sources["kubernetes"].extra.get("pod_started", {}).get(svc)
    if long is not None and started and now - started < parse_duration(window):
        return "missing", f"its pod started at {started:%H:%M}Z, within the last {window}, yet none of its start-up lines reached Loki"
    return "expected_missing", f"quiet ({reason}); no lines within the last {window}, and its pod started before that (or start time unknown)"


def build_report(sources: dict[str, SourceResult], services: list[str], cfg: TelemetryConfig) -> TelemetryHealthReport:
    _link_pipeline(sources)
    now = datetime.now(timezone.utc)
    cov = {
        "container_metrics": sources["prometheus"].coverage.get("container_metrics"),
        "pod_state": _merge(sources["prometheus"].coverage.get("pod_state"), sources["kubernetes"].coverage.get("pod_state")),
        "span_metrics": sources["prometheus"].coverage.get("span_metrics"),
        "traces": sources["jaeger"].coverage.get("traces"),
    }
    no_spans = cfg.untraced_services
    rows, problems = [], []
    for svc in services:
        cells = {sig: _cell(svc, cov[sig], no_spans if sig in ("span_metrics", "traces") else {}) for sig in cov}
        cells["logs"], log_note = _log_cell(svc, sources, cfg, now)
        notes = [f"no spans: {no_spans[svc]}"] if svc in no_spans else []
        if log_note:
            notes.append(f"logs: {log_note}")
        missing = [sig for sig in SIGNALS if cells[sig] == "missing"]
        if missing:
            problems.append(f"{svc}: no {', '.join(m.replace('_', ' ') for m in missing)} arriving"
                            + (f" ({log_note})" if "logs" in missing and log_note else ""))
        rows.append(ServiceCoverage(service=svc, notes=notes, **cells))
    health = [r.health for r in sources.values()]
    source_problems = [f"{h.source} {c.name}: {c.detail}" for h in health for c in h.checks
                       if c.state != SourceState.OK and not c.informational and not c.name.startswith(LINKED)]
    # A service with a missing signal makes the overall state at least SAMPLED, even if every source answered.
    states = [h.state for h in health] + ([SourceState.SAMPLED] if problems else [])
    return TelemetryHealthReport(generated_at=now, overall=worst(states), problems=source_problems + problems,
                                 sources=health, services=rows)


def check_telemetry(s: Settings, cfg: TelemetryConfig, services: list[str], http: ReadOnlyHttp) -> TelemetryHealthReport:
    jobs = {
        "pipeline": lambda: check_pipeline(s, cfg, http),
        "prometheus": lambda: check_prometheus(s, cfg, http, services),
        "otel-collector": lambda: check_collector(s, cfg, http),
        "loki": lambda: check_loki(s, cfg, http, services),
        "k8s-events": lambda: check_k8s_events(s, cfg, http),
        "jaeger": lambda: check_jaeger(s, cfg, http, services),
        "kubernetes": lambda: check_kubernetes(s, cfg, http),
    }
    with ThreadPoolExecutor(max_workers=len(jobs)) as ex:
        futures = {name: ex.submit(fn) for name, fn in jobs.items()}
        results = {name: f.result() for name, f in futures.items()}
    return build_report(results, services, cfg)
