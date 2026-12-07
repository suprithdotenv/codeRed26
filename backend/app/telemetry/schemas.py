"""API contract for the telemetry endpoints. States reuse SourceState (OK / EMPTY / ERROR / SAMPLED)."""
from datetime import datetime
from typing import Literal

from pydantic import BaseModel, Field

from app.schemas.common import SourceState

# Worse states sort higher. EMPTY ranks above SAMPLED here because, for pipeline health, "nothing arrives" is
# worse than "part of it arrives".
HEALTH_RANK = {SourceState.OK: 0, SourceState.SAMPLED: 1, SourceState.EMPTY: 2, SourceState.ERROR: 3}


def worst(states: list[SourceState]) -> SourceState:
    return max(states, key=HEALTH_RANK.__getitem__) if states else SourceState.ERROR


class Check(BaseModel):
    name: str
    state: SourceState
    detail: str
    value: float | None = None
    latency_ms: float | None = None
    informational: bool = False  # shown, but does not lower the source state (e.g. "no k8s events in 60 min")


class SourceHealth(BaseModel):
    source: Literal["pipeline", "prometheus", "otel-collector", "loki", "jaeger", "kubernetes", "k8s-events"]
    state: SourceState
    endpoint: str | None
    checks: list[Check]


Coverage = Literal["ok", "missing", "expected_missing", "unknown"]


class ServiceCoverage(BaseModel):
    """Which signals arrived for one service. `unknown` = the source itself failed, so nothing can be said."""
    service: str
    container_metrics: Coverage
    pod_state: Coverage
    span_metrics: Coverage
    traces: Coverage
    logs: Coverage
    notes: list[str] = Field(default_factory=list)


class TelemetryHealthReport(BaseModel):
    generated_at: datetime
    overall: SourceState
    problems: list[str]
    sources: list[SourceHealth]
    services: list[ServiceCoverage]


# ------------------------------------------------------------------ Kubernetes workloads
class NodeState(BaseModel):
    name: str
    ready: bool
    kubelet_version: str | None


class DeploymentState(BaseModel):
    name: str
    desired: int
    ready: int
    available: int
    updated: int
    images: list[str]
    healthy: bool
    revision: str | None
    conditions: list[str]


class PodState(BaseModel):
    name: str
    service: str
    phase: str
    ready: bool
    restarts: int
    waiting_reason: str | None
    last_termination_reason: str | None
    last_termination_at: datetime | None
    started_at: datetime | None
    node: str | None


class EventSummary(BaseModel):
    at: datetime
    type: str
    reason: str
    object: str
    service: str | None
    message: str
    count: int


class WorkloadsReport(BaseModel):
    generated_at: datetime
    namespace: str
    state: SourceState
    detail: str
    nodes: list[NodeState]
    deployments: list[DeploymentState]
    pods: list[PodState]
    warning_events: list[EventSummary]


# ------------------------------------------------------------------ fault verification
class SignalCheck(BaseModel):
    signal: str
    source: str
    service: str
    observed: bool | None  # None = could not be checked (source ERROR / no data)
    detail: str
    value: float | None = None
    baseline: float | None = None


class FaultVerification(BaseModel):
    scenario: str
    service: str
    window_start: datetime
    window_end: datetime
    verdict: Literal["observed", "not_observed", "inconclusive"]
    summary: str
    checks: list[SignalCheck]
