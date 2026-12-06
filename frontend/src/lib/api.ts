import type {
  AiStatus, AnomalyEventInput, Decision, EvalResult, EventResult, EvidenceBundle, IncidentDetail, IncidentList, InvestigationView,
  MonitoringOverview, Overview, RecoveryView, Remediation, SeriesView, ServiceDetail, SourceStatus, TimelineItem, Topology, TopologyEdgeCheck, TimeSeries,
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
  collectEvidence: (id: string) => req<{ records: number }>(`/incidents/${id}/evidence/refresh`, { method: "POST" }),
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
};
