import type {
  AdminStatus, AuditRow, ClusterOverview, Experiment, ScenarioCatalog,
  AiStatus, AnomalyEventInput, Decision, EvalResult, EventResult, EvidenceBundle, IncidentDetail, IncidentList, InvestigationView,
  MonitoringOverview, Overview, RecoveryView, Remediation, SeriesView, ServiceDetail, SourceStatus, TimelineItem, Topology, TopologyEdgeCheck, TimeSeries,
  ApiHealth, TelemetryHealthReport, WorkloadsReport,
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
  startInvestigation: (id: string) => req<{ status: string }>(`/incidents/${id}/investigate`, { method: "POST" }),
  collectEvidence: (id: string) => req<{ added: number; total: number; new_ids: string[] }>(`/incidents/${id}/evidence/refresh`, { method: "POST" }),
  decide: (id: string, body: { decision: string; note?: string; corrected_cause?: string }) =>
    req<{ engineer_decision: string }>(`/incidents/${id}/decision`, { method: "POST", body: JSON.stringify(body) }),
  decisions: (id: string) => req<Decision[]>(`/incidents/${id}/decisions`),
  remediations: (id: string) => req<Remediation[]>(`/incidents/${id}/remediations`),
  proposeRemediation: (id: string, body: { action: string; rationale?: string; command: string; expected_outcome?: string }) =>
    req<Remediation>(`/incidents/${id}/remediations`, { method: "POST", body: JSON.stringify(body) }),
  decideRemediation: (id: string, rid: number, decision: "approve" | "block", note?: string) =>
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
