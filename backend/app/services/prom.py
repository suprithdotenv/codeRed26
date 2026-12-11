"""Read-only Prometheus access + the per-service metric catalog used by the monitor and the evidence engine.
Every query is a fixed template; the only substitution is a service name validated against the topology
(never free text from a model), so there is no PromQL injection surface."""
import re
from dataclasses import dataclass
from datetime import datetime, timezone

import httpx

from app.core.config import Settings, get_settings
from app.schemas.common import SourceState

# Namespace of the monitored application (TRACE_KUBERNETES_NAMESPACE, default "default").
_NS = get_settings().kubernetes_namespace
_SVC = r'"^(.+)-[a-z0-9]+-[a-z0-9]+$"'
_SPAN = 'span_kind="SPAN_KIND_SERVER",span_name!~".*[Hh]ealth.*"'
_ERR = f'traces_span_metrics_calls_total{{{_SPAN},status_code="STATUS_CODE_ERROR"}}'
_ALL = f'traces_span_metrics_calls_total{{{_SPAN}}}'
_CPU = 'rate(container_cpu_usage_seconds_total{namespace="@NS@",container!=""}[1m])'.replace('@NS@', _NS)
_MEM = 'container_memory_working_set_bytes{namespace="@NS@",container!=""}'.replace('@NS@', _NS)
_MEM_LIMIT = 'kube_pod_container_resource_limits{namespace="@NS@",resource="memory"}'.replace('@NS@', _NS)
_RESTARTS = 'increase(kube_pod_container_status_restarts_total{namespace="@NS@"}[5m])'.replace('@NS@', _NS)
# 1 for a pod that was not Ready at any moment in the last 2 minutes (kube-state-metrics emits condition="false" = 1 while unready)
# A replacement pod can become Ready between two 15 s scrapes, so the unready series alone may never be sampled (measured: it was
# seen 3 of 3 times at 3 s sampling, but a pod that readies in under one scrape interval is invisible). A pod younger than 2 minutes
# stays visible for the whole window whatever the timing, so the signal is the union of "was unready" and "was just created".
_UNREADY_2M = ('(max by (pod)(max_over_time(kube_pod_status_ready{namespace="@NS@",condition="false"}[2m]))'
               ' or max by (pod)(((time() - kube_pod_created{namespace="@NS@"}) < 120) * 0 + 1))').replace('@NS@', _NS)


def _by_pod(expr: str) -> str:
    return f'label_replace({expr}, "service_name", "$1", "pod", {_SVC})'


@dataclass(frozen=True)
class MetricDef:
    name: str
    label: str
    unit: str
    promql: str  # returns one series per service, label service_name
    direction: str  # up | down | both - which deviation is abnormal for the statistical check
    rate_based: bool  # statistical alerts require real traffic
    scale_floor: float  # smallest deviation scale worth alerting on (noise floor)
    source: str  # traces (needs OTel spans) | cluster (cAdvisor/kube-state-metrics)


CATALOG: dict[str, MetricDef] = {m.name: m for m in [
    MetricDef("error_rate", "Error rate", "%",
              f"100 * (sum by (service_name)(rate({_ERR}[1m])) or sum by (service_name)(rate({_ALL}[1m])) * 0)"
              f" / sum by (service_name)(rate({_ALL}[1m]))", "up", True, 0.5, "traces"),
    MetricDef("latency_p95", "Latency p95", "ms",
              f"histogram_quantile(0.95, sum by (service_name, le)(rate("
              f"traces_span_metrics_duration_milliseconds_bucket{{{_SPAN}}}[1m])))", "up", True, 5.0, "traces"),
    MetricDef("throughput", "Throughput", "req/s", f"sum by (service_name)(rate({_ALL}[1m]))", "both", False, 0.1, "traces"),
    MetricDef("cpu", "CPU", "cores",
              "sum by (service_name)(" + _by_pod(_CPU) + ")", "up", False, 0.01, "cluster"),
    MetricDef("memory_pct", "Memory (% of limit)", "%",
              "100 * sum by (service_name)(" + _by_pod(_MEM) + ") / sum by (service_name)(" + _by_pod(_MEM_LIMIT) + ")",
              "up", False, 1.0, "cluster"),
    MetricDef("restarts_5m", "Container restarts (5 min)", "count",
              "sum by (service_name)(" + _by_pod(_RESTARTS) + ")", "up", False, 1.0, "cluster"),
    MetricDef("pods_unready", "Pods replaced or not ready (last 2 min)", "count",
              "sum by (service_name)(" + _by_pod(_UNREADY_2M) + ")", "up", False, 1.0, "cluster"),
    MetricDef("replicas_available", "Available replicas", "count",
              'sum by (service_name)(label_replace(kube_deployment_status_replicas_available{namespace="@NS@"},'
              ' "service_name", "$1", "deployment", "(.*)"))'.replace('@NS@', _NS), "down", False, 1.0, "cluster"),
]}

_SERVICE_ID = re.compile(r"^[a-z0-9-]{1,60}$")


@dataclass
class RangeResult:
    state: SourceState
    detail: str
    query: str
    series: dict[str, list[tuple[datetime, float]]]  # service_name -> points


def query_range(s: Settings, query: str, start: datetime, end: datetime, step_s: int = 30) -> RangeResult:
    try:
        r = httpx.get(s.prometheus_url.rstrip("/") + "/api/v1/query_range",
                      params={"query": query, "start": start.timestamp(), "end": end.timestamp(), "step": step_s},
                      timeout=s.source_probe_timeout_s * 5)
        r.raise_for_status()
        body = r.json()
    except (httpx.HTTPError, ValueError) as e:
        return RangeResult(SourceState.ERROR, f"Prometheus query failed ({type(e).__name__}); not evidence about the service", query, {})
    if body.get("status") != "success":
        return RangeResult(SourceState.ERROR, f"Prometheus error: {body.get('error', 'unknown')}", query, {})
    series: dict[str, list[tuple[datetime, float]]] = {}
    for res in body["data"]["result"]:
        name = res["metric"].get("service_name", "")
        pts = [(datetime.fromtimestamp(float(t), timezone.utc), float(v)) for t, v in res["values"]
               if v not in ("NaN", "+Inf", "-Inf")]
        if pts:
            series[name] = pts
    if not series:
        return RangeResult(SourceState.EMPTY, "Query ran; no samples. This does not mean the service is healthy", query, {})
    return RangeResult(SourceState.OK, f"{len(series)} series", query, series)


def service_series(s: Settings, metric: str, service: str, start: datetime, end: datetime, step_s: int = 30) -> RangeResult:
    """One metric for one service, via a fixed template (service validated)."""
    if metric not in CATALOG:
        raise ValueError(f"unknown metric {metric}")
    if not _SERVICE_ID.match(service):
        raise ValueError("invalid service id")
    res = query_range(s, CATALOG[metric].promql, start, end, step_s)
    if res.state == SourceState.OK:
        res.series = {k: v for k, v in res.series.items() if k == service}
        if not res.series:
            return RangeResult(SourceState.EMPTY, f"No {metric} samples for {service}. This does not mean it is healthy",
                               res.query, {})
    return res
