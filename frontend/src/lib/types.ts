// Mirrors backend/app/schemas/*. Keep in sync; the backend Pydantic models are the source of truth.

export type ImpactStep = { service: string; depth: number; via: string; reach_at: string | null; reached: boolean };
export type Propagation = {
  experiment_id: string; source: string; scenario: string; experiment_status: string; kind: "predicted_impact";
  phase: "injecting" | "analyzing" | "propagating" | "complete" | "detected";
  injected_at: string | null; steps: ImpactStep[]; reached: number; total: number; incident_ids: string[]; note: string;
};
export type InjectionStage = { id: "prepare" | "inject" | "telemetry" | "alert" | "incident" | "publish"; label: string; state: "done" | "current" | "pending" | "failed" };
export type InjectionProgress = {
  experiment_id: string; scenario: string; target: string; duration_s: number; status: string; rollback_status: string; recovery_status: string;
  error: string | null; result: string | null; created_at: string; started_at: string | null; ended_at: string | null; elapsed_s: number;
  waiting_for_alert_s: number | null; stages: InjectionStage[]; outcome: "running" | "detected" | "no_detection" | "failed";
  can_stop: boolean; can_rollback: boolean; reason: string | null;
  incident: { id: string; title: string; severity: string; service: string; alerting_services: string[]; alert: { metric: string; service: string; trigger: string; name: string; delay_s: number | null } | null } | null;
};
export type LiveState = { last_seq: number; propagation: Propagation | null; injection: InjectionProgress | null };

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
  incidents: { active: number; critical: number; alerts_today: number; live: number; quiet: number };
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
  is_downstream_affected: boolean;   // INFERRED from the declared call graph (a caller of the suspected origin); nothing was observed on it
  is_alerting: boolean;              // OBSERVED: it has an alert of its own that is still being re-seen
  alert_signals: { metric: string; value: number | null; unit: string | null; trigger: string; rule: string | null; incident_id: string }[];
  origin_basis: string | null;       // why it is the suspected origin (structural), and how strong its own signal is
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
  alerting_services: string[]; origin_basis: string | null; needs_investigation: boolean; dismissed_at: string | null;
  source: "detector" | "manual" | "fixture";
  acknowledged_at?: string | null; acknowledged_by?: string | null; assignee?: string | null; resolution_note?: string | null; investigation_hold?: "deferred" | "stopped" | null;
  related_services: string[];
  alert_count: number;
  first_detected_at: string;
  last_updated_at: string;
  engineer_decision: string | null;
  recovery_status: string;
  /** live = open and alerting now; quiet = open, no recent alert, awaiting the engineer; closed = resolved or rejected.
   *  Computed by the backend with the same rule as service health, so every page agrees. */
  activity: IncidentActivity;
}
export type IncidentActivity = "live" | "quiet" | "closed";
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
  prometheus_alert: string | null;        // the Prometheus alerting rule that raised it, when one did
  prometheus_active_at: string | null;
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
  action: "created" | "joined" | "deduplicated" | "suppressed";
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
  collected_at?: string | null; latest_alert_at?: string | null; stale?: boolean;
}
export interface TimelineItem { at: string; kind: string; source: string; service: string | null; title: string; content: string; relevance: number; evidence_id: string | null; source_ref: string | null }
export type ClaimOutcome = "VERIFIED" | "CONTRADICTED" | "NEEDS_MORE_EVIDENCE" | "UNVERIFIABLE";
export interface Claim {
  id: number; round?: number | null; hypothesis_rank: number; type: "fact" | "causal"; text: string; evidence_ids: string[]; outcome: ClaimOutcome;
  checks: Record<string, { pass: boolean | null; detail: string; causal_status?: string; invented?: string[] }>;
}
export interface Hypothesis {
  rank: number; cause: string; service: string | null; confidence: string; supporting_evidence: string[]; contradicting_evidence: string[]; reasoning: string; status: string;
  // Present on investigations run after root cause / symptoms were separated; absent (not invented) on older ones.
  symptoms?: string[]; affected_services?: string[]; uncertainty?: string;
}
export interface RoundView {
  round: number; status: string; model: string | null; duration_ms: number; context_chars: number; input_tokens: number | null; output_tokens: number | null;
  retries: number; http_statuses: number[]; error: string | null; reasoning_status: string | null; started_at: string; hypotheses: Hypothesis[];
  engineer_answer?: string | null; trigger_message_id?: number | null;
  sources: SourceName[] | null; evidence_sent: number | null;   // what the engineer chose to send; null = every source (older rounds)
  evidence_requests: { request: Record<string, unknown>; accepted: boolean; reason: string; executed?: boolean; evidence_ids?: string[]; records?: number; result?: string; detail?: string }[];
}
export interface InvestigationView {
  incident_id: string; in_progress?: boolean; status: "not_started" | "running" | "unavailable" | "completed";
  ai: { available: boolean; detail: string }; hypotheses: Hypothesis[]; uncertainties: string[]; rounds: RoundView[]; claims: Claim[];
  verification_summary: { fact_claims: number; verified: number; contradicted: number; needs_more_evidence: number; unverifiable: number; invented_references: number; support_rate: number | null } | null;
  usage: { input_tokens: number; output_tokens: number; cost_usd: number | null; cost_note: string | null };
}
export interface Remediation {
  id: number; action: string; rationale: string; supporting_evidence: string[]; risks: string[]; expected_outcome: string; command: string | null;
  dry_run: { mode?: string; would?: string; current?: Record<string, unknown>; error?: string; checks?: { check: string; pass: boolean; detail: string }[] };
  safety_verdict: "allowed" | "blocked" | "pending" | "advisory"; safety_reasons: string[]; status: "proposed" | "approved" | "blocked" | "rejected" | "applied"; source: string; created_at: string;
}
export interface Decision { id: number; kind: string; decision: string; note: string | null; corrected_cause: string | null; actor: string; remediation_id?: number | null; created_at: string }
export interface ExecutionView {
  id: number; incident_id: string; remediation_id: number; status: "preflight_failed" | "executed" | "failed" | "rolled_back"; operation: Record<string, unknown>;
  preflight: { check: string; pass: boolean; detail: string }[]; log: { t: string; msg: string; body?: unknown }[]; snapshot: Record<string, unknown>;
  actor: string; started_at: string; finished_at: string | null; reversible: boolean;
}
export interface ExecutionsResponse {
  enabled: boolean; namespace: string; note: string; items: ExecutionView[];
  workload: { service: string; desired: number | null; updated: number; ready: number; available: number; generation_observed: boolean } | null;
}
export interface RecoverySignal { service: string; metric: string; label: string; unit: string; state: "healthy" | "unhealthy" | "unverifiable"; detail: string; current: number | null; normal_low?: number; normal_high?: number; baseline_median?: number }
export interface RecoveryView {
  incident_id: string; recovery_status: string; required: number; latest: RecoverySignal[];
  history: { checked_at: string; healthy: boolean; consecutive_healthy: number }[];
}
export interface AiStatus { available: boolean; detail: string; model: string | null; max_rounds: number; token_budget: number; note: string | null }
export type EvalResult = { available: false; reason: string } | ({ available: true } & Record<string, unknown>);

/* ---------------------------------------------------------------- Admin Control Center */
export interface ScenarioParam { name: string; label: string; type: "int" | "downstream"; min?: number; max?: number; default?: number }
export interface ScenarioDef {
  id: string; label: string; summary: string; default_duration_s: number; min_duration_s: number; max_duration_s: number;
  risk: string; rollback: string; params: ScenarioParam[]; targets: string[]; downstream_options?: Record<string, string[]>; config_faults?: Record<string, string>;
}
export interface ScenarioCatalog { scenarios: ScenarioDef[]; allowed_targets: string[]; excluded: Record<string, string> }
export interface PodRow { name: string; app: string | null; phase: string; ready: boolean; restarts: number; reason: string | null; started_at: string | null; node: string | null }
export interface ClusterService { service: string; desired: number; available: number; state: "healthy" | "degraded" | "failing"; pods: PodRow[]; restarts: number; faultable: boolean }
export interface ExperimentStep { t: string; msg: string }
export interface ExperimentEvent { at: string; type: string | null; reason: string | null; object: string; count: number; message: string }
export interface ExperimentAlert { incident_id: string; service: string; metric: string; trigger: string; severity: string; kind: "new" | "re-observed"; first_detected_at: string; delay_s: number | null; side_effect?: boolean }
export interface Experiment {
  id: string; scenario: string; label: string; target: string; params: Record<string, unknown>; planned_duration_s: number; actual_duration_s: number | null;
  status: "injecting" | "running" | "rolling_back" | "completed" | "stopped" | "failed" | "rollback_failed";
  rollback_status: string; recovery_status: string; triggered_by: string; created_at: string; started_at: string | null; deadline_at: string | null;
  ended_at: string | null; recovered_at: string | null; remaining_s: number | null; applied: Record<string, unknown>; steps: ExperimentStep[];
  k8s_events: ExperimentEvent[]; detection: { detected: boolean; detected_new?: boolean; alerts: ExperimentAlert[]; first_alert_delay_s: number | null; reason: string | null; preexisting_open?: string[] };
  incident_ids: string[]; result: string | null; error: string | null; rollback_attempts: number;
}
export interface ClusterOverview {
  nodes: { name: string; ready: boolean; kubelet: string; cpu: string | null; memory_mi: number; conditions: Record<string, string> }[];
  pods: { total: number; running: number; ready: number; restarts: number; failed: PodRow[] };
  services: ClusterService[]; healthy: boolean; active_experiment: Experiment | null;
}
export interface AdminStatus { chaos_enabled: boolean; active_experiment: string | null; write_path: string; note: string | null }
export interface AuditRow { id: number; at: string; experiment_id: string | null; actor: string; action: string; outcome: string; detail: Record<string, unknown> }

/* ---------------------------------------------------------------- Telemetry (mirrors backend/app/telemetry/schemas.py) */
export type TelemetrySource = "pipeline" | "prometheus" | "otel-collector" | "loki" | "jaeger" | "kubernetes" | "k8s-events";
export interface TelemetryCheck { name: string; state: SourceState; detail: string; value: number | null; latency_ms: number | null; informational: boolean }
export interface TelemetrySourceHealth { source: TelemetrySource; state: SourceState; endpoint: string | null; checks: TelemetryCheck[] }
export type Coverage = "ok" | "missing" | "expected_missing" | "unknown";
export interface ServiceCoverage { service: string; container_metrics: Coverage; pod_state: Coverage; span_metrics: Coverage; traces: Coverage; logs: Coverage; notes: string[] }
export interface TelemetryHealthReport { generated_at: string; overall: SourceState; problems: string[]; sources: TelemetrySourceHealth[]; services: ServiceCoverage[] }
export interface DeploymentState { name: string; desired: number; ready: number; available: number; updated: number; images: string[]; healthy: boolean; revision: string | null; conditions: string[] }
export interface PodState { name: string; service: string; phase: string; ready: boolean; restarts: number; waiting_reason: string | null; last_termination_reason: string | null; last_termination_at: string | null; started_at: string | null; node: string | null }
export interface EventSummary { at: string; type: string; reason: string; object: string; service: string | null; message: string; count: number }
export interface WorkloadsReport {
  generated_at: string; namespace: string; state: SourceState; detail: string;
  nodes: { name: string; ready: boolean; kubelet_version: string | null }[]; deployments: DeploymentState[]; pods: PodState[]; warning_events: EventSummary[];
}
export interface ApiHealth { status: string; time: string }

// ---- Live Telemetry Explorer (GET /api/v1/explorer/*). Every value is from Prometheus, Loki or Jaeger; null means "no sample", never 0.
export type ExplorerState = "ok" | "empty" | "error" | "degraded";
export interface ExplorerSource {
  source: "prometheus" | "loki" | "jaeger"; label: string; tool: string; state: ExplorerState; detail: string | null;
  services: string[]; latest: string | null; count: number | null; count_label: string; count_capped?: boolean;
}
export interface ExplorerCoverage { service: string; metrics: boolean; logs: boolean; traces: boolean; traces_expected: boolean; traces_note: string | null; logs_note: string | null }
export interface ExplorerSummary {
  as_of: string; namespace: string; window_minutes: number; services_total: number;
  retention: { prometheus: string; loki: string; jaeger: string };
  metrics: ExplorerSource; logs: ExplorerSource; traces: ExplorerSource;
  coverage: ExplorerCoverage[]; services_with_all_three: number; services_with_any: number; traced_unexpectedly_missing: string[]; latest: string | null;
}
export type PanelState = "ok" | "empty" | "error" | "not_instrumented";
export interface MetricPanel {
  id: string; label: string; question: string; unit: string; source: string; promql: string; state: PanelState; detail: string;
  points: [number, number][]; current: number | null; current_at: string | null; min: number | null; max: number | null;
}
export interface MetricPanels { service: string; window_minutes: number; clamped: boolean; retention: string; step_s: number; start: string; end: string; panels: MetricPanel[] }
export interface MetricCompareRow { service: string; value: number | null; state: "ok" | "not_instrumented" | "no_data"; detail: string | null }
export interface MetricCompare { metric: string; label: string; unit: string; question?: string; source?: string; state: "ok" | "empty" | "error"; detail: string | null; promql: string; as_of: string; rows: MetricCompareRow[] }
export type LogLevel = "error" | "warn" | "info" | "debug";
export interface LogRecord {
  id: string; ts_ns: string; ts: string; service: string | null; namespace: string | null; pod: string | null; container: string | null;
  level: LogLevel | null; level_raw: string | null; message: string; raw: string; labels: Record<string, string>;
}
export interface LogStats { levels: Record<string, number>; services: Record<string, number>; total: number | null; histogram: ({ t: string; unknown: number } & Record<LogLevel, number>)[]; step_s: number; state: "ok" | "error"; detail: string | null }
export interface LogsResponse {
  state: "ok" | "empty" | "error"; detail: string | null; query: string; start: string; end: string; limit: number; capped: boolean;
  records: LogRecord[]; stats: LogStats; clamped: boolean; retention: string; service: string | null; level_note: string;
}
export interface TraceSummary {
  trace_id: string; duration_us: number; start_us: number; start: string | null; span_count: number; services: string[]; error_count: number;
  status: "ok" | "error"; root: { service: string; operation: string } | null; root_count: number; missing_parent_count: number;
}
export interface TraceList { state: "ok" | "empty" | "error"; detail: string | null; query: string; service: string; limit: number; searched: number; capped: boolean; traces: TraceSummary[]; clamped: boolean; retention: string; note: string | null; start: string; end: string }
export interface TraceSpan {
  span_id: string; parent_id: string | null; missing_parent: boolean; service: string; operation: string; kind: string | null; offset_us: number; duration_us: number;
  error: boolean; error_reason: string | null; tags: Record<string, unknown>; process_tags: Record<string, unknown>; log_count: number; depth: number;
}
export interface TraceDetail extends Omit<TraceSummary, "start"> { edges: { from: string; to: string; calls: number }[]; spans: TraceSpan[] }


/* ---------------------------------------------------------------- Evidence selection, lifecycle, load generator */
export interface EvidenceSourceInfo {
  source: SourceName; title: string; kind: string;
  available: boolean | null; availability_detail: string | null;          // a live probe: is the system reachable right now
  records: number; usable: boolean;
  state: "not_collected" | "collecting" | "ok" | "empty" | "error" | "sampled" | "partial";
  status?: "collecting" | "not_collected" | "unavailable" | "query_failed" | "partial" | "sampled" | "records" | "no_matching"; status_text?: string;
  state_detail: string | null; first_at: string | null; last_at: string | null; window_start: string | null; window_end: string | null;
  services: string[]; queries: number; queries_failed: number; last_collected_at: string | null;
}
export interface EvidenceSources {
  incident_id: string; sources: EvidenceSourceInfo[]; collecting: boolean; stale: boolean; collected_at: string | null;
  gemini: { available: boolean; detail: string; model: string | null }; simulated_scenario?: string | null; max_prompt_chars: number;
}
export interface EvidencePackagePreview {
  incident_id: string; collected_at: string | null; stale: boolean; package_chars: number; max_prompt_chars: number; records_by_source: Record<string, number>;
  package: { selected_sources: SourceName[]; not_selected_sources: SourceName[]; omitted_evidence: number; omitted_by_source: Record<string, number>;
    correlations: { trace_id: string; evidence: string[]; sources: string[]; services: string[] }[];
    dependencies: { calls: { from: string; to: string; from_in_scope: boolean; to_in_scope: boolean }[]; meaning: string };
    evidence_gaps: { source: string; state: string; what: string; detail: string }[] };
}
export type StageState = "recorded" | "computed" | "not_recorded" | "not_applicable" | "unavailable" | "not_determinable" | "not_found" | "not_started" | "blocked" | "failed";
export interface LifecycleStage { id: string; label: string; at: string | null; state: StageState; source: string; note: string; since_previous_s: number | null; since_start_s: number | null }
export interface Lifecycle {
  incident_id: string; stages: LifecycleStage[]; anchor: "fault_injected" | "first_abnormal" | null;
  intervals: { scrape_interval_s?: number; evaluation_interval_s?: number; worker_alert_poll_s: number; worker_poll_s: number; rate_window_s: number }; generated_at: string;
}
export interface LoadGen {
  state: "running" | "not_running" | "unavailable"; checked_at: string; note: string; errors: string[];
  config?: { target: string | null; users: number | null; spawn_rate_per_s: number | null; image: string; replicas: number; source: string };
  pod?: { name: string; phase: string; ready: boolean; restarts: number; started_at: string | null };
  locust?: { requests_total: number; failures_total: number; failure_pct: number; avg_ms: number; median_ms: number; max_ms: number; current_rps: number; source: string;
    endpoints: { method: string; name: string; requests: number; failures: number; avg_ms: number; rps: number }[] } | null;
  observed_by_prometheus?: { state: "ok" | "empty" | "error"; rps: number | null; source?: string; detail?: string };
}

/** What a source chip says. A bare 0 is never shown: "no matching records", "unavailable" and "query failed" are different facts. */
export function sourceChipText(x: EvidenceSourceInfo, short: string): string {
  if (x.records > 0) return `${short} ${x.records}${x.status === "sampled" ? "+" : ""}`;
  switch (x.status) {
    case "unavailable": return `${short}: unavailable`;
    case "query_failed": return `${short}: query failed`;
    case "no_matching": return `${short}: no matching records`;
    case "collecting": return `${short}: collecting…`;
    case "not_collected": return `${short}: not collected`;
    default: return `${short} ${x.records}`;
  }
}

export interface FollowUp {
  incident_id: string; rounds_used: number; max_rounds: number; can_continue: boolean; can_retry?: boolean; hold?: "deferred" | "stopped" | null; blocked_reason: string | null; after_round: number | null;
  scope_services?: string[]; metrics?: string[]; can_request_more?: boolean; window?: { start: string; end: string } | null;
  pending: { origin?: "gemini" | "engineer"; service: string; source: SourceName; reason: string; metric?: string | null; contains?: string | null; errors_only?: boolean | null }[];
  rejected: { request: Record<string, unknown>; reason: string }[];
  messages?: EngineerMessage[];
}
export interface EngineerMessage { id: number; kind: "context" | "question"; text: string; after_round: number; actor: string; at: string }
