"""Alert cooldown (Member 3, work division: "thresholds, traffic gates, consecutive abnormal checks and cooldown").

Problem: once an incident is resolved, a service that is still settling can produce the same small statistical anomaly a
minute later, and every such re-fire would open a brand-new incident (INC-011, INC-012, ...) for one underlying problem.

Rule: after an incident is RESOLVED, a new STATISTICAL alert with the same fingerprint (service + metric) as one of that
incident's alerts is suppressed for `alert_cooldown_s` seconds. It is a snooze for that exact alert only.

Never suppressed:
  * critical-rule alerts (crash loop, service down, error rate >= 20 %, ...): the PPT says rules "alert at once";
  * manual alerts: an engineer raised them on purpose;
  * any other service, or another metric of the same service.

The resolution moment is the resolved incident's `last_updated_at`, which recovery.check_recovery() stamps when it resolves
an incident, so no database column is added. Pure read-only lookup: this module never writes to the database."""
from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timedelta

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.db.models import Alert, Incident
from app.schemas.common import AlertTrigger, IncidentStatus

# Only statistical alerts can be snoozed; see the module docstring for why rules and manual alerts always pass.
COOLDOWN_TRIGGERS = (AlertTrigger.STATISTICAL.value,)


@dataclass(frozen=True)
class CooldownHit:
    """The resolved incident that is holding the alert back, and until when."""
    incident_id: str
    resolved_at: datetime
    until: datetime

    def reason(self, fingerprint: str) -> str:
        return (f"cooldown: '{fingerprint}' belongs to {self.incident_id}, resolved at "
                f"{self.resolved_at.strftime('%H:%M:%SZ')}; the same statistical alert is held back until "
                f"{self.until.strftime('%H:%M:%SZ')} (critical rules and manual alerts are never held back)")


def check(db: Session, fingerprint: str, trigger: str, detected_at: datetime, cooldown_s: int) -> CooldownHit | None:
    """Return the CooldownHit if this alert must be suppressed, else None.

    fingerprint  "service|metric" (incident_manager.fingerprint)
    trigger      "statistical" | "critical_rule" | "manual"
    detected_at  when the worker saw the anomaly (timezone-aware UTC)
    cooldown_s   length of the snooze; 0 or less switches the feature off"""
    if cooldown_s <= 0 or trigger not in COOLDOWN_TRIGGERS:
        return None
    window = timedelta(seconds=cooldown_s)
    # The most recently resolved incident that contained this exact alert, resolved recently enough to still matter.
    inc = db.scalars(
        select(Incident)
        .join(Alert, Alert.incident_id == Incident.id)
        .where(Incident.status == IncidentStatus.RESOLVED.value,
               Alert.fingerprint == fingerprint,
               Incident.last_updated_at > detected_at - window)
        .order_by(Incident.last_updated_at.desc())
        .limit(1)
    ).first()
    if inc is None:
        return None
    return CooldownHit(inc.id, inc.last_updated_at, inc.last_updated_at + window)
