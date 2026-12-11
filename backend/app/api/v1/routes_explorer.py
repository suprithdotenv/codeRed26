"""Live Telemetry Explorer endpoints. Read-only; they only query the configured Prometheus, Loki and Jaeger.

  GET /api/v1/explorer/summary           per-source health, latest timestamps, record counts, per-service coverage
  GET /api/v1/explorer/metrics           every metric panel for one service (real PromQL range queries)
  GET /api/v1/explorer/metrics/compare   one metric across all services (instant query)
  GET /api/v1/explorer/logs              Loki log records + counts + volume histogram
  GET /api/v1/explorer/traces            Jaeger trace summaries
  GET /api/v1/explorer/traces/{id}       one trace as a span tree with real parent links

A failing upstream is reported inside the payload as state="error"; it is never replaced by sample data. Source URLs never
leave the server. See app/telemetry/explorer.py for the data-integrity rules."""
from __future__ import annotations

import time
from datetime import datetime, timedelta, timezone

import httpx
from fastapi import APIRouter, Depends, HTTPException, Query

from app.core.config import Settings, get_settings
from app.services.topology import Topology, get_topology
from app.telemetry import explorer as ex
from app.telemetry.config import TelemetryConfig, get_telemetry_config
from app.telemetry.http import ReadOnlyHttp, describe

router = APIRouter(prefix="/api/v1/explorer", tags=["explorer"])
SUMMARY_TTL_S = 10.0
_summary_cache: dict[int, tuple[float, dict]] = {}


def _http(s: Settings) -> ReadOnlyHttp:
    return ReadOnlyHttp(timeout=s.source_probe_timeout_s * 5)


def _aware(t: datetime) -> datetime:
    return t if t.tzinfo else t.replace(tzinfo=timezone.utc)


def _window(source: str, minutes: int, start: datetime | None, end: datetime | None) -> tuple[datetime, datetime, bool]:
    """The window to query, never wider than the source's retention. Returns (start, end, clamped)."""
    now = datetime.now(timezone.utc)
    cap = timedelta(minutes=ex.RETENTION[source]["minutes"])
    if start is not None:
        e = _aware(end) if end else now
        s_ = _aware(start)
        if e <= s_:
            raise HTTPException(422, "end must be after start")
        clamped = (e - s_) > cap or (now - s_) > cap
        s_ = max(s_, now - cap)
        return s_, min(e, now), clamped
    m, clamped = ex.clamp_minutes(minutes, source)
    return now - timedelta(minutes=m), now, clamped


def _check(service: str | None, topo: Topology, extra: tuple[str, ...] = ()) -> str | None:
    if service is None or service == "":
        return None
    if service in extra:
        return service
    try:
        return ex.check_service(service, list(topo.services))
    except ValueError as e:
        raise HTTPException(404, str(e)) from None


@router.get("/summary")
def summary(minutes: int = Query(60, ge=1, le=360), s: Settings = Depends(get_settings), cfg: TelemetryConfig = Depends(get_telemetry_config),
            topo: Topology = Depends(get_topology)):
    hit = _summary_cache.get(minutes)
    if hit and time.monotonic() - hit[0] < SUMMARY_TTL_S:
        return hit[1]
    with _http(s) as http:
        out = ex.summary(s, cfg, http, list(topo.services), minutes)
    _summary_cache[minutes] = (time.monotonic(), out)
    return out


@router.get("/metrics")
def metrics(service: str, minutes: int = Query(30, ge=1, le=360), s: Settings = Depends(get_settings), cfg: TelemetryConfig = Depends(get_telemetry_config),
            topo: Topology = Depends(get_topology)):
    svc = _check(service, topo)
    with _http(s) as http:
        return ex.metric_panels(s, cfg, http, svc, minutes)


@router.get("/metrics/compare")
def metrics_compare(metric: str, s: Settings = Depends(get_settings), cfg: TelemetryConfig = Depends(get_telemetry_config), topo: Topology = Depends(get_topology)):
    if metric not in ex.PANEL_BY_ID:
        raise HTTPException(422, f"metric must be one of {', '.join(ex.PANEL_BY_ID)}")
    with _http(s) as http:
        return ex.metric_compare(s, cfg, http, metric, list(topo.services))


@router.get("/logs")
def logs(service: str | None = None, level: str | None = None, q: str | None = Query(None, max_length=100), minutes: int = Query(15, ge=1, le=360),
         start: datetime | None = None, end: datetime | None = None, limit: int = Query(200, ge=1, le=500), s: Settings = Depends(get_settings),
         topo: Topology = Depends(get_topology)):
    svc = _check(service, topo, extra=(ex.K8S_EVENTS,))
    s_, e_, clamped = _window("loki", minutes, start, end)
    try:
        with _http(s) as http:
            rec = ex.log_records(s, http, svc, level, q or None, s_, e_, limit)
            stats = ex.log_stats(s, http, svc, level, q or None, s_, e_)
    except ValueError as e:
        raise HTTPException(422, str(e)) from None
    return {**rec, "stats": stats, "clamped": clamped, "retention": ex.RETENTION["loki"]["text"], "service": svc,
            "level_note": "Severity is Loki's detected_level. Lines that carry no level are shown as 'no level'; none is guessed."}


@router.get("/traces")
def traces(service: str | None = None, minutes: int = Query(15, ge=1, le=360), start: datetime | None = None, end: datetime | None = None,
           limit: int = Query(30, ge=1, le=100), status: str | None = Query(None, pattern="^(ok|error)$"), min_ms: float | None = Query(None, ge=0, le=60000),
           operation: str | None = Query(None, max_length=120), s: Settings = Depends(get_settings), topo: Topology = Depends(get_topology)):
    svc = _check(service, topo)
    s_, e_, clamped = _window("jaeger", minutes, start, end)
    note = None
    try:
        with _http(s) as http:
            if svc is None:
                svc = "frontend"
                note = "All services: Jaeger searches one service at a time, so this lists the requests that entered through frontend. Choose a service to see its traces."
            # Status is judged from each trace's spans, so Jaeger cannot filter on it: search deeper, then filter, then cap.
            out = ex.trace_list(s, http, svc, s_, e_, 100 if status else limit, status, min_ms, operation or None, show=limit)
    except ValueError as e:
        raise HTTPException(422, str(e)) from None
    return {**out, "clamped": clamped, "retention": ex.RETENTION["jaeger"]["text"], "note": note}


@router.get("/traces/{trace_id}")
def trace(trace_id: str, s: Settings = Depends(get_settings)):
    try:
        with _http(s) as http:
            return ex.trace_detail(s, http, trace_id)
    except ValueError as e:
        raise HTTPException(422, str(e)) from None
    except LookupError as e:
        raise HTTPException(404, str(e)) from None
    except httpx.HTTPStatusError as e:
        if e.response.status_code == 404:
            raise HTTPException(404, "trace not found (Jaeger keeps only recent traces in memory)") from None
        raise HTTPException(502, f"Jaeger query failed ({describe(e)})") from None
    except ex.QUERY_ERRORS as e:
        raise HTTPException(502, f"Jaeger query failed ({describe(e)})") from None
