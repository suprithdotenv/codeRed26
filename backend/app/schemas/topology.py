from pydantic import BaseModel

from app.schemas.common import ServiceHealth


class ServiceNode(BaseModel):
    id: str
    label: str
    kind: str
    language: str | None = None
    health: ServiceHealth
    health_reason: str
    is_suspected_origin: bool = False
    is_downstream_affected: bool = False  # PDF term: a caller showing the origin's failure as a symptom
    callers: list[str]  # services that call this one (they see its failures)
    callees: list[str]  # services this one calls (its dependencies)
    active_incident_ids: list[str] = []
    # OBSERVED: this service has its own alert(s), re-seen within the freshness window. `alert_signals` are those alerts (metric, value, trigger).
    is_alerting: bool = False
    alert_signals: list[dict] = []
    # STRUCTURAL: why it is the incident's suspected origin (deepest alerting service in the declared graph), and how strong its own signal is.
    origin_basis: str | None = None


class ServiceEdge(BaseModel):
    source: str  # caller
    target: str  # callee
    on_failure_path: bool = False


class TopologyResponse(BaseModel):
    application: str
    verified: bool  # edges confirmed from live traces?
    nodes: list[ServiceNode]
    edges: list[ServiceEdge]


class ServiceMetric(BaseModel):
    name: str
    unit: str
    value: float | None = None
    baseline: float | None = None
    unavailable_reason: str | None = None


class ServiceDetail(BaseModel):
    node: ServiceNode
    metrics: list[ServiceMetric]
    incidents: list[str]
