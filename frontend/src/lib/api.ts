import type {
  AdminStatus, AuditRow, ExecutionsResponse, ExecutionView, FollowUp, ClusterOverview, Experiment, ScenarioCatalog,
  AiStatus, AnomalyEventInput, Decision, EvalResult, EventResult, EvidenceBundle, IncidentDetail, IncidentList, InvestigationView,
  MonitoringOverview, Overview, RecoveryView, Remediation, SeriesView, ServiceDetail, SourceStatus, TimelineItem, Topology, TopologyEdgeCheck, TimeSeries,
  ApiHealth, TelemetryHealthReport, EvidenceSources, EvidencePackagePreview, Lifecycle, LoadGen, SourceName, WorkloadsReport, ExplorerSummary, MetricPanels, MetricCompare, LogsResponse, TraceList, TraceDetail,
  LiveState,
} from "./types";

export class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

async function req<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api/v1${path}`, { ...init, headers: { "Content-Type": "application/json", ...init?.headers } });
  } catch {
    throw new ApiError(0, "TRACE backend is unreachable");
  }
  if (!res.ok) {
    let detail = res.statusText;
    try {
      const b = await res.json();
      detail = typeof b.detail === "string" ? b.detail : JSON.stringify(b.detail);
    } catch {}
    throw new ApiError(res.status, detail || `HTTP ${res.status}`);
  }
  return res.status === 204 ? (undefined as T) : res.json();
}

export const api = {
  adminStatus: () => req<AdminStatus>("/admin/status"),
  adminScenarios: () => req<ScenarioCatalog>("/admin/scenarios"),
  adminCluster: () => req<ClusterOverview>("/admin/cluster"),
  explorerSummary: (minutes: number) => req<ExplorerSummary>(`/explorer/summary?minutes=${minutes}`),
  explorerMetrics: (service: string, minutes: number) => req<MetricPanels>(`/explorer/metrics?service=${encodeURIComponent(service)}&minutes=${minutes}`),
  explorerCompare: (metric: string) => req<MetricCompare>(`/explorer/metrics/compare?metric=${encodeURIComponent(metric)}`),
  explorerLogs: (p: Record<string, string>) => req<LogsResponse>(`/explorer/logs?${new URLSearchParams(p)}`),
  explorerTraces: (p: Record<string, string>) => req<TraceList>(`/explorer/traces?${new URLSearchParams(p)}`),
  explorerTrace: (id: string) => req<TraceDetail>(`/explorer/traces/${encodeURIComponent(id)}`),
  adminExperiments: () => req<{ items: Experiment[] }>("/admin/experiments?limit=50"),
  adminAudit: () => req<{ items: AuditRow[] }>("/admin/audit?limit=60"),
  adminStart: (b: { scenario: string; target: string; duration_s: number; params: Record<string, unknown>; confirm: boolean; confirm_target: string }) =>
    req<Experiment>("/admin/experiments", { method: "POST", body: JSON.stringify({ ...b, triggered_by: "admin-console" }) }),
  adminStop: (id: string) => req<Experiment>(`/admin/experiments/${id}/stop`, { method: "POST", body: "{}" }),
  adminRollback: (id: string) => req<Experiment>(`/admin/experiments/${id}/rollback`, { method: "POST", body: "{}" }),
  overview: () => req<Overview>("/overview"),
  sources: () => req<SourceStatus[]>("/sources"),
  timeseries: (metric: string, minutes = 60) => req<TimeSeries>(`/metrics/timeseries?metric=${metric}&minutes=${minutes}`),
  topology: () => req<Topology>("/topology"),
  liveState: () => req<LiveState>("/live/state"),
  service: (id: string) => req<ServiceDetail>(`/services/${encodeURIComponent(id)}`),
  incidents: (params: Record<string, string> = {}) =>
    req<IncidentList>(`/incidents?${new URLSearchParams(params)}`),
  incident: (id: string) => req<IncidentDetail>(`/incidents/${encodeURIComponent(id)}`),
  aiStatus: () => req<AiStatus>("/ai/status"),
  monitoringOverview: () => req<MonitoringOverview>("/monitoring/overview"),
  series: (service: string, metric: string, minutes = 60) => req<SeriesView>(`/monitoring/series?service=${service}&metric=${metric}&minutes=${minutes}`),
  topologyEdges: () => req<TopologyEdgeCheck>("/topology/edges"),
  evidence: (id: string) => req<EvidenceBundle>(`/incidents/${id}/evidence`),
  timeline: (id: string) => req<{ items: TimelineItem[] }>(`/incidents/${id}/timeline`),
  investigation: (id: string) => req<InvestigationView>(`/incidents/${id}/investigation`),
  /** `sources` = the telemetry systems the engineer chose to send; omit to send every source (the original behaviour). */
  startInvestigation: (id: string, sources?: SourceName[]) =>
    req<{ status: string; sources: string[] | "all" }>(`/incidents/${id}/investigate`, { method: "POST", ...(sources ? { body: JSON.stringify({ sources }) } : {}) }),
  executions: (id: string) => req<ExecutionsResponse>(`/incidents/${encodeURIComponent(id)}/executions`),
  executeRemediation: (id: string, rid: number) => req<ExecutionView>(`/incidents/${encodeURIComponent(id)}/remediations/${rid}/execute`, { method: "POST", body: JSON.stringify({ confirm: true }) }),
  rollbackExecution: (id: string, eid: number) => req<ExecutionView>(`/incidents/${encodeURIComponent(id)}/executions/${eid}/rollback`, { method: "POST", body: JSON.stringify({ confirm: true }) }),
  postMessage: (id: string, body: { kind: "context" | "question"; text: string }) =>
    req<{ id: number; kind: string; started_round: boolean }>(`/incidents/${encodeURIComponent(id)}/investigation/messages`, { method: "POST", body: JSON.stringify(body) }),
  followUp: (id: string) => req<FollowUp>(`/incidents/${encodeURIComponent(id)}/investigation/follow-up`),
  runFollowUp: (id: string) => req<{ status: string; next_round: number; max_rounds: number }>(`/incidents/${encodeURIComponent(id)}/investigation/follow-up`, { method: "POST" }),
  requestEvidence: (id: string, requests: { source: SourceName; service: string; reason: string; metric?: string; contains?: string; errors_only?: boolean }[]) =>
    req<{ status: string; accepted: unknown[]; refused: { reason: string }[] }>(`/incidents/${encodeURIComponent(id)}/investigation/request-evidence`, { method: "POST", body: JSON.stringify({ requests }) }),
  incidentAction: (id: string, action: "acknowledge" | "dismiss" | "assign" | "resolve" | "reopen", body: Record<string, unknown> = {}) =>
    req<Record<string, unknown>>(`/incidents/${encodeURIComponent(id)}/${action}`, { method: "POST", body: JSON.stringify(body) }),
  investigationHold: (id: string, action: "defer" | "stop" | "resume") =>
    req<{ investigation_hold: string | null }>(`/incidents/${encodeURIComponent(id)}/investigation/hold`, { method: "POST", body: JSON.stringify({ action }) }),
  evidenceSources: (id: string) => req<EvidenceSources>(`/incidents/${encodeURIComponent(id)}/evidence/sources`),
  evidencePackage: (id: string, sources: SourceName[]) =>
    req<EvidencePackagePreview>(`/incidents/${encodeURIComponent(id)}/evidence/package?sources=${sources.join(",")}`),
  lifecycle: (id: string) => req<Lifecycle>(`/incidents/${encodeURIComponent(id)}/lifecycle`),
  loadgen: () => req<LoadGen>("/loadgen"),
  collectEvidence: (id: string) => req<{ added: number; total: number; new_ids: string[] }>(`/incidents/${id}/evidence/refresh`, { method: "POST" }),
  decide: (id: string, body: { decision: string; note?: string; corrected_cause?: string }) =>
    req<{ engineer_decision: string }>(`/incidents/${id}/decision`, { method: "POST", body: JSON.stringify(body) }),
  decisions: (id: string) => req<Decision[]>(`/incidents/${id}/decisions`),
  remediations: (id: string) => req<Remediation[]>(`/incidents/${id}/remediations`),
  suggestRemediation: (id: string) => req<{ created: boolean }>(`/incidents/${encodeURIComponent(id)}/remediations/suggest`, { method: "POST", body: "{}" }),
  proposeRemediation: (id: string, body: { action: string; rationale?: string; command: string; expected_outcome?: string }) =>
    req<Remediation>(`/incidents/${id}/remediations`, { method: "POST", body: JSON.stringify(body) }),
  decideRemediation: (id: string, rid: number, decision: "approve" | "reject" | "defer" | "more_evidence" | "applied", note?: string) =>
    req<Remediation>(`/incidents/${id}/remediations/${rid}/decision`, { method: "POST", body: JSON.stringify({ decision, note }) }),
  recovery: (id: string) => req<RecoveryView>(`/incidents/${id}/recovery`),
  recoveryStart: (id: string) => req<{ recovery_status: string }>(`/incidents/${id}/recovery/start`, { method: "POST" }),
  recoveryCheck: (id: string) => req<unknown>(`/incidents/${id}/recovery/check`, { method: "POST" }),
  evaluations: () => req<EvalResult>("/evaluations"),
  submitEvent: (e: AnomalyEventInput) => req<EventResult>("/incidents/events", { method: "POST", body: JSON.stringify(e) }),
  health: () => req<ApiHealth>("/health"),
  /** Cached for 10 s on the server; `fresh` bypasses the cache (it runs about 20 real queries). */
  telemetryHealth: (fresh = false) => req<TelemetryHealthReport>(`/telemetry/health${fresh ? "?fresh=true" : ""}`),
  workloads: () => req<WorkloadsReport>("/telemetry/kubernetes/workloads"),
};
