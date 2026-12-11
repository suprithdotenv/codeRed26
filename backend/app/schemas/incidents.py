from datetime import datetime

from pydantic import BaseModel, Field

from app.schemas.common import AlertTrigger, IncidentStatus, Severity


class AnomalyEvent(BaseModel):
    """PDF §5.8 / §6.1 — POST /api/v1/incidents/events body. Compact; never a log dump."""

    service: str = Field(min_length=1, max_length=80)
    environment: str | None = None
    metric: str = Field(min_length=1, max_length=80)
    current_value: float | None = None
    baseline: float | None = None
    unit: str | None = None
    trigger: AlertTrigger
    rule: str | None = None
    mad_score: float | None = None
    ewma_confirmed: bool | None = None
    consecutive_checks: int | None = None
    severity: Severity
    detected_at: datetime
    window_seconds: int = Field(default=300, ge=30, le=3600)
    description: str | None = Field(default=None, max_length=1000)
    # Present only for an alert raised by a Prometheus alerting rule: the rule's name and when Prometheus started firing it.
    prometheus_alert: str | None = Field(default=None, max_length=80)
    prometheus_active_at: datetime | None = None


class AlertOut(BaseModel):
    id: int
    service: str
    metric: str
    current_value: float | None
    baseline: float | None
    unit: str | None
    trigger: AlertTrigger
    rule: str | None
    mad_score: float | None
    ewma_confirmed: bool | None
    consecutive_checks: int | None
    severity: Severity
    description: str | None
    detected_at: datetime
    duplicate_count: int
    role: str  # "origin" | "downstream_symptom" | "independent"
    prometheus_alert: str | None = None       # name of the Prometheus alerting rule that raised it, if one did
    prometheus_active_at: datetime | None = None


class IncidentSummary(BaseModel):
    id: str
    title: str
    service: str
    environment: str
    severity: Severity
    status: IncidentStatus
    source: str
    related_services: list[str]
    alert_count: int
    first_detected_at: datetime
    last_updated_at: datetime
    engineer_decision: str | None
    recovery_status: str
    # live | quiet | closed. See services/overview.incident_activity: derived from the same freshness rule as service health.
    activity: str = "quiet"
    acknowledged_at: datetime | None = None
    acknowledged_by: str | None = None
    assignee: str | None = None
    resolution_note: str | None = None
    investigation_hold: str | None = None
    # Services with an alert in this incident (observed). `service` above is the STRUCTURAL suspected origin among them, explained by origin_basis.
    alerting_services: list[str] = []
    origin_basis: str | None = None
    # The one definition of "this incident still needs a first investigation": active, no investigation round exists, not on hold, and it is
    # alerting now or was detected recently. The frontend only displays it.
    needs_investigation: bool = False
    dismissed_at: datetime | None = None


class IncidentDetail(IncidentSummary):
    alerts: list[AlertOut]
    downstream_affected: list[str]
    ai_investigation: str  # not_started | unavailable ... (Phase 4 fills this honestly)
    basic_summary: str  # deterministic summary; shown even when AI is unavailable


class EventResult(BaseModel):
    incident_id: str
    action: str  # created | joined | deduplicated | suppressed (cooldown after a resolved incident)
    reason: str


class IncidentList(BaseModel):
    items: list[IncidentSummary]
    total: int
    raw_alerts: int  # alerts an engineer would have reviewed without grouping
