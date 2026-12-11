"""Incident manager (PDF §6.2): validate, deduplicate, group by dependency relationship + time
window, assign ID, persist. Grouping is NOT mere time proximity — an alert only joins an
incident when its service is dependency-related to a service already in that incident."""
import threading
import logging
from datetime import datetime, timedelta

from sqlalchemy import or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.db.models import Alert, Incident, utcnow
from app.schemas.common import IncidentStatus, Severity
from app.schemas.incidents import AnomalyEvent, EventResult
from app.services import cooldown
from app.services.recovery import reopen_if_monitored_automatically
from app.services.topology import Topology

log = logging.getLogger("trace.incidents")
ACTIVE = (IncidentStatus.OPEN, IncidentStatus.INVESTIGATING, IncidentStatus.AWAITING_REVIEW)
_SEV_ORDER = [Severity.LOW, Severity.MEDIUM, Severity.HIGH, Severity.CRITICAL]


class UnknownServiceError(ValueError):
    pass


def _next_id(db: Session) -> str:
    ids = db.scalars(select(Incident.id)).all()
    n = max((int(i.split("-")[1]) for i in ids if i.startswith("INC-")), default=0)
    return f"INC-{n + 1:03d}"


def fingerprint(ev: AnomalyEvent) -> str:
    return f"{ev.service}|{ev.metric}"


def determine_origin(topo: Topology, alerts: list[Alert]) -> str:
    """Suspected origin = an alerting service none of whose dependencies are also alerting
    (the deepest alerting point in the call chain). Ties go to the earliest alert.
    This is a structural hypothesis, not a proven root cause."""
    first_seen: dict[str, datetime] = {}
    for a in sorted(alerts, key=lambda x: x.detected_at):
        first_seen.setdefault(a.service, a.detected_at)
    alerting = set(first_seen)
    candidates = [s for s in alerting if not (topo.transitive_callees(s) & alerting)]
    return min(candidates, key=lambda s: first_seen[s])


def origin_basis(alerts: list[Alert], origin: str) -> str:
    """Why this service is the suspected origin, and how strong the signal on it is. It never says 'root cause': the choice is structural."""
    mine = [a for a in alerts if a.service == origin]
    direct = next((a for a in mine if a.prom_alert or a.trigger == "critical_rule"), None)
    signal = (f"a direct signal on it ({direct.prom_alert or direct.rule or 'critical rule'}: {direct.metric})" if direct
              else f"a statistical anomaly only ({mine[0].metric})" if mine else "no alert of its own")
    return f"Chosen as the deepest alerting service in the declared call graph (no service it depends on is also alerting); {signal}. A structural hypothesis, not evidence of cause."


def alert_role(topo: Topology, origin: str, service: str) -> str:
    if service == origin:
        return "origin"
    if service in topo.transitive_callers(origin):
        return "downstream_symptom"
    return "independent"


def _find_group_target(db: Session, topo: Topology, ev: AnomalyEvent) -> Incident | None:
    """Which active incident, if any, does this alert belong to?

    1. The same alert (service + metric) already open in a recently active incident: it is the same problem continuing,
       whatever the incident's age, so it refreshes that incident instead of opening a duplicate.
    2. A different alert joins only a young incident that gained a NEW alert recently (re-observations of an old alert keep
       the incident open but do not count, otherwise a lingering alert would let it absorb every later fault) and whose
       services directly neighbour the alerting service. Transitive "related" is deliberately not used: with `frontend` calling almost everything it made
       every service related to every incident and merged unrelated faults into one long-lived incident."""
    cfg = get_settings()
    window = timedelta(seconds=cfg.grouping_window_s)
    max_age = timedelta(seconds=cfg.grouping_max_age_s)
    fp = fingerprint(ev)
    cutoff = ev.detected_at - window
    # An incident whose recovery is being verified stays a candidate for its own alert however long it has been quiet:
    # if that alert fires again the problem has not gone away, and a duplicate incident would hide that.
    candidates = list(db.scalars(select(Incident).where(
        Incident.status.in_([s.value for s in ACTIVE]),
        or_(Incident.last_updated_at >= cutoff, Incident.recovery_status == "monitoring")).order_by(Incident.first_detected_at)))
    for inc in candidates:
        if any(a.fingerprint == fp for a in inc.alerts):
            return inc
    eligible = []
    for inc in candidates:
        newest_alert = max((a.detected_at for a in inc.alerts), default=inc.first_detected_at)
        if newest_alert >= cutoff and ev.detected_at - inc.first_detected_at <= max_age:
            eligible.append((newest_alert, inc))
    # A service that already belongs to an incident (its origin or a service it already involves) always wins over a mere
    # neighbour match. Without this, a shared caller such as `frontend` could pull a second, independent incident's own
    # origin alert into the first incident (measured: cartservice's alert joined an adservice incident because frontend had).
    own = [(t, inc) for t, inc in eligible if ev.service in {inc.service, *inc.related_services}]
    if own:
        return max(own, key=lambda x: (x[0], x[1].first_detected_at))[1]
    # Failures propagate UP the call graph (a failing callee makes its callers slow or erroring), so:
    #   * the alerting service is a direct CALLER of a service already in the incident: a symptom, so it joins;
    #   * the alerting service is a direct CALLEE of the incident's ORIGIN: the root cause detected after its symptom, so it joins.
    # It does NOT join merely because it is a callee of some symptom service. `frontend` calls nearly everything, so that reading
    # would chain every independent fault into one incident (measured: recommendationservice, adservice and cartservice faults
    # minutes apart all merged through frontend).
    callees_of_ev = topo.callees(ev.service)
    near = [(t, inc) for t, inc in eligible
            if (callees_of_ev & {inc.service, *inc.related_services}) or inc.service in topo.callers(ev.service)]
    if near:   # a symptom alert fitting several incidents joins the one that has been alerting most recently
        return max(near, key=lambda x: (x[0], x[1].first_detected_at))[1]
    return None


_INGEST_LOCK = threading.Lock()


def ingest_event(db: Session, topo: Topology, ev: AnomalyEvent) -> EventResult:
    """Grouping and ID allocation read-then-write, so two simultaneous alerts could pick the same new incident ID (or both open an incident).
    Ingestion is serialised inside this process; if another process wins the same ID anyway, the loser rolls back and re-runs, and its
    second pass then finds the incident the winner created and attaches to it instead of creating a duplicate."""
    with _INGEST_LOCK:
        try:
            return _ingest_event(db, topo, ev)
        except IntegrityError:
            db.rollback()
            return _ingest_event(db, topo, ev)


def _ingest_event(db: Session, topo: Topology, ev: AnomalyEvent) -> EventResult:
    if ev.service not in topo:
        raise UnknownServiceError(f"service '{ev.service}' is not in the declared topology")
    env = ev.environment or get_settings().environment
    fp = fingerprint(ev)
    now = utcnow()

    target = _find_group_target(db, topo, ev)
    if target is not None:
        dup = next((a for a in target.alerts if a.fingerprint == fp), None)
        if dup is not None:
            dup.duplicate_count += 1
            dup.last_seen_at = now
            if ev.prometheus_alert and not dup.prom_alert:   # the same alert, now also confirmed by a Prometheus rule: keep that fact
                dup.prom_alert, dup.prom_active_at = ev.prometheus_alert, ev.prometheus_active_at
            dup.current_value = ev.current_value if ev.current_value is not None else dup.current_value
            target.last_updated_at = now
            target.last_alert_at = now
            reopen_if_monitored_automatically(db, target)
            db.commit()
            return EventResult(incident_id=target.id, action="deduplicated",
                               reason=f"same service+metric already alerting in {target.id}")
        action, inc = "joined", target
        reason = f"{ev.service} is a direct caller of a service in {target.id}, or a direct callee of its origin, within the grouping window"
    elif (hit := cooldown.check(db, fp, ev.trigger.value, ev.detected_at, get_settings().alert_cooldown_s)) is not None:
        # No active incident wants this alert, but the same statistical alert was just resolved: snooze it instead of
        # opening a new incident. Nothing is written; the worker logs the "suppressed" action it gets back.
        log.info("event suppressed by cooldown", extra={"ctx": {"incident": hit.incident_id, "fingerprint": fp}})
        return EventResult(incident_id=hit.incident_id, action="suppressed", reason=hit.reason(fp))
    else:
        action = "created"
        reason = "no active related incident"
        inc = Incident(id=_next_id(db), title="", service=ev.service, environment=env,
                       severity=ev.severity.value, status=IncidentStatus.OPEN.value,
                       source="fixture" if get_settings().evidence_fixture_file else ("manual" if ev.trigger.value == "manual" else "detector"),
                       related_services=[], first_detected_at=ev.detected_at, last_updated_at=now, last_alert_at=now, created_at=now)
        db.add(inc)

    alert = Alert(incident=inc, service=ev.service, environment=env, metric=ev.metric,
                  current_value=ev.current_value, baseline=ev.baseline, unit=ev.unit,
                  trigger=ev.trigger.value, rule=ev.rule, mad_score=ev.mad_score,
                  ewma_confirmed=None if ev.ewma_confirmed is None else int(ev.ewma_confirmed),
                  consecutive_checks=ev.consecutive_checks, severity=ev.severity.value,
                  description=ev.description, window_seconds=ev.window_seconds,
                  detected_at=ev.detected_at, fingerprint=fp, prom_alert=ev.prometheus_alert, prom_active_at=ev.prometheus_active_at, last_seen_at=now)
    db.add(alert)
    db.flush()

    # Recompute origin / membership / severity / title from all alerts.
    alerts = list(inc.alerts)
    origin = determine_origin(topo, alerts)
    inc.service = origin
    inc.related_services = sorted({a.service for a in alerts} - {origin})
    inc.severity = max((Severity(a.severity) for a in alerts), key=_SEV_ORDER.index).value
    inc.first_detected_at = min(a.detected_at for a in alerts)
    inc.last_updated_at = now
    inc.last_alert_at = now
    # Worded as what was observed, not as a verdict: the origin is a structural guess, and "failure" is not established by an alert.
    inc.title = (f"Alerts around {topo.services[origin].label}" if len({a.service for a in alerts}) > 1 else f"Alert on {topo.services[origin].label}")
    reopen_if_monitored_automatically(db, inc)
    db.commit()
    log.info("event ingested", extra={"ctx": {"incident": inc.id, "action": action, "service": ev.service}})
    return EventResult(incident_id=inc.id, action=action, reason=reason)
