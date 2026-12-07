"""Telemetry endpoints (Member 2 — Observability & Telemetry). Read-only.

  GET /api/v1/telemetry/health                       per-source health + per-service signal coverage
  GET /api/v1/telemetry/kubernetes/workloads         nodes, deployments, pods, recent warnings (Admin Control Center)
  GET /api/v1/telemetry/kubernetes/events/history    Kubernetes events stored in Loki (beyond the API's ~1 h)
  GET /api/v1/telemetry/scenarios                    the five fault scenarios and the signals each must produce
  GET /api/v1/telemetry/verify-fault                 did an injected fault show up in real telemetry?

Registered in app/main.py with: app.include_router(router_telemetry)."""
from __future__ import annotations

import time
from dataclasses import asdict
from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy.orm import Session

from app.core.config import Settings, get_settings
from app.db.session import get_db
from app.services.topology import Topology, get_topology
from app.telemetry import faults, health, kubernetes
from app.telemetry.config import TelemetryConfig, get_telemetry_config
from app.telemetry.http import ReadOnlyHttp
from app.telemetry.schemas import FaultVerification, TelemetryHealthReport, WorkloadsReport

router = APIRouter(prefix="/api/v1/telemetry", tags=["telemetry"])
HEALTH_TTL_S = 10.0
_health_cache: tuple[float, TelemetryHealthReport] | None = None


def _http(s: Settings) -> ReadOnlyHttp:
    return ReadOnlyHttp(timeout=s.source_probe_timeout_s * 3)


def _aware(t: datetime) -> datetime:
    return t if t.tzinfo else t.replace(tzinfo=timezone.utc)


@router.get("/health", response_model=TelemetryHealthReport)
def telemetry_health(fresh: bool = False, s: Settings = Depends(get_settings), cfg: TelemetryConfig = Depends(get_telemetry_config),
                     topo: Topology = Depends(get_topology)):
    """Cached for 10 s (it runs ~20 real queries); pass fresh=true to bypass."""
    global _health_cache
    if not fresh and _health_cache and time.monotonic() - _health_cache[0] < HEALTH_TTL_S:
        return _health_cache[1]
    with _http(s) as http:
        report = health.check_telemetry(s, cfg, list(topo.services), http)
    _health_cache = (time.monotonic(), report)
    return report


@router.get("/kubernetes/workloads", response_model=WorkloadsReport)
def kubernetes_workloads(s: Settings = Depends(get_settings)):
    with _http(s) as http:
        return kubernetes.workloads(s, http)


@router.get("/kubernetes/events/history")
def kubernetes_event_history(service: str, minutes: int = Query(60, ge=1, le=360), s: Settings = Depends(get_settings),
                             cfg: TelemetryConfig = Depends(get_telemetry_config), topo: Topology = Depends(get_topology)):
    if service not in topo:
        raise HTTPException(404, "unknown service")
    end = datetime.now(timezone.utc)
    with _http(s) as http:
        out = kubernetes.event_history(s, cfg, http, service, end - timedelta(minutes=minutes), end)
    return {"source": out.source, "label": out.label, "state": out.state, "detail": out.detail, "query": out.query,
            "window_start": out.start, "window_end": out.end, "records": [asdict(r) for r in out.records]}


@router.get("/scenarios")
def fault_scenarios():
    return faults.describe_scenarios()


@router.get("/verify-fault", response_model=FaultVerification)
def verify_fault(scenario: str | None = None, service: str | None = None,
                 experiment_id: str | None = Query(None, description="Admin Control Center experiment id (e.g. EXP-001); "
                                                   "supplies scenario, service, start and end"),
                 start: datetime | None = Query(None, description="experiment start (ISO 8601, UTC if no offset)"),
                 end: datetime | None = Query(None, description="experiment end; defaults to now"),
                 minutes: int = Query(10, ge=1, le=60, description="used when start is omitted: the last N minutes"),
                 s: Settings = Depends(get_settings), cfg: TelemetryConfig = Depends(get_telemetry_config),
                 topo: Topology = Depends(get_topology), db: Session = Depends(get_db)):
    try:
        if experiment_id:
            scenario, service, start_t, exp_end = faults.experiment_window(db, experiment_id)
            end_t = exp_end or datetime.now(timezone.utc)
        else:
            if not scenario or not service:
                raise ValueError("pass experiment_id, or scenario and service")
            end_t = _aware(end) if end else datetime.now(timezone.utc)
            start_t = _aware(start) if start else end_t - timedelta(minutes=minutes)
        with _http(s) as http:
            return faults.verify_fault(s, cfg, topo, http, scenario, service, start_t, end_t)
    except ValueError as e:
        raise HTTPException(422, str(e)) from e
