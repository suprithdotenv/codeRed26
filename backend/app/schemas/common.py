"""Shared enums and value objects. These ARE the API contract; the frontend types mirror them."""
from datetime import datetime
from enum import StrEnum

from pydantic import BaseModel


class SourceName(StrEnum):
    PROMETHEUS = "prometheus"
    LOKI = "loki"
    JAEGER = "jaeger"
    KUBERNETES = "kubernetes"


class SourceState(StrEnum):
    """PDF §9.2. None of these states is proof about the service itself."""

    OK = "OK"  # data retrieved
    EMPTY = "EMPTY"  # query ran, no records — NOT "service healthy"
    ERROR = "ERROR"  # source unavailable — NOT "service failed"
    SAMPLED = "SAMPLED"  # partial telemetry — NOT "it never happened"


class ServiceHealth(StrEnum):
    HEALTHY = "healthy"
    DEGRADED = "degraded"
    FAILING = "failing"
    UNKNOWN = "unknown"  # no telemetry: never rendered as healthy


class Severity(StrEnum):
    CRITICAL = "critical"
    HIGH = "high"
    MEDIUM = "medium"
    LOW = "low"


class IncidentStatus(StrEnum):
    OPEN = "open"
    INVESTIGATING = "investigating"
    AWAITING_REVIEW = "awaiting_review"
    RESOLVED = "resolved"
    REJECTED = "rejected"


class AlertTrigger(StrEnum):
    STATISTICAL = "statistical"  # MAD + EWMA + 3 consecutive checks
    CRITICAL_RULE = "critical_rule"  # fires immediately
    MANUAL = "manual"


class SourceStatus(BaseModel):
    source: SourceName
    state: SourceState
    detail: str
    endpoint: str | None = None
    latency_ms: float | None = None
    checked_at: datetime


class Unavailable(BaseModel):
    """Attached wherever a value cannot be produced. The UI must show this, never a placeholder."""

    reason: str
    source: SourceName | None = None
