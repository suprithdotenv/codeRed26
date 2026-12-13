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
from app.services.incident_manager import ACTIVE, origin_basis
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


def _own_signals(incidents: list[Incident], s: Settings, now: datetime) -> dict[str, list[dict]]:
    """OBSERVED telemetry per service: each service's own alerts that were re-seen within the freshness window, newest value per metric.
    Nothing here comes from the call graph: a service appears only if an alert was raised for IT."""
    horizon = now - timedelta(seconds=s.health_fresh_window_s)
    out: dict[str, dict[str, dict]] = {}
    for inc in incidents:
        for a in inc.alerts:
            seen = a.last_seen_at or a.detected_at
            seen = seen if seen.tzinfo else seen.replace(tzinfo=timezone.utc)
            if seen < horizon:
                continue
            cur = out.setdefault(a.service, {}).get(a.metric)
            if cur is None or seen > cur["_seen"]:
                out[a.service][a.metric] = {"metric": a.metric, "value": a.current_value, "unit": a.unit, "trigger": a.trigger, "rule": a.prom_alert or a.rule,
                                            "incident_id": inc.id, "_seen": seen}
    return {svc: [{k: v for k, v in sig.items() if k != "_seen"} for sig in sigs.values()] for svc, sigs in out.items()}


def _shows_down(signals: list[dict]) -> str | None:
    """Only two signals mean 'effectively down'; every other alert is 'degraded'."""
    for g in signals:
        if g["value"] is None:
            continue
        if g["metric"] == "replicas_available" and g["value"] <= 0:
            return "no available replicas"
        if g["metric"] == "error_rate" and g["value"] >= 50:
            return f"{g['value']:.0f}% of requests failing"
    return None


def build_topology(db: Session, topo: Topology, s: Settings, *, worker: WorkerStatus | None = None,
                   all_open: list[Incident] | None = None) -> TopologyResponse:
    """`worker` and `all_open` may be passed by a caller that already loaded them, so one request does not read the same rows twice
    (each read is a network round trip to a hosted database)."""
    worker = worker if worker is not None else worker_status(db, s)
    all_open = all_open if all_open is not None else active_incidents(db)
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
    own = _own_signals(all_open, s, now)

    nodes: list[ServiceNode] = []
    for sid, d in topo.services.items():
        sigs = own.get(sid, [])
        if sigs:
            # Health is what the telemetry shows about THIS service: it has an alert of its own that is still being re-observed. Degraded by default;
            # Failing only when a signal shows it is effectively down. Neither the incident's severity, nor being the structural origin, nor depending
            # on (or being called by) an alerting service changes health.
            down = _shows_down(sigs)
            health = ServiceHealth.FAILING if down else ServiceHealth.DEGRADED
            top = sigs[0]
            what = ", ".join(f"{g['metric']}{'' if g['value'] is None else ' ' + format(g['value'], '.3g') + (g['unit'] or '')}" for g in sigs[:3])
            reason = (f"Telemetry shows it is effectively down ({down}). " if down else "Its own alert is firing: ") + f"{what} (incident {top['incident_id']})"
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
            is_alerting=bool(own.get(sid)), alert_signals=own.get(sid, []),
            origin_basis=origin_basis(next(i for i in origin_of[sid]).alerts, sid) if sid in origin_of else None,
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
