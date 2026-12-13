from typing import Literal
from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Query
from sqlalchemy import func, select
from sqlalchemy.orm import Session, object_session

from app.core.config import Settings, get_settings
from app.db.models import Incident, InvestigationRound, WorkerHeartbeat
from app.db.session import get_db
from app.schemas.common import IncidentStatus, Severity, SourceStatus
from app.schemas.incidents import (AlertOut, AnomalyEvent, EventResult, IncidentDetail,
                                   IncidentList, IncidentSummary)
from app.schemas.overview import IncidentCounts, OverviewResponse, ServiceCounts, TimeSeries
from app.schemas.topology import ServiceDetail, ServiceMetric, TopologyResponse
from app.services import evidence as ev_svc
from app.services import incident_manager as im
from app.services import overview as ov
from app.services.sources import probe_sources, prometheus_range
from app.services.topology import Topology, get_topology

router = APIRouter(prefix="/api/v1")


@router.get("/health")
def health():
    return {"status": "ok", "time": datetime.now(timezone.utc)}


@router.get("/ready")
def ready():
    """Readiness: the process is up AND its database answers and is at the current migration. Use it for orchestrator readiness probes;
    /health stays a pure liveness check."""
    from sqlalchemy import text

    from app.db.session import engine
    try:
        with engine.connect() as c:
            c.execute(text("select 1"))
            version = c.execute(text("select version_num from alembic_version")).scalar()
    except Exception:  # noqa: BLE001 - any failure means "not ready"; details stay in the log, not the response
        raise HTTPException(503, "Not ready: the database is unavailable or has not been migrated.") from None
    return {"status": "ready", "schema_version": version}


@router.get("/sources", response_model=list[SourceStatus])
def sources(s: Settings = Depends(get_settings)):
    return probe_sources(s)


@router.get("/overview", response_model=OverviewResponse)
def overview(db: Session = Depends(get_db), s: Settings = Depends(get_settings),
             topo: Topology = Depends(get_topology)):
    worker = ov.worker_status(db, s)
    active = ov.active_incidents(db)
    t = ov.build_topology(db, topo, s, worker=worker, all_open=active)     # reuse what was just read: the same rows are not fetched twice
    counts = {h: sum(1 for n in t.nodes if n.health == h) for h in ("healthy", "degraded", "failing", "unknown")}
    return OverviewResponse(
        generated_at=datetime.now(timezone.utc), environment=s.environment, application=topo.application,
        services=ServiceCounts(total=len(t.nodes), **counts),
        incidents=IncidentCounts(active=len(active), critical=sum(1 for i in active if i.severity == "critical"),
                                 alerts_today=ov.alerts_today(db),
                                 live=sum(1 for i in active if ov.is_fresh(i, s)), quiet=sum(1 for i in active if not ov.is_fresh(i, s))),
        worker=worker, sources=probe_sources(s), recent_activity=ov.recent_activity(db))


_METRICS = {
    "error_rate": ("Error rate", "%", "promql_error_rate", 100.0),
    "latency_p95": ("Latency p95", "ms", "promql_latency_p95_ms", 1.0),
    "throughput": ("Throughput", "req/s", "promql_throughput_rps", 1.0),
    "cpu": ("CPU", "cores", "promql_cpu_cores", 1.0),
    "memory": ("Memory", "MiB", "promql_memory_bytes", 1 / 1048576),
}


@router.get("/metrics/timeseries", response_model=TimeSeries)
def timeseries(metric: str = Query(..., description=f"one of {list(_METRICS)}"),
               minutes: int = Query(60, ge=5, le=360), s: Settings = Depends(get_settings)):
    if metric not in _METRICS:
        raise HTTPException(422, f"unknown metric '{metric}'")
    label, unit, attr, scale = _METRICS[metric]
    return prometheus_range(s, metric, label, unit, getattr(s, attr), minutes=minutes, scale=scale)


@router.get("/topology", response_model=TopologyResponse)
def topology(db: Session = Depends(get_db), s: Settings = Depends(get_settings), topo: Topology = Depends(get_topology)):
    return ov.build_topology(db, topo, s)


@router.get("/services/{service_id}", response_model=ServiceDetail)
def service_detail(service_id: str, db: Session = Depends(get_db), s: Settings = Depends(get_settings),
                   topo: Topology = Depends(get_topology)):
    node = next((n for n in ov.build_topology(db, topo, s).nodes if n.id == service_id), None)
    if node is None:
        raise HTTPException(404, "unknown service")
    from app.services.prom import CATALOG, query_range
    from app.schemas.common import SourceState
    end = datetime.now(timezone.utc)
    metrics = []
    for name in ("error_rate", "latency_p95", "throughput", "cpu", "memory_pct"):
        m = CATALOG[name]
        r = query_range(s, m.promql, end - timedelta(minutes=60), end, s.poll_interval_s)
        pts = r.series.get(service_id)
        if r.state == SourceState.OK and pts:
            vals = sorted(v for _, v in pts)
            metrics.append(ServiceMetric(name=m.label, unit=m.unit, value=pts[-1][1], baseline=vals[len(vals) // 2]))
        else:
            why = r.detail if r.state != SourceState.OK else (
                f"No {m.label} samples for this service" + (" (service emits no spans in this image version)" if m.source == "traces" else ""))
            metrics.append(ServiceMetric(name=m.label, unit=m.unit, unavailable_reason=f"{r.state.value}: {why}"))
    return ServiceDetail(node=node, incidents=node.active_incident_ids, metrics=metrics)


def _summary(i: Incident, s: Settings, investigated: set[str] | None = None) -> IncidentSummary:
    """`investigated` = ids of incidents that have at least one investigation round. A list passes it (one query for all incidents);
    a single incident leaves it None and is looked up on its own."""
    alerting = sorted({a.service for a in i.alerts}, key=lambda x: (x != i.service, x))     # the suspected origin first, then the rest
    sess = object_session(i)
    if investigated is not None:
        started = i.id in investigated
    else:
        started = bool(sess and sess.scalar(select(func.count()).select_from(InvestigationRound).where(InvestigationRound.incident_id == i.id)))
    recent = (datetime.now(timezone.utc) - (i.first_detected_at if i.first_detected_at.tzinfo else i.first_detected_at.replace(tzinfo=timezone.utc))).total_seconds() < 1800
    live = ov.incident_activity(i, s) == "live"
    needs = ov.incident_activity(i, s) != "closed" and not started and not i.investigation_hold and (live or recent)
    return IncidentSummary(
        dismissed_at=i.dismissed_at, alerting_services=alerting, origin_basis=im.origin_basis(list(i.alerts), i.service), needs_investigation=needs,
        id=i.id, title=i.title, service=i.service, environment=i.environment, severity=i.severity,
        status=i.status, source=i.source, related_services=i.related_services, alert_count=len(i.alerts),
        first_detected_at=i.first_detected_at, last_updated_at=i.last_updated_at,
        engineer_decision=i.engineer_decision, recovery_status=i.recovery_status, activity=ov.incident_activity(i, s),
        acknowledged_at=i.acknowledged_at, acknowledged_by=i.acknowledged_by, assignee=i.assignee, resolution_note=i.resolution_note,
        investigation_hold=i.investigation_hold)


@router.post("/incidents/events", response_model=EventResult, status_code=201)
def post_event(ev: AnomalyEvent, bg: BackgroundTasks, db: Session = Depends(get_db), topo: Topology = Depends(get_topology)):
    try:
        res = im.ingest_event(db, topo, ev)
    except im.UnknownServiceError as e:
        raise HTTPException(422, str(e)) from e
    # Read-only evidence collection runs after the response, so detection is never slowed down by it. It is skipped when the
    # incident's evidence is already current, was gathered moments ago, or is being gathered right now.
    bg.add_task(ev_svc.auto_collect, res.incident_id)
    return res


@router.get("/incidents", response_model=IncidentList)
def list_incidents(status: IncidentStatus | None = None, severity: Severity | None = None,
                   service: str | None = None, q: str | None = None,
                   activity: Literal["live", "quiet", "closed"] | None = None,
                   db: Session = Depends(get_db), s: Settings = Depends(get_settings)):
    stmt = select(Incident).order_by(Incident.last_updated_at.desc())
    if status:
        stmt = stmt.where(Incident.status == status.value)
    if severity:
        stmt = stmt.where(Incident.severity == severity.value)
    if service:
        stmt = stmt.where(Incident.service == service)
    items = list(db.scalars(stmt))
    if q:
        ql = q.lower()
        items = [i for i in items if ql in i.id.lower() or ql in i.title.lower() or ql in i.service.lower()]
    if activity:
        items = [i for i in items if ov.incident_activity(i, s) == activity]
    investigated = set(db.scalars(select(InvestigationRound.incident_id).distinct()))     # one query for the whole list, not one per incident
    return IncidentList(items=[_summary(i, s, investigated) for i in items], total=len(items),
                        raw_alerts=sum(sum(a.duplicate_count for a in i.alerts) for i in items))


def _ai_state(db: Session, inc: Incident) -> str:
    from app.db.models import InvestigationRound
    rounds = list(db.scalars(select(InvestigationRound).where(InvestigationRound.incident_id == inc.id)))
    if not rounds:
        return "running" if inc.status == "investigating" else "not_started"
    return "completed" if any(r.hypotheses for r in rounds) else "unavailable"


@router.get("/incidents/{incident_id}", response_model=IncidentDetail)
def get_incident(incident_id: str, db: Session = Depends(get_db), topo: Topology = Depends(get_topology),
                 s: Settings = Depends(get_settings)):
    inc = db.get(Incident, incident_id)
    if inc is None:
        raise HTTPException(404, "incident not found")
    origin = inc.service
    alerts = [AlertOut(id=a.id, service=a.service, metric=a.metric, current_value=a.current_value,
                       baseline=a.baseline, unit=a.unit, trigger=a.trigger, rule=a.rule, mad_score=a.mad_score,
                       ewma_confirmed=None if a.ewma_confirmed is None else bool(a.ewma_confirmed),
                       consecutive_checks=a.consecutive_checks, severity=a.severity, description=a.description,
                       detected_at=a.detected_at, duplicate_count=a.duplicate_count,
                       role=im.alert_role(topo, origin, a.service), prometheus_alert=a.prom_alert,
                       prometheus_active_at=a.prom_active_at) for a in inc.alerts]
    affected = sorted(c for c in topo.transitive_callers(origin) if c in {a.service for a in inc.alerts})
    return IncidentDetail(**_summary(inc, s).model_dump(), alerts=alerts, downstream_affected=affected,
                          ai_investigation=_ai_state(db, inc), basic_summary=ov.basic_summary(inc, topo))


@router.post("/worker/heartbeat", status_code=204)
def heartbeat(ok: bool = True, error: str | None = None, db: Session = Depends(get_db),
              s: Settings = Depends(get_settings)):
    """Called by the monitoring worker (Phase 3) after every poll."""
    now = datetime.now(timezone.utc)
    hb = db.get(WorkerHeartbeat, "monitor") or WorkerHeartbeat(worker_id="monitor")
    hb.last_poll_at, hb.interval_seconds = now, s.poll_interval_s
    hb.last_error = None if ok else (error or "poll failed")
    if ok:
        hb.last_success_at = now
    db.add(hb)
    db.commit()
