"""SQLite persistence: incident metadata, alerts, worker heartbeat.
Evidence references, investigation rounds and decisions are added in Phases 4-5.
Raw telemetry is never stored here — it stays in Prometheus / Loki / Jaeger."""
from datetime import datetime, timezone

from sqlalchemy import JSON, DateTime, Float, ForeignKey, Integer, String, Text
from sqlalchemy.orm import Mapped, mapped_column, relationship
from sqlalchemy.types import TypeDecorator

from app.db.session import Base


class UTCDateTime(TypeDecorator):
    """SQLite drops tzinfo; store UTC and always hand back aware datetimes."""

    impl = DateTime
    cache_ok = True

    def process_bind_param(self, value, dialect):
        if value is None:
            return None
        if value.tzinfo is None:
            raise ValueError("naive datetime rejected; all timestamps must be timezone-aware UTC")
        return value.astimezone(timezone.utc).replace(tzinfo=None)

    def process_result_value(self, value, dialect):
        return None if value is None else value.replace(tzinfo=timezone.utc)


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


class Incident(Base):
    __tablename__ = "incidents"

    id: Mapped[str] = mapped_column(String(16), primary_key=True)  # INC-001
    title: Mapped[str] = mapped_column(String(200))
    service: Mapped[str] = mapped_column(String(80), index=True)  # suspected origin / root affected
    environment: Mapped[str] = mapped_column(String(40))
    severity: Mapped[str] = mapped_column(String(16))
    status: Mapped[str] = mapped_column(String(32), default="open", index=True)
    source: Mapped[str] = mapped_column(String(16), default="detector")  # detector | manual
    related_services: Mapped[list] = mapped_column(JSON, default=list)
    first_detected_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)
    last_updated_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)
    # When an alert was last ingested for this incident (new, joined or re-fired). Unlike last_updated_at this is NOT moved by
    # engineer decisions, investigations or recovery checks, so it answers "is it alerting now?" (live vs quiet) honestly.
    last_alert_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    # Lifecycle timestamps (shown on the incident's lifecycle view). NULL on incidents that predate them: never back-filled with a guess.
    created_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)            # when TRACE stored the incident
    evidence_started_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)   # first evidence collection began
    evidence_completed_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True) # ... and finished
    engineer_decision: Mapped[str | None] = mapped_column(String(16), nullable=True)
    recovery_status: Mapped[str] = mapped_column(String(24), default="not_started")
    # Engineer workflow (set only by explicit engineer actions; never by TRACE on its own)
    acknowledged_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    acknowledged_by: Mapped[str | None] = mapped_column(String(80), nullable=True)
    # Dismissed from the Overview alert area only. Not acknowledged, not resolved, not recovered: those stay separate lifecycle facts.
    dismissed_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    dismissed_by: Mapped[str | None] = mapped_column(String(80), nullable=True)
    assignee: Mapped[str | None] = mapped_column(String(80), nullable=True)
    resolution_note: Mapped[str | None] = mapped_column(Text, nullable=True)
    investigation_hold: Mapped[str | None] = mapped_column(String(12), nullable=True)   # deferred | stopped | NULL

    # selectin: every list view (incidents, topology, overview, live state) reads each incident's alerts. Loading them lazily costs one query PER
    # incident (hundreds per page), which a remote database turns into tens of seconds; selectin loads them for all incidents in one extra query.
    alerts: Mapped[list["Alert"]] = relationship(
        back_populates="incident", order_by="Alert.detected_at", cascade="all, delete-orphan", lazy="selectin"
    )


class Alert(Base):
    """Compact anomaly event (PDF §5.8). Never contains a log dump."""

    __tablename__ = "alerts"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    incident_id: Mapped[str] = mapped_column(ForeignKey("incidents.id"), index=True)
    service: Mapped[str] = mapped_column(String(80), index=True)
    environment: Mapped[str] = mapped_column(String(40))
    metric: Mapped[str] = mapped_column(String(80))
    current_value: Mapped[float | None] = mapped_column(Float, nullable=True)
    baseline: Mapped[float | None] = mapped_column(Float, nullable=True)
    unit: Mapped[str | None] = mapped_column(String(16), nullable=True)
    trigger: Mapped[str] = mapped_column(String(24))  # statistical | critical_rule | manual
    rule: Mapped[str | None] = mapped_column(String(80), nullable=True)
    mad_score: Mapped[float | None] = mapped_column(Float, nullable=True)
    ewma_confirmed: Mapped[int | None] = mapped_column(Integer, nullable=True)
    consecutive_checks: Mapped[int | None] = mapped_column(Integer, nullable=True)
    severity: Mapped[str] = mapped_column(String(16))
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    window_seconds: Mapped[int] = mapped_column(Integer, default=300)
    detected_at: Mapped[datetime] = mapped_column(UTCDateTime, index=True)
    fingerprint: Mapped[str] = mapped_column(String(160), index=True)
    duplicate_count: Mapped[int] = mapped_column(Integer, default=1)
    last_seen_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)  # when this alert was last re-observed; per-service freshness uses it
    # Set only when Prometheus's own alerting rule raised this alert: the rule's name and when it started firing (alert activeAt).
    prom_alert: Mapped[str | None] = mapped_column(String(80), nullable=True)
    prom_active_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)

    incident: Mapped[Incident] = relationship(back_populates="alerts")


class WorkerHeartbeat(Base):
    __tablename__ = "worker_heartbeat"

    worker_id: Mapped[str] = mapped_column(String(40), primary_key=True)
    last_poll_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    last_success_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    last_error: Mapped[str | None] = mapped_column(Text, nullable=True)
    interval_seconds: Mapped[int] = mapped_column(Integer, default=30)


# ---------------------------------------------------------------------------------------------
# Phase 2 tables. They hold REFERENCES and redacted snippets only; raw telemetry stays in the
# observability backends (PDF §4.5). Every text field here has passed services/redaction.py.
# ---------------------------------------------------------------------------------------------
class EvidenceRecord(Base):
    """Normalised evidence record (PDF §8.1)."""

    __tablename__ = "evidence"

    pk: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    incident_id: Mapped[str] = mapped_column(ForeignKey("incidents.id"), index=True)
    evidence_id: Mapped[str] = mapped_column(String(16), index=True)  # EV-001 (unique per incident)
    round: Mapped[int] = mapped_column(Integer, default=0)
    source: Mapped[str] = mapped_column(String(16))  # prometheus | loki | jaeger | kubernetes
    kind: Mapped[str] = mapped_column(String(24))  # metric | log | trace | k8s_event | k8s_state | k8s_rollout
    source_record_id: Mapped[str] = mapped_column(String(200))
    service: Mapped[str | None] = mapped_column(String(80), nullable=True, index=True)
    environment: Mapped[str] = mapped_column(String(40))
    timestamp: Mapped[datetime] = mapped_column(UTCDateTime, index=True)
    content: Mapped[str] = mapped_column(Text)  # redacted, length-bounded
    value: Mapped[float | None] = mapped_column(Float, nullable=True)
    unit: Mapped[str | None] = mapped_column(String(16), nullable=True)
    metric: Mapped[str | None] = mapped_column(String(80), nullable=True)
    trace_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    source_ref: Mapped[str] = mapped_column(Text)  # URL / locator of the original record
    query: Mapped[str] = mapped_column(Text)  # exact query used to retrieve it
    relevance: Mapped[float] = mapped_column(Float, default=0.0)
    meta: Mapped[dict] = mapped_column(JSON, default=dict)


class SourceResultRow(Base):
    """Per-retrieval source state (PDF §9.2) - the basis of 'evidence gaps' (§9.3)."""

    __tablename__ = "source_results"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    incident_id: Mapped[str] = mapped_column(ForeignKey("incidents.id"), index=True)
    round: Mapped[int] = mapped_column(Integer, default=0)
    source: Mapped[str] = mapped_column(String(16))
    label: Mapped[str] = mapped_column(String(120), default="")  # what was queried (e.g. "logs: paymentservice")
    state: Mapped[str] = mapped_column(String(10))  # OK | EMPTY | ERROR | SAMPLED
    detail: Mapped[str] = mapped_column(Text)
    query: Mapped[str] = mapped_column(Text)
    window_start: Mapped[datetime] = mapped_column(UTCDateTime)
    window_end: Mapped[datetime] = mapped_column(UTCDateTime)
    record_count: Mapped[int] = mapped_column(Integer, default=0)
    retrieved_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)


class InvestigationRound(Base):
    __tablename__ = "investigation_rounds"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    incident_id: Mapped[str] = mapped_column(ForeignKey("incidents.id"), index=True)
    round: Mapped[int] = mapped_column(Integer)
    status: Mapped[str] = mapped_column(String(24))  # completed | ai_unavailable | invalid_response | budget_exhausted
    model: Mapped[str | None] = mapped_column(String(80), nullable=True)
    started_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)
    duration_ms: Mapped[int] = mapped_column(Integer, default=0)
    context_chars: Mapped[int] = mapped_column(Integer, default=0)
    input_tokens: Mapped[int | None] = mapped_column(Integer, nullable=True)
    output_tokens: Mapped[int | None] = mapped_column(Integer, nullable=True)
    retries: Mapped[int] = mapped_column(Integer, default=0)
    http_statuses: Mapped[list] = mapped_column(JSON, default=list)
    error: Mapped[str | None] = mapped_column(Text, nullable=True)
    hypotheses: Mapped[list] = mapped_column(JSON, default=list)
    evidence_requests: Mapped[list] = mapped_column(JSON, default=list)  # incl. validation verdict per request
    uncertainties: Mapped[list] = mapped_column(JSON, default=list)
    reasoning_status: Mapped[str | None] = mapped_column(String(24), nullable=True)  # investigating | concluded
    sources: Mapped[list | None] = mapped_column(JSON, nullable=True)  # telemetry sources the engineer chose to send (NULL = all, the old behaviour)
    evidence_sent: Mapped[int | None] = mapped_column(Integer, nullable=True)  # evidence records actually inside the prompt
    engineer_answer: Mapped[str | None] = mapped_column(Text, nullable=True)  # the model's reply to the engineer's question (question rounds only)
    trigger_message_id: Mapped[int | None] = mapped_column(Integer, nullable=True)  # engineer_messages.id that started this round, if any


class EngineerMessage(Base):
    """What the engineer told Gemini during an investigation. Sent to the model as context from the engineer, never as evidence."""

    __tablename__ = "engineer_messages"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    incident_id: Mapped[str] = mapped_column(ForeignKey("incidents.id"), index=True)
    kind: Mapped[str] = mapped_column(String(12))  # context | question
    text: Mapped[str] = mapped_column(Text)
    after_round: Mapped[int] = mapped_column(Integer, default=0)  # the latest completed round when it was written
    actor: Mapped[str] = mapped_column(String(80), default="engineer")
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)


class ClaimVerification(Base):
    __tablename__ = "claim_verifications"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    incident_id: Mapped[str] = mapped_column(ForeignKey("incidents.id"), index=True)
    hypothesis_rank: Mapped[int] = mapped_column(Integer)
    claim_type: Mapped[str] = mapped_column(String(12))  # fact | causal
    text: Mapped[str] = mapped_column(Text)
    evidence_ids: Mapped[list] = mapped_column(JSON, default=list)
    outcome: Mapped[str] = mapped_column(String(24))  # VERIFIED | CONTRADICTED | NEEDS_MORE_EVIDENCE | UNVERIFIABLE
    checks: Mapped[dict] = mapped_column(JSON, default=dict)  # the five checks, each pass/fail + reason
    round: Mapped[int | None] = mapped_column(Integer, nullable=True)  # the investigation round whose reply made this claim (NULL = before rounds were tracked)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)


class EngineerDecision(Base):
    __tablename__ = "engineer_decisions"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    incident_id: Mapped[str] = mapped_column(ForeignKey("incidents.id"), index=True)
    kind: Mapped[str] = mapped_column(String(24))  # diagnosis | remediation
    decision: Mapped[str] = mapped_column(String(16))  # confirm | correct | reject | approve | block
    note: Mapped[str | None] = mapped_column(Text, nullable=True)
    corrected_cause: Mapped[str | None] = mapped_column(Text, nullable=True)
    actor: Mapped[str] = mapped_column(String(80), default="engineer")
    remediation_id: Mapped[int | None] = mapped_column(Integer, nullable=True)  # which recommendation a remediation decision was about
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)


class Remediation(Base):
    """A PROPOSED action. Nothing here is executed by TRACE: `approved` records an engineer's decision and
    execution (if any) is a manual step outside the platform in this phase."""

    __tablename__ = "remediations"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    incident_id: Mapped[str] = mapped_column(ForeignKey("incidents.id"), index=True)
    action: Mapped[str] = mapped_column(Text)
    rationale: Mapped[str] = mapped_column(Text)
    supporting_evidence: Mapped[list] = mapped_column(JSON, default=list)
    risks: Mapped[list] = mapped_column(JSON, default=list)
    expected_outcome: Mapped[str] = mapped_column(Text, default="")
    command: Mapped[str | None] = mapped_column(Text, nullable=True)  # display-only; never executed by TRACE
    dry_run: Mapped[dict] = mapped_column(JSON, default=dict)
    safety_verdict: Mapped[str] = mapped_column(String(12), default="pending")  # pending | allowed | blocked
    safety_reasons: Mapped[list] = mapped_column(JSON, default=list)
    status: Mapped[str] = mapped_column(String(16), default="proposed")  # proposed | approved | blocked
    source: Mapped[str] = mapped_column(String(12), default="gemini")  # gemini | engineer
    approved_binding: Mapped[str | None] = mapped_column(String(64), nullable=True)  # hash of exactly what the engineer approved; execution refuses if it differs
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)


class RemediationExecution(Base):
    """One attempt by TRACE to apply an engineer-approved remediation through the allowlisted Kubernetes adapter. Never created by Gemini."""

    __tablename__ = "remediation_executions"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    incident_id: Mapped[str] = mapped_column(ForeignKey("incidents.id"), index=True)
    remediation_id: Mapped[int] = mapped_column(Integer, index=True)
    binding: Mapped[str] = mapped_column(String(64))
    operation: Mapped[dict] = mapped_column(JSON, default=dict)      # the structured, allowlisted operation (never a shell string)
    status: Mapped[str] = mapped_column(String(20))                  # preflight_failed | executed | failed | rolled_back
    preflight: Mapped[list] = mapped_column(JSON, default=list)
    log: Mapped[list] = mapped_column(JSON, default=list)            # every request made and what came back
    snapshot: Mapped[dict] = mapped_column(JSON, default=dict)       # the values before the change; what a rollback restores
    actor: Mapped[str] = mapped_column(String(80), default="engineer")
    started_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)
    finished_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)


class RecoveryCheck(Base):
    __tablename__ = "recovery_checks"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    incident_id: Mapped[str] = mapped_column(ForeignKey("incidents.id"), index=True)
    checked_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)
    healthy: Mapped[int] = mapped_column(Integer)  # 1 if every signal in range this check
    signals: Mapped[list] = mapped_column(JSON, default=list)
    consecutive_healthy: Mapped[int] = mapped_column(Integer, default=0)


class Experiment(Base):
    """One fault-injection experiment (Admin Control Center). Kept forever: it is the experiment history."""

    __tablename__ = "experiments"

    id: Mapped[str] = mapped_column(String(16), primary_key=True)  # EXP-001
    scenario: Mapped[str] = mapped_column(String(32), index=True)
    target: Mapped[str] = mapped_column(String(80), index=True)
    params: Mapped[dict] = mapped_column(JSON, default=dict)
    duration_s: Mapped[int] = mapped_column(Integer)
    # injecting | running | rolling_back | completed | stopped | failed | rollback_failed
    status: Mapped[str] = mapped_column(String(20), default="injecting", index=True)
    rollback_status: Mapped[str] = mapped_column(String(16), default="not_started")  # not_started|in_progress|done|failed
    recovery_status: Mapped[str] = mapped_column(String(16), default="pending")  # pending|verified|unverified
    triggered_by: Mapped[str] = mapped_column(String(60))
    client: Mapped[str | None] = mapped_column(String(64), nullable=True)
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow)
    started_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)  # fault actually applied
    deadline_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    ended_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)  # fault removed
    recovered_at: Mapped[datetime | None] = mapped_column(UTCDateTime, nullable=True)
    original: Mapped[dict] = mapped_column(JSON, default=dict)  # snapshot taken BEFORE the fault: the rollback source
    applied: Mapped[dict] = mapped_column(JSON, default=dict)
    steps: Mapped[list] = mapped_column(JSON, default=list)
    k8s_events: Mapped[list] = mapped_column(JSON, default=list)
    detection: Mapped[dict] = mapped_column(JSON, default=dict)
    incident_ids: Mapped[list] = mapped_column(JSON, default=list)
    rollback_attempts: Mapped[int] = mapped_column(Integer, default=0)
    result: Mapped[str | None] = mapped_column(Text, nullable=True)
    error: Mapped[str | None] = mapped_column(Text, nullable=True)


class ChaosAudit(Base):
    """Append-only audit trail of every admin action, including rejected requests."""

    __tablename__ = "chaos_audit"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    at: Mapped[datetime] = mapped_column(UTCDateTime, default=utcnow, index=True)
    experiment_id: Mapped[str | None] = mapped_column(String(16), nullable=True, index=True)
    actor: Mapped[str] = mapped_column(String(60))
    action: Mapped[str] = mapped_column(String(32))
    outcome: Mapped[str] = mapped_column(String(16))  # accepted | rejected | error
    detail: Mapped[dict] = mapped_column(JSON, default=dict)
