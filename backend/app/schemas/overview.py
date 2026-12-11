from datetime import datetime
from enum import StrEnum

from pydantic import BaseModel

from app.schemas.common import SourceState, SourceStatus


class WorkerState(StrEnum):
    RUNNING = "running"
    STALE = "stale"
    NEVER_STARTED = "never_started"


class WorkerStatus(BaseModel):
    state: WorkerState
    interval_seconds: int
    last_poll_at: datetime | None
    last_success_at: datetime | None
    last_error: str | None


class ServiceCounts(BaseModel):
    total: int
    healthy: int
    degraded: int
    failing: int
    unknown: int


class IncidentCounts(BaseModel):
    active: int  # open incidents (live + quiet)
    critical: int  # critical among the open ones
    alerts_today: int
    live: int = 0  # open and alerting now
    quiet: int = 0  # open, no recent alert: awaiting the engineer


class ActivityItem(BaseModel):
    at: datetime
    kind: str  # alert | incident_opened | incident_joined
    title: str
    detail: str
    incident_id: str
    severity: str


class SeriesPoint(BaseModel):
    t: datetime
    v: float


class TimeSeries(BaseModel):
    metric: str
    label: str
    unit: str
    state: SourceState
    reason: str | None  # why it is not OK
    current: float | None
    baseline: float | None  # median of the window; labelled as such in the UI
    points: list[SeriesPoint]
    query: str  # exact PromQL used — evidence provenance


class OverviewResponse(BaseModel):
    generated_at: datetime
    environment: str
    application: str
    services: ServiceCounts
    incidents: IncidentCounts
    worker: WorkerStatus
    sources: list[SourceStatus]
    recent_activity: list[ActivityItem]
