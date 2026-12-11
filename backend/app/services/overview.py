"""Derives service health, counts and worker status strictly from stored incidents and the
worker heartbeat. A service with no telemetry is UNKNOWN, never healthy."""
from datetime import datetime, timedelta, timezone

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.db.models import Alert, Incident, WorkerHeartbeat
from app.schemas.common import IncidentStatus, ServiceHealth, Severity
from app.schemas.overview import ActivityItem, WorkerState, WorkerStatus
from app.schemas.topology import ServiceEdge, ServiceNode, TopologyResponse
from app.services.incident_manager import ACTIVE
from app.services.topology import Topology


def worker_status(db: Session, s: Settings) -> WorkerStatus:
    hb = db.scalars(select(WorkerHeartbeat).limit(1)).first()
    if hb is None or hb.last_poll_at is None:
        return WorkerStatus(state=WorkerState.NEVER_STARTED, interval_seconds=s.poll_interval_s,
                            last_poll_at=None, last_success_at=None, last_error=None)
    fresh = hb.last_success_at and datetime.now(timezone.utc) - hb.last_success_at < timedelta(seconds=s.worker_stale_after_s)
    return WorkerStatus(state=WorkerState.RUNNING if fresh else WorkerState.STALE,
                        interval_seconds=hb.interval_seconds, last_poll_at=hb.last_poll_at,
                        last_success_at=hb.last_success_at, last_error=hb.last_error)


def is_fresh(i: Incident, s: Settings, now: datetime | None = None) -> bool:
    """True while the incident has had an alert within `health_fresh_window_s`. The single rule behind both service health
    and incident activity, so the two can never disagree."""
    horizon = (now or datetime.now(timezone.utc)) - timedelta(seconds=s.health_fresh_window_s)
    t = i.last_alert_at or i.last_updated_at  # last_alert_at is NULL only for rows created before it existed
    t = t if t.tzinfo else t.replace(tzinfo=timezone.utc)
    return t >= horizon


def incident_activity(i: Incident, s: Settings, now: datetime | None = None) -> str:
    """live  = still open and alerting now (its service is coloured by it);
    quiet = still open, no recent alert (the service has recovered or the fault is not re-observed), awaiting the engineer;
    closed = resolved or rejected. Nothing is closed automatically by this classification."""
    if i.status not in [x.value for x in ACTIVE]:
        return "closed"
    return "live" if is_fresh(i, s, now) else "quiet"


def active_incidents(db: Session) -> list[Incident]:
    return list(db.scalars(select(Incident).where(Incident.status.in_([x.value for x in ACTIVE]))))


def build_topology(db: Session, topo: Topology, s: Settings) -> TopologyResponse:
    worker = worker_status(db, s)
    all_open = active_incidents(db)
    # Health reflects the CURRENT situation. A fault that persists is re-observed on every poll, which refreshes the incident, so an
    # incident that has had no alert for a while is not evidence that its service is failing now. It stays linked to the service
    # (active_incident_ids) but does not colour it.
    now = datetime.now(timezone.utc)
    incidents = [i for i in all_open if is_fresh(i, s, now)]
    stale_of: dict[str, list[Incident]] = {}
    for inc in all_open:
        if not is_fresh(inc, s, now):
            for sid in {inc.service, *topo.transitive_callers(inc.service)}:
                stale_of.setdefault(sid, []).append(inc)
    origin_of: dict[str, list[Incident]] = {}
    affected_of: dict[str, list[Incident]] = {}
    for inc in incidents:
        origin_of.setdefault(inc.service, []).append(inc)
        for c in topo.transitive_callers(inc.service):
            affected_of.setdefault(c, []).append(inc)
    failure_nodes = set(origin_of) | set(affected_of)

    nodes: list[ServiceNode] = []
    for sid, d in topo.services.items():
        if sid in origin_of:
            incs = origin_of[sid]
            sev = max((Severity(i.severity) for i in incs), key=[Severity.LOW, Severity.MEDIUM, Severity.HIGH, Severity.CRITICAL].index)
            health = ServiceHealth.FAILING if sev in (Severity.CRITICAL, Severity.HIGH) else ServiceHealth.DEGRADED
            reason = f"Suspected origin of {', '.join(i.id for i in incs)} (structural hypothesis, not proven)"
        elif sid in affected_of:
            health, reason = ServiceHealth.DEGRADED, f"Depends on the suspected origin of {', '.join(i.id for i in affected_of[sid])}"
        elif worker.state == WorkerState.RUNNING:
            health, reason = ServiceHealth.HEALTHY, "No anomaly at the last successful poll"
            if sid in stale_of:
                ids = sorted(i.id for i in stale_of[sid])
                shown = ", ".join(ids[-3:]) + (f" and {len(ids) - 3} older" if len(ids) > 3 else "")
                reason = f"No alert for over {s.health_fresh_window_s // 60} min {s.health_fresh_window_s % 60} s. Open incident(s) not yet closed: {shown}"
        else:
            health, reason = ServiceHealth.UNKNOWN, "No telemetry: the monitoring worker has not reported recently"
        nodes.append(ServiceNode(
            id=sid, label=d.label, kind=d.kind, language=d.language, health=health, health_reason=reason,
            is_suspected_origin=sid in origin_of, is_downstream_affected=sid in affected_of and sid not in origin_of,
            callers=sorted(topo.callers(sid)), callees=sorted(topo.callees(sid)),
            active_incident_ids=sorted({i.id for i in origin_of.get(sid, []) + affected_of.get(sid, []) + stale_of.get(sid, [])}),
        ))
    # An edge is on the failure path when the callee is the origin/failing and the caller is affected.
    edges = [ServiceEdge(source=a, target=b, on_failure_path=(b in failure_nodes and a in failure_nodes))
             for a, b in topo.edges]
    return TopologyResponse(application=topo.application, verified=topo.verified, nodes=nodes, edges=edges)


def recent_activity(db: Session, limit: int = 15) -> list[ActivityItem]:
    rows = db.scalars(select(Alert).order_by(Alert.detected_at.desc()).limit(limit))
    return [ActivityItem(at=a.detected_at, kind="alert", title=f"{a.service} · {a.metric}",
                         detail=a.description or f"{a.trigger.replace('_', ' ')} alert",
                         incident_id=a.incident_id, severity=a.severity) for a in rows]


def alerts_today(db: Session) -> int:
    midnight = datetime.now(timezone.utc).replace(hour=0, minute=0, second=0, microsecond=0)
    return len(list(db.scalars(select(Alert.id).where(Alert.detected_at >= midnight))))


def basic_summary(inc: Incident, topo: Topology) -> str:
    """Deterministic summary available even when Gemini is not."""
    label = topo.services[inc.service].label
    affected = sorted(topo.services[c].label for c in topo.transitive_callers(inc.service)
                      if c in {a.service for a in inc.alerts})
    parts = [f"{len(inc.alerts)} alert(s) grouped. Suspected origin: {label} (structural: the deepest alerting service in the call chain)."]
    if affected:
        parts.append(f"Downstream symptoms observed in: {', '.join(affected)}.")
    return " ".join(parts)


TERMINAL = (IncidentStatus.RESOLVED, IncidentStatus.REJECTED)
