"""Read-only probes + Prometheus range queries. Every failure is surfaced as a SourceState;
nothing is ever substituted with placeholder data."""
import logging
import statistics
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone

import httpx

from app.core.config import Settings
from app.schemas.common import SourceName, SourceState, SourceStatus
from app.schemas.overview import SeriesPoint, TimeSeries

log = logging.getLogger("trace.sources")


def _probe(name: SourceName, url: str, path: str, timeout: float) -> SourceStatus:
    started = time.perf_counter()
    now = datetime.now(timezone.utc)
    try:
        r = httpx.get(url.rstrip("/") + path, timeout=timeout)
        ms = (time.perf_counter() - started) * 1000
        if r.status_code < 400:
            return SourceStatus(source=name, state=SourceState.OK, detail="Reachable", endpoint=url,
                                latency_ms=round(ms, 1), checked_at=now)
        return SourceStatus(source=name, state=SourceState.ERROR, detail=f"HTTP {r.status_code}",
                            endpoint=url, latency_ms=round(ms, 1), checked_at=now)
    except httpx.HTTPError as e:
        return SourceStatus(source=name, state=SourceState.ERROR,
                            detail=f"Unreachable ({type(e).__name__})", endpoint=url, checked_at=now)


def probe_sources(s: Settings) -> list[SourceStatus]:
    t = s.source_probe_timeout_s
    jobs = [
        (SourceName.PROMETHEUS, s.prometheus_url, "/-/ready"),
        (SourceName.LOKI, s.loki_url, "/ready"),
        (SourceName.JAEGER, s.jaeger_url, "/api/services"),
    ]
    with ThreadPoolExecutor(max_workers=3) as ex:
        results = list(ex.map(lambda j: _probe(j[0], j[1], j[2], t), jobs))
    if s.kubernetes_enabled:
        results.append(_probe(SourceName.KUBERNETES, s.kubernetes_url, f"/api/v1/namespaces/{s.kubernetes_namespace}", t))
    else:
        results.append(SourceStatus(source=SourceName.KUBERNETES, state=SourceState.ERROR,
                                    detail="Disabled (TRACE_KUBERNETES_ENABLED=false)", checked_at=datetime.now(timezone.utc)))
    return results


def prometheus_range(s: Settings, metric: str, label: str, unit: str, query: str,
                     minutes: int = 60, step_s: int = 30, scale: float = 1.0) -> TimeSeries:
    end = datetime.now(timezone.utc)
    start = end - timedelta(minutes=minutes)

    def fail(state: SourceState, reason: str) -> TimeSeries:
        return TimeSeries(metric=metric, label=label, unit=unit, state=state, reason=reason,
                          current=None, baseline=None, points=[], query=query)

    try:
        r = httpx.get(
            s.prometheus_url.rstrip("/") + "/api/v1/query_range",
            params={"query": query, "start": start.timestamp(), "end": end.timestamp(), "step": step_s},
            timeout=s.source_probe_timeout_s * 3,
        )
        r.raise_for_status()
        body = r.json()
    except (httpx.HTTPError, ValueError) as e:
        return fail(SourceState.ERROR, f"Prometheus query failed ({type(e).__name__}). This is not evidence about the service.")
    if body.get("status") != "success":
        return fail(SourceState.ERROR, f"Prometheus error: {body.get('error', 'unknown')}")
    result = body["data"]["result"]
    if not result:
        return fail(SourceState.EMPTY, "Query completed with no samples. This does not mean the service is healthy.")
    pts = [SeriesPoint(t=datetime.fromtimestamp(float(t), timezone.utc), v=float(v) * scale)
           for t, v in result[0]["values"] if v not in ("NaN", "+Inf", "-Inf")]
    if not pts:
        return fail(SourceState.EMPTY, "Series contained only NaN/Inf samples.")
    return TimeSeries(metric=metric, label=label, unit=unit, state=SourceState.OK, reason=None,
                      current=pts[-1].v, baseline=statistics.median(p.v for p in pts), points=pts, query=query)
