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

REQUIRED_HEALTHY_CHECKS = 3
MIN_SPACING_S = 25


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
        ok_lo = all(v >= lo for v in latest) if m.direction in ("down", "both") else True
        rules = det.evaluate_rules(svc, {metric: cur, "throughput": cur if metric == "throughput" else 1.0}, base.median) \
            if metric in ("error_rate", "memory_pct", "restarts_5m", "replicas_available") else []
        healthy = ok_hi and ok_lo and not rules
        out.append({"service": svc, "metric": metric, "label": m.label, "unit": m.unit, "current": cur, "normal_low": lo, "normal_high": hi,
                    "baseline_median": base.median, "state": "healthy" if healthy else "unhealthy",
                    "detail": "inside learned normal range" if healthy else
                    (f"outside learned range [{lo:.3g}, {hi:.3g}]" if not (ok_hi and ok_lo) else f"rule firing: {rules[0].rule}")})
    return out


def check_recovery(db: Session, s: Settings, inc: Incident) -> dict:
    prev = db.scalar(select(RecoveryCheck).where(RecoveryCheck.incident_id == inc.id).order_by(RecoveryCheck.id.desc()).limit(1))
    now = utcnow()
    if prev is not None and (now - prev.checked_at).total_seconds() < MIN_SPACING_S:
        return _view(inc, prev, throttled=True)
    sigs = _signals(s, inc)
    healthy = bool(sigs) and all(x["state"] == "healthy" for x in sigs)
    consecutive = (prev.consecutive_healthy if prev else 0) + 1 if healthy else 0
    row = RecoveryCheck(incident_id=inc.id, checked_at=now, healthy=int(healthy), signals=sigs, consecutive_healthy=consecutive)
    db.add(row)
    if inc.recovery_status == "monitoring" and consecutive >= REQUIRED_HEALTHY_CHECKS:
        inc.recovery_status, inc.status = "recovered", IncidentStatus.RESOLVED.value
        inc.last_updated_at = now
    db.commit()
    return _view(inc, row)


def _view(inc: Incident, row: RecoveryCheck, throttled: bool = False) -> dict:
    return {"incident_id": inc.id, "recovery_status": inc.recovery_status, "checked_at": row.checked_at, "healthy": bool(row.healthy),
            "consecutive_healthy": row.consecutive_healthy, "required": REQUIRED_HEALTHY_CHECKS, "signals": row.signals,
            "throttled": throttled}
