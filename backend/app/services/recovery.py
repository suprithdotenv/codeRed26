"""Recovery verification (PDF §14.3) from ACTUAL telemetry. A signal is healthy only when its latest samples are back inside
the normal range learned from the window BEFORE the incident, and no critical rule fires. If no pre-incident baseline can be
learned the signal is "unverifiable" and recovery is NOT declared. Recovery needs 3 consecutive healthy checks."""
from __future__ import annotations

from datetime import datetime, timedelta, timezone

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.db.models import Incident, RecoveryCheck, utcnow
from app.schemas.common import IncidentStatus, SourceState
from app.services import detection as det
from app.services.prom import CATALOG, service_series

REQUIRED_HEALTHY_CHECKS = 3     # engineer-started verification
MIN_SPACING_S = 25
UNHEALTHY_SPACING_S = 120       # automatic checks back off while an incident is not (yet) healthy or cannot be verified
AUTO_STARTED, AUTO_REOPENED = "auto_started", "auto_reopened"   # marker rows in the check history (no schema change)


def _signals(s: Settings, inc: Incident) -> list[dict]:
    t0 = inc.first_detected_at
    want: dict[tuple[str, str], None] = {}
    for a in inc.alerts:
        if a.metric in CATALOG:
            want[(a.service, a.metric)] = None
    want[(inc.service, "replicas_available")] = None
    out = []
    end = datetime.now(timezone.utc)
    for svc, metric in want:
        m = CATALOG[metric]
        res = service_series(s, metric, svc, t0 - timedelta(minutes=50), end, s.poll_interval_s)
        if res.state != SourceState.OK or svc not in res.series:
            out.append({"service": svc, "metric": metric, "label": m.label, "unit": m.unit, "state": "unverifiable",
                        "detail": f"{res.state.value}: {res.detail}", "current": None})
            continue
        pts = res.series[svc]
        pre = [v for t, v in pts if t < t0 - timedelta(minutes=2)]
        base = det.compute_baseline(pre, m.scale_floor)
        latest = [v for _, v in pts[-det.CONFIRM_CHECKS:]]
        cur = latest[-1]
        if base is None:
            out.append({"service": svc, "metric": metric, "label": m.label, "unit": m.unit, "state": "unverifiable", "current": cur,
                        "detail": f"only {len(pre)} pre-incident samples; no learned normal range"})
            continue
        lo, hi = base.band
        if metric == "replicas_available":
            lo = max(lo, 0.5)
        ok_hi = all(v <= hi for v in latest) if m.direction in ("up", "both") else True
        # The detector never raises a statistical alert below this absolute value, so a recovery check must not call it unhealthy either
        # (a replaced pod settles at a different memory level than its predecessor, which would otherwise never match the old band).
        if not ok_hi and max(latest) < det.STATISTICAL_MIN_VALUE.get(metric, float("-inf")):
            ok_hi = True
        ok_lo = all(v >= lo for v in latest) if m.direction in ("down", "both") else True
        rules = det.evaluate_rules(svc, {metric: cur, "throughput": cur if metric == "throughput" else 1.0}, base.median) \
            if metric in ("error_rate", "memory_pct", "restarts_5m", "replicas_available", "pods_unready") else []
        healthy = ok_hi and ok_lo and not rules
        out.append({"service": svc, "metric": metric, "label": m.label, "unit": m.unit, "current": cur, "normal_low": lo, "normal_high": hi,
                    "baseline_median": base.median, "state": "healthy" if healthy else "unhealthy",
                    "detail": "inside learned normal range" if healthy else
                    (f"outside learned range [{lo:.3g}, {hi:.3g}]" if not (ok_hi and ok_lo) else f"rule firing: {rules[0].rule}")})
    return out


def check_recovery(db: Session, s: Settings, inc: Incident, *, required: int | None = None, may_resolve: bool = True) -> dict:
    required = required or REQUIRED_HEALTHY_CHECKS
    prev = db.scalar(select(RecoveryCheck).where(RecoveryCheck.incident_id == inc.id).order_by(RecoveryCheck.id.desc()).limit(1))
    now = utcnow()
    if prev is not None and (now - prev.checked_at).total_seconds() < MIN_SPACING_S:
        return _view(inc, prev, throttled=True, required=required)
    sigs = _signals(s, inc)
    healthy = bool(sigs) and all(x["state"] == "healthy" for x in sigs)
    consecutive = (prev.consecutive_healthy if prev else 0) + 1 if healthy else 0
    row = RecoveryCheck(incident_id=inc.id, checked_at=now, healthy=int(healthy), signals=sigs, consecutive_healthy=consecutive)
    db.add(row)
    if inc.recovery_status == "monitoring" and consecutive >= required and may_resolve:
        # Verified recovery is recorded, but the incident is NOT closed: resolving is the engineer's explicit decision (POST /incidents/{id}/resolve).
        inc.recovery_status = "recovered"
        inc.last_updated_at = now
    db.commit()
    return _view(inc, row, required=required)


def _view(inc: Incident, row: RecoveryCheck, throttled: bool = False, required: int | None = None) -> dict:
    return {"incident_id": inc.id, "recovery_status": inc.recovery_status, "checked_at": row.checked_at, "healthy": bool(row.healthy),
            "consecutive_healthy": row.consecutive_healthy, "required": required or REQUIRED_HEALTHY_CHECKS, "signals": row.signals,
            "throttled": throttled}



# ----------------------------------------------------------------------------- automatic lifecycle (R10)
def _marker(row: RecoveryCheck) -> str | None:
    sig = row.signals[0] if row.signals else None
    return sig.get("event") if isinstance(sig, dict) else None


def history(db: Session, incident_id: str) -> tuple[list[RecoveryCheck], list[RecoveryCheck]]:
    """(real checks, marker rows) in order. Marker rows only record that monitoring was started or cancelled automatically."""
    rows = list(db.scalars(select(RecoveryCheck).where(RecoveryCheck.incident_id == incident_id).order_by(RecoveryCheck.id)))
    return [r for r in rows if _marker(r) is None], [r for r in rows if _marker(r) is not None]


def started_automatically(db: Session, incident_id: str) -> bool:
    _, marks = history(db, incident_id)
    return bool(marks) and _marker(marks[-1]) == AUTO_STARTED


def _mark(db: Session, inc: Incident, event: str, reason: str) -> None:
    db.add(RecoveryCheck(incident_id=inc.id, checked_at=utcnow(), healthy=0, consecutive_healthy=0, signals=[{"event": event, "reason": reason}]))


def reopen_if_monitored_automatically(db: Session, inc: Incident) -> bool:
    """An alert fired again while TRACE was verifying recovery by itself: the incident is not recovered. Verification stops, the
    healthy streak is discarded (a later start writes a new marker) and the incident goes back to plain `open`."""
    if inc.recovery_status == "monitoring" and started_automatically(db, inc.id):
        inc.recovery_status = "not_started"
        _mark(db, inc, AUTO_REOPENED, "an alert fired again during verification")
        return True
    return False


def _in_scope(inc: Incident, s: Settings) -> bool:
    """Incidents that existed before the configured cutoff are never handled automatically."""
    since = s.auto_recovery_since
    if since is None:
        return True
    if since.tzinfo is None:
        since = since.replace(tzinfo=timezone.utc)
    first = inc.first_detected_at if inc.first_detected_at.tzinfo else inc.first_detected_at.replace(tzinfo=timezone.utc)
    return first >= since


def _quiet_s(inc: Incident, now: datetime) -> float:
    return (now - inc.last_updated_at).total_seconds()


def _summary(sigs: list[dict]) -> dict:
    out = {"healthy": 0, "unhealthy": 0, "unverifiable": 0}
    for x in sigs:
        out[x["state"]] += 1
    return out


def lifecycle_preview(db: Session, s: Settings, now: datetime | None = None) -> list[dict]:
    """READ-ONLY dry run: what the automatic lifecycle would do with every unresolved incident right now. Writes nothing."""
    now = now or utcnow()
    out = []
    for inc in db.scalars(select(Incident).where(Incident.status.in_([IncidentStatus.OPEN.value, IncidentStatus.INVESTIGATING.value,
                                                                   IncidentStatus.AWAITING_REVIEW.value])).order_by(Incident.id)):
        quiet = _quiet_s(inc, now)
        row = {"incident_id": inc.id, "title": inc.title, "service": inc.service, "status": inc.status, "recovery_status": inc.recovery_status,
               "quiet_for_s": int(quiet), "severity": inc.severity}
        if not _in_scope(inc, s):
            row.update(action="out_of_scope", reason=f"first detected before TRACE_AUTO_RECOVERY_SINCE ({s.auto_recovery_since.isoformat()})")
        elif inc.status != IncidentStatus.OPEN.value:
            row.update(action="never_auto_resolved", reason=f"status is {inc.status}")
        elif inc.recovery_status == "monitoring":
            row.update(action="already_monitoring", reason="recovery verification is already running")
        elif inc.recovery_status == "recovered":
            row.update(action="none", reason="already recovered")
        elif quiet < s.auto_recovery_quiet_s:
            row.update(action="wait", reason=f"quiet for {int(quiet)} s of {s.auto_recovery_quiet_s} s required")
        else:
            sigs = _signals(s, inc)
            sm = _summary(sigs)
            if sigs and sm["healthy"] == len(sigs):
                row.update(action="would_start_and_could_resolve", reason=f"quiet {int(quiet)} s; every signal is healthy now; "
                           f"resolves after {s.recovery_required_checks} consecutive healthy checks")
            else:
                row.update(action="would_start_but_stay_open", reason="quiet long enough, but "
                           + ", ".join(f"{n} {k}" for k, n in sm.items() if n) + " signal(s); it cannot resolve until all are healthy")
            row["signals"] = sm
        out.append(row)
    return out


def auto_sweep(db: Session, s: Settings, max_checks: int = 4) -> dict:
    """Called by the worker every poll. (1) quiet `open` incidents start recovery verification by themselves; (2) incidents being
    verified are checked, a few per sweep; (3) resolution needs recovery_required_checks consecutive healthy checks, and incidents
    that are investigating or awaiting review are NEVER resolved automatically. Engineer-started verification is checked as before."""
    now = utcnow()
    res: dict[str, list] = {"started": [], "checked": [], "resolved": [], "paused": []}
    watched = list(db.scalars(select(Incident).where(Incident.status.in_([IncidentStatus.OPEN.value, IncidentStatus.INVESTIGATING.value,
                                                                       IncidentStatus.AWAITING_REVIEW.value]))))
    if s.auto_recovery_enabled:
        for inc in watched:
            if inc.status == IncidentStatus.OPEN.value and inc.recovery_status == "not_started" and inc.alerts \
                    and _in_scope(inc, s) and _quiet_s(inc, now) >= s.auto_recovery_quiet_s:
                inc.recovery_status = "monitoring"
                _mark(db, inc, AUTO_STARTED, f"no alert for {int(_quiet_s(inc, now))} s")
                res["started"].append(inc.id)
        db.commit()
    due = []
    for inc in watched:
        if inc.recovery_status != "monitoring":
            continue
        auto = started_automatically(db, inc.id)
        if auto and inc.status != IncidentStatus.OPEN.value:
            res["paused"].append(inc.id)        # investigating / awaiting review: verification waits, nothing is resolved
            continue
        checks, _ = history(db, inc.id)
        last = checks[-1] if checks else None
        gap = (now - last.checked_at).total_seconds() if last else 1e9
        if auto and last is not None and not last.healthy and gap < UNHEALTHY_SPACING_S:
            continue
        due.append((gap, inc, auto))
    for _, inc, auto in sorted(due, key=lambda x: -x[0])[:max_checks]:
        before = inc.recovery_status
        check_recovery(db, s, inc, required=s.recovery_required_checks if auto else None, may_resolve=True)
        res["checked"].append(inc.id)
        if before == "monitoring" and inc.recovery_status == "recovered":
            res["resolved"].append(inc.id)
    return res
