// Mirrors backend/app/schemas/*. Keep in sync; the backend Pydantic models are the source of truth.

export type SourceName = "prometheus" | "loki" | "jaeger" | "kubernetes";
export type SourceState = "OK" | "EMPTY" | "ERROR" | "SAMPLED";
export type ServiceHealth = "healthy" | "degraded" | "failing" | "unknown";
export type Severity = "critical" | "high" | "medium" | "low";
export type IncidentStatus = "open" | "investigating" | "awaiting_review" | "resolved" | "rejected";
export type AlertTrigger = "statistical" | "critical_rule" | "manual";

export interface SourceStatus {
  source: SourceName;
  state: SourceState;
  detail: string;
  endpoint: string | null;
  latency_ms: number | null;
  checked_at: string;
}

export interface WorkerStatus {
  state: "running" | "stale" | "never_started";
  interval_seconds: number;
  last_poll_at: string | null;
  last_success_at: string | null;
  last_error: string | null;
}

export interface ActivityItem {
  at: string;
  kind: string;
  title: string;
  detail: string;
  incident_id: string;
  severity: Severity;
}

export interface Overview {
  generated_at: string;
  environment: string;
  application: string;
  services: { total: number; healthy: number; degraded: number; failing: number; unknown: number };
  incidents: { active: number; critical: number; alerts_today: number };
  worker: WorkerStatus;
  sources: SourceStatus[];
  recent_activity: ActivityItem[];
}

export interface TimeSeries {
  metric: string;
  label: string;
  unit: string;
  state: SourceState;
  reason: string | null;
  current: number | null;
  baseline: number | null;
  points: { t: string; v: number }[];
  query: string;
}

export interface ServiceNode {
  id: string;
  label: string;
  kind: string;
  language: string | null;
  health: ServiceHealth;
  health_reason: string;
  is_suspected_origin: boolean;
  is_downstream_affected: boolean;
  callers: string[];
  callees: string[];
  active_incident_ids: string[];
}
export interface ServiceEdge {
  source: string;
  target: string;
  on_failure_path: boolean;
}
export interface Topology {
  application: string;
  verified: boolean;
  nodes: ServiceNode[];
  edges: ServiceEdge[];
}
export interface ServiceDetail {
  node: ServiceNode;
  incidents: string[];
  metrics: { name: string; unit: string; value: number | null; baseline: number | null; unavailable_reason: string | null }[];
}

export interface IncidentSummary {
  id: string;
  title: string;
  service: string;
  environment: string;
  severity: Severity;
  status: IncidentStatus;
  source: "detector" | "manual";
  related_services: string[];
  alert_count: number;
  first_detected_at: string;
  last_updated_at: string;
  engineer_decision: string | null;
  recovery_status: string;
}
export interface Alert {
  id: number;
  service: string;
  metric: string;
  current_value: number | null;
  baseline: number | null;
  unit: string | null;
  trigger: AlertTrigger;
  rule: string | null;
  mad_score: number | null;
  ewma_confirmed: boolean | null;
  consecutive_checks: number | null;
  severity: Severity;
  description: string | null;
  detected_at: string;
  duplicate_count: number;
  role: "origin" | "downstream_symptom" | "independent";
}
export interface IncidentDetail extends IncidentSummary {
  alerts: Alert[];
  downstream_affected: string[];
  ai_investigation: string;
  basic_summary: string;
}
export interface IncidentList {
  items: IncidentSummary[];
  total: number;
  raw_alerts: number;
}
export interface AnomalyEventInput {
  service: string;
  metric: string;
  trigger: AlertTrigger;
  severity: Severity;
  detected_at: string;
  description?: string;
  current_value?: number | null;
  baseline?: number | null;
  unit?: string | null;
}
export interface EventResult {
  incident_id: string;
  action: "created" | "joined" | "deduplicated";
  reason: string;
}

// ---------------------------------------------------------------- Phase 2 (mirrors backend/app/api/v1/routes_phase2.py)
export type MetricStatus = "learning" | "normal" | "anomalous" | "rule" | "no_data" | "unknown";
export interface MonitoringCell { state: SourceState; status: MetricStatus; value: number | null; z?: number | null; detail?: string }
export interface MonitoringOverview {
  generated_at: string;
  problems: string[];
  metrics: Record<string, { label: string; unit: string }>;
  services: { service: string; label: string; kind: string; traced: boolean; metrics: Record<string, MonitoringCell> }[];
}
export interface SeriesView {
  service: string; metric: string; label: string; unit: string; state: SourceState; reason: string | null; query: string; source: string;
  points: { t: string; v: number }[];
  ewma: { t: string; v: number }[];
  band: { low: number; high: number; median: number; samples: number } | null;
  signal: { status: MetricStatus; z: number | null; consecutive: number; ewma_confirmed: boolean | null; traffic_ok: boolean | null; detail: string } | null;
}
export interface TopologyEdgeCheck {
  state: SourceState; detail: string; traced_services: string[];
  edges: { source: string; target: string; observed: boolean; call_count: number; reason_unobserved: string | null }[];
  undeclared_observed: { source: string; target: string; call_count: number }[];
}
export interface EvidenceItem {
  evidence_id: string; round: number; source: SourceName; kind: string; source_record_id: string; service: string | null; timestamp: string;
  content: string; value: number | null; unit: string | null; metric: string | null; trace_id: string | null; source_ref: string; query: string; relevance: number;
  meta: Record<string, unknown>;
}
export interface Retrieval { round: number; source: SourceName; label: string; state: SourceState; detail: string; records: number; window_start: string; window_end: string; query: string }
export interface EvidenceBundle {
  incident_id: string; evidence: EvidenceItem[]; quality: Partial<Record<SourceName, SourceState>>; retrievals: Retrieval[];
  gaps: { source: SourceName; label: string; state: SourceState; detail: string; round: number }[];
}
export interface TimelineItem { at: string; kind: string; source: string; service: string | null; title: string; content: string; relevance: number; evidence_id: string | null; source_ref: string | null }
export type ClaimOutcome = "VERIFIED" | "CONTRADICTED" | "NEEDS_MORE_EVIDENCE" | "UNVERIFIABLE";
export interface Claim {
  id: number; hypothesis_rank: number; type: "fact" | "causal"; text: string; evidence_ids: string[]; outcome: ClaimOutcome;
  checks: Record<string, { pass: boolean | null; detail: string; causal_status?: string; invented?: string[] }>;
}
export interface Hypothesis {
  rank: number; cause: string; service: string | null; confidence: string; supporting_evidence: string[]; contradicting_evidence: string[]; reasoning: string; status: string;
}
export interface RoundView {
  round: number; status: string; model: string | null; duration_ms: number; context_chars: number; input_tokens: number | null; output_tokens: number | null;
  retries: number; http_statuses: number[]; error: string | null; reasoning_status: string | null; started_at: string; hypotheses: Hypothesis[];
  evidence_requests: { request: Record<string, unknown>; accepted: boolean; reason: string }[];
}
export interface InvestigationView {
  incident_id: string; status: "not_started" | "running" | "unavailable" | "completed";
  ai: { available: boolean; detail: string }; hypotheses: Hypothesis[]; uncertainties: string[]; rounds: RoundView[]; claims: Claim[];
  verification_summary: { fact_claims: number; verified: number; contradicted: number; needs_more_evidence: number; unverifiable: number; invented_references: number; support_rate: number | null } | null;
  usage: { input_tokens: number; output_tokens: number; cost_usd: number | null; cost_note: string | null };
}
export interface Remediation {
  id: number; action: string; rationale: string; supporting_evidence: string[]; risks: string[]; expected_outcome: string; command: string | null;
  dry_run: { mode?: string; would?: string; current?: Record<string, unknown>; error?: string; checks?: { check: string; pass: boolean; detail: string }[] };
  safety_verdict: "allowed" | "blocked" | "pending"; safety_reasons: string[]; status: "proposed" | "approved" | "blocked"; source: string; created_at: string;
}
export interface Decision { id: number; kind: string; decision: string; note: string | null; corrected_cause: string | null; actor: string; created_at: string }
export interface RecoverySignal { service: string; metric: string; label: string; unit: string; state: "healthy" | "unhealthy" | "unverifiable"; detail: string; current: number | null; normal_low?: number; normal_high?: number; baseline_median?: number }
export interface RecoveryView {
  incident_id: string; recovery_status: string; required: number; latest: RecoverySignal[];
  history: { checked_at: string; healthy: boolean; consecutive_healthy: number }[];
}
export interface AiStatus { available: boolean; detail: string; model: string | null; max_rounds: number; token_budget: number; note: string | null }
export type EvalResult = { available: false; reason: string } | ({ available: true } & Record<string, unknown>);
