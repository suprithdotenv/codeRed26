from datetime import datetime
"""Centralised configuration. Every value is overridable via TRACE_* environment variables
or the repository-root .env file. Nothing secret has a default."""
from functools import lru_cache
from pathlib import Path

from pydantic import AliasChoices, Field, field_validator, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

REPO_ROOT = Path(__file__).resolve().parents[3]


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_prefix="TRACE_", env_file=REPO_ROOT / ".env", extra="ignore"
    )

    environment: str = "local-kind"
    log_level: str = "INFO"
    # SQLite for local use. For hosting set TRACE_DATABASE_URL (or the conventional DATABASE_URL) to a PostgreSQL URL; a plain
    # postgres:// or postgresql:// URL is rewritten to the psycopg 3 driver (see _normalise_database_url).
    database_url: str = Field(f"sqlite:///{REPO_ROOT / 'backend' / 'trace.db'}",
                              validation_alias=AliasChoices("TRACE_DATABASE_URL", "DATABASE_URL", "database_url"))
    # Seconds a computed read-only page (Overview, incident views) may be reused. 0 = off (default; the local demo always reads live).
    # For a hosted database set about 20: see app/core/readcache.py for why it cannot serve stale data after a change.
    read_cache_s: float = 0.0
    read_cache_keep_hot_s: float = 600.0
    # Browser origins allowed to call the API directly. EMPTY (default) = no CORS: the web UI proxies /api/v1 server-side, so none is needed.
    # Comma-separated, exact origins only (e.g. https://orbit.example.com). Never "*".
    cors_origins: str = ""
    topology_file: Path = REPO_ROOT / "config" / "topology.yaml"

    # Observability backends (read-only access).
    prometheus_url: str = "http://localhost:9090"
    loki_url: str = "http://localhost:3100"
    jaeger_url: str = "http://localhost:16686"
    # Kubernetes is reached through the API server with a read-only service account (Phase 2).
    kubernetes_enabled: bool = False
    kubernetes_url: str = "http://127.0.0.1:8001"  # read-only `kubectl proxy` (infra/run-proxy.sh)
    kubernetes_namespace: str = "default"
    # Fault injection (Admin Control Center). Mutations are refused unless explicitly enabled.
    chaos_enabled: bool = False
    # Remediation execution is OFF unless explicitly enabled: it lets an engineer-approved, allowlisted change be applied by TRACE through the chaos write proxy.
    execution_enabled: bool = False
    chaos_k8s_url: str = "http://127.0.0.1:8002"  # write path: kubectl proxy impersonating the least-privilege SA (infra/run-chaos-proxy.sh)
    chaos_recovery_timeout_s: int = 180
    # API hardening (see app/core/security.py). Token empty = no authentication (local use); rate limit 0 = off.
    api_token: str | None = Field(default=None, repr=False)
    rate_limit_per_min: int = 120
    # where the worker posts anomaly events. Env: TRACE_API_URL (the old, doubled TRACE_TRACE_API_URL still works)
    trace_api_url: str = Field("http://127.0.0.1:8000", validation_alias=AliasChoices("TRACE_API_URL", "TRACE_TRACE_API_URL", "trace_api_url"))
    source_probe_timeout_s: float = 2.0

    # Monitoring worker contract (PDF §5).
    poll_interval_s: int = 30
    # How often the worker asks Prometheus which of TRACE's alert rules are firing (seconds). Independent of poll_interval_s,
    # so an alert Prometheus has already fired is not held back until the next 30 s statistical poll.
    alert_poll_interval_s: int = 5
    worker_stale_after_s: int = 90

    # Incident grouping. A new, different alert joins an active incident only if (a) the incident saw activity within the
    # last grouping_window_s, (b) the incident is younger than grouping_max_age_s and (c) the alerting service is a direct
    # caller/callee of (or the same as) one of the incident's services. The same alert re-firing always refreshes its own incident.
    # An open incident colours its services on the map only while it is still receiving alerts (seconds since its last alert).
    health_fresh_window_s: int = 150
    grouping_window_s: int = 180
    grouping_max_age_s: int = 1800
    # Cooldown (services/cooldown.py): after an incident is resolved, the same STATISTICAL alert (service + metric) does not open
    # a new incident for this many seconds. Critical rules and manual alerts are never held back. 0 switches it off.
    alert_cooldown_s: int = 300

    # Evidence is collected automatically when an incident opens and again when it grows (read-only queries, throttled).
    auto_collect_evidence: bool = True
    evidence_min_interval_s: int = 45

    # Recovery lifecycle. An incident that has been quiet for auto_recovery_quiet_s starts recovery monitoring by itself and is
    # resolved only after recovery_required_checks consecutive healthy checks. investigating / awaiting_review are never auto-resolved.
    # OFF by default: turning it on lets TRACE close existing incidents, so it is an explicit decision (TRACE_AUTO_RECOVERY_ENABLED=true).
    # GET /api/v1/incidents/lifecycle/preview shows what it would do without changing anything.
    auto_recovery_enabled: bool = False
    # Only incidents first detected at or after this moment (ISO-8601, e.g. 2026-12-08T04:00:00Z) are ever handled
    # automatically, so enabling the lifecycle cannot silently close incidents that already existed. Empty = no cutoff.
    auto_recovery_since: datetime | None = None
    auto_recovery_quiet_s: int = 300
    recovery_required_checks: int = 5

    # Gemini. The key is read from the environment only and is never returned by any endpoint.
    gemini_api_key: str | None = Field(default=None, repr=False)
    gemini_price_in_per_m: float | None = None  # list price USD per 1M input tokens (cost reporting only)
    gemini_price_out_per_m: float | None = None
    gemini_timeout_s: float = 60.0
    gemini_max_retries: int = 3
    gemini_structured_output: bool = True  # send ModelReply's JSON Schema (responseJsonSchema); turn off if a model returns HTTP 400
    max_evidence_per_round: int = 60
    max_evidence_chars: int = 600
    max_prompt_chars: int = 40000
    token_budget: int = 60000  # total input+output tokens per investigation
    gemini_model: str | None = None  # [TEAM TO CONFIRM] exact model name (PDF §10.4)
    max_investigation_rounds: int = 3
    # SIMULATED-SCENARIO MODE (off by default). Path to a JSON fixture: evidence collection then returns the fixture's records instead of querying
    # Prometheus/Loki/Jaeger/Kubernetes. Gemini is still the real model and sees only what the fixture holds. Records and incidents are labelled
    # synthetic. For an isolated instance with its own database; never set it on the instance that watches the live cluster.
    evidence_fixture_file: Path | None = None

    # PromQL used for the overview charts. These are configuration, not facts: they must be
    # verified against the real metric names emitted by the chosen target app (Phase 2).
    promql_error_rate: str = (
        '(sum(rate(traces_span_metrics_calls_total{span_kind="SPAN_KIND_SERVER",span_name!~".*[Hh]ealth.*",status_code="STATUS_CODE_ERROR"}[1m])) or vector(0))'
        ' / sum(rate(traces_span_metrics_calls_total{span_kind="SPAN_KIND_SERVER",span_name!~".*[Hh]ealth.*"}[1m]))'
    )
    promql_latency_p95_ms: str = (
        "histogram_quantile(0.95, sum by (le) "
        '(rate(traces_span_metrics_duration_milliseconds_bucket{span_kind="SPAN_KIND_SERVER",span_name!~".*[Hh]ealth.*"}[1m])))'
    )
    promql_throughput_rps: str = (
        'sum(rate(traces_span_metrics_calls_total{span_kind="SPAN_KIND_SERVER",span_name!~".*[Hh]ealth.*"}[1m]))'
    )
    promql_cpu_cores: str = 'sum(rate(container_cpu_usage_seconds_total{namespace="default",container!=""}[1m]))'
    promql_memory_bytes: str = 'sum(container_memory_working_set_bytes{namespace="default",container!=""})'

    @model_validator(mode="after")
    def _promql_namespace(self):
        # The built-in container queries target namespace "default"; follow TRACE_KUBERNETES_NAMESPACE instead.
        ns = self.kubernetes_namespace
        if ns != "default":
            self.promql_cpu_cores = self.promql_cpu_cores.replace('namespace="default"', f'namespace="{ns}"')
            self.promql_memory_bytes = self.promql_memory_bytes.replace('namespace="default"', f'namespace="{ns}"')
        return self

    @field_validator("database_url", mode="after")
    @classmethod
    def _normalise_database_url(cls, v: str) -> str:
        """Hosts hand out postgres:// or postgresql:// URLs; SQLAlchemy would then look for the psycopg2 driver, which is not installed."""
        for old in ("postgres://", "postgresql://"):
            if v.startswith(old):
                return "postgresql+psycopg://" + v[len(old):]
        return v

    @field_validator("cors_origins", mode="after")
    @classmethod
    def _no_wildcard_cors(cls, v: str) -> str:
        if any(o.strip() == "*" for o in v.split(",")):
            raise ValueError("TRACE_CORS_ORIGINS must list exact origins; a wildcard is not allowed")
        return v

    @property
    def cors_origin_list(self) -> list[str]:
        return [o.strip().rstrip("/") for o in self.cors_origins.split(",") if o.strip()]

    @field_validator("api_token", "gemini_api_key", "gemini_model", "gemini_price_in_per_m", "gemini_price_out_per_m", mode="before")
    @classmethod
    def _blank_is_none(cls, v):
        return None if isinstance(v, str) and not v.strip() else v


@lru_cache
def get_settings() -> Settings:
    return Settings()
