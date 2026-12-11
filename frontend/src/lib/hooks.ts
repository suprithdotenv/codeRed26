"use client";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState, useSyncExternalStore } from "react";
import { api } from "./api";
import type { SourceName } from "./types";

const POLL = 15_000; // UI refresh only; the monitoring worker's own interval is 30 s.

export const useOverview = () => useQuery({ queryKey: ["overview"], queryFn: api.overview, refetchInterval: POLL });
export const useSources = () => useQuery({ queryKey: ["sources"], queryFn: api.sources, refetchInterval: POLL });
export const useTimeseries = (metric: string, minutes = 60) =>
  useQuery({ queryKey: ["ts", metric, minutes], queryFn: () => api.timeseries(metric, minutes), refetchInterval: POLL });
export const useTopology = () => useQuery({ queryKey: ["topology"], queryFn: api.topology, refetchInterval: POLL });
export const useService = (id: string | null) =>
  useQuery({ queryKey: ["service", id], queryFn: () => api.service(id!), enabled: !!id });
export const useIncidents = (params: Record<string, string> = {}) =>
  useQuery({ queryKey: ["incidents", params], queryFn: () => api.incidents(params), refetchInterval: POLL });
export const useIncident = (id: string) =>
  useQuery({ queryKey: ["incident", id], queryFn: () => api.incident(id), refetchInterval: POLL, enabled: !!id });

export const useAiStatus = () => useQuery({ queryKey: ["ai"], queryFn: api.aiStatus, refetchInterval: 60_000 });
export const useMonitoring = () => useQuery({ queryKey: ["mon"], queryFn: api.monitoringOverview, refetchInterval: POLL });
export const useSeries = (service: string, metric: string, minutes = 60) =>
  useQuery({ queryKey: ["series", service, metric, minutes], queryFn: () => api.series(service, metric, minutes), refetchInterval: POLL, enabled: !!service && !!metric });
export const useEdgeCheck = () => useQuery({ queryKey: ["edges"], queryFn: api.topologyEdges, refetchInterval: 60_000 });
export const useEvidence = (id: string | null) => useQuery({ queryKey: ["evidence", id], queryFn: () => api.evidence(id!), enabled: !!id, refetchInterval: POLL });
export const useEvidenceSources = (id: string | null) => useQuery({ queryKey: ["evidence-sources", id], queryFn: () => api.evidenceSources(id!), enabled: !!id, refetchInterval: 5_000 });
export const useEvidencePackage = (id: string | null, sources: SourceName[]) =>
  useQuery({ queryKey: ["evidence-package", id, [...sources].sort().join(",")], queryFn: () => api.evidencePackage(id!, sources), enabled: !!id && sources.length > 0, placeholderData: keepPreviousData });
export const useLifecycle = (id: string | null) => useQuery({ queryKey: ["lifecycle", id], queryFn: () => api.lifecycle(id!), enabled: !!id, refetchInterval: 10_000 });
export const useLoadGen = () => useQuery({ queryKey: ["loadgen"], queryFn: api.loadgen, refetchInterval: 10_000 });
export const useTimeline = (id: string | null) => useQuery({ queryKey: ["timeline", id], queryFn: () => api.timeline(id!), enabled: !!id, refetchInterval: POLL });
export const useInvestigation = (id: string) =>
  useQuery({ queryKey: ["investigation", id], queryFn: () => api.investigation(id), enabled: !!id, refetchInterval: (q) => (q.state.data?.status === "running" ? 2000 : POLL) });
export const useFollowUp = (id: string) => useQuery({ queryKey: ["follow-up", id], queryFn: () => api.followUp(id), enabled: !!id, refetchInterval: POLL });
export const useRemediations = (id: string) => useQuery({ queryKey: ["rem", id], queryFn: () => api.remediations(id), refetchInterval: POLL });
export const useDecisions = (id: string) => useQuery({ queryKey: ["decisions", id], queryFn: () => api.decisions(id), refetchInterval: POLL });
export const useExecutions = (id: string) => useQuery({ queryKey: ["executions", id], queryFn: () => api.executions(id), refetchInterval: POLL });
export const useRecovery = (id: string) => useQuery({ queryKey: ["recovery", id], queryFn: () => api.recovery(id), refetchInterval: 10_000 });
export const useEvaluations = () => useQuery({ queryKey: ["evals"], queryFn: api.evaluations });
export const useApiHealth = () => useQuery({ queryKey: ["api-health"], queryFn: api.health, refetchInterval: 30_000 });
/** The server caches this report for 10 s and it runs about 20 real queries, so it is polled slowly. */
export const useTelemetryHealth = () => useQuery({ queryKey: ["telemetry-health"], queryFn: () => api.telemetryHealth(), refetchInterval: 30_000 });
export const useWorkloads = () => useQuery({ queryKey: ["workloads"], queryFn: api.workloads, refetchInterval: 30_000 });

/** Mutation that refreshes every incident-scoped query afterwards. */
export function useIncidentMutation<A>(id: string, fn: (a: A) => Promise<unknown>) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSettled: () => { for (const k of ["incident", "incidents", "investigation", "evidence", "evidence-sources", "evidence-package", "lifecycle", "timeline", "rem", "decisions", "recovery", "follow-up", "executions", "overview"]) qc.invalidateQueries({ queryKey: [k] }); },
  });
}

/* ---------------------------------------------------------------- Admin Control Center */
export const useAdminStatus = () => useQuery({ queryKey: ["admin", "status"], queryFn: api.adminStatus, refetchInterval: 10000 });
export const useAdminScenarios = () => useQuery({ queryKey: ["admin", "scenarios"], queryFn: api.adminScenarios, staleTime: 300000 });
export const useAdminCluster = (enabled = true) => useQuery({ queryKey: ["admin", "cluster"], queryFn: api.adminCluster, refetchInterval: 4000, enabled });
const EXPERIMENT_ACTIVE = new Set(["injecting", "running", "rolling_back", "rollback_failed"]);
/** Polled every 3 s while an experiment is in flight (the live run view needs it), every 15 s otherwise: the Overview and incident
 *  pages only read it for their "recent experiments" lists. */
export const useAdminExperiments = () => useQuery({
  queryKey: ["admin", "experiments"], queryFn: api.adminExperiments,
  refetchInterval: (q) => (q.state.data?.items.some((e) => EXPERIMENT_ACTIVE.has(e.status)) ? 3000 : 15000),
});
export const useAdminAudit = () => useQuery({ queryKey: ["admin", "audit"], queryFn: api.adminAudit, refetchInterval: 8000 });
export function useAdminMutation<A>(fn: (a: A) => Promise<unknown>) {
  const qc = useQueryClient();
  return useMutation({ mutationFn: fn, onSettled: () => qc.invalidateQueries({ queryKey: ["admin"] }) });
}

/** True while the viewport matches a media query. Used to swap a graph for a list on phones, never to hide data. */
export function useMedia(query: string) {
  return useSyncExternalStore(
    (cb) => { const m = window.matchMedia(query); m.addEventListener("change", cb); return () => m.removeEventListener("change", cb); },
    () => window.matchMedia(query).matches,
    () => false,
  );
}

// Live Telemetry Explorer. Polling runs only while "Live" is on (and never in a hidden tab: react-query pauses it).
// keepPreviousData keeps the last real answer on screen while the next one loads, so charts do not flash empty.
const live = (on: boolean, ms: number) => (on ? ms : false as const);
export const useExplorerSummary = (minutes: number, on: boolean) =>
  useQuery({ queryKey: ["ex", "summary", minutes], queryFn: () => api.explorerSummary(minutes), refetchInterval: live(on, 10_000), placeholderData: keepPreviousData });
export const useExplorerMetrics = (service: string, minutes: number, on: boolean) =>
  useQuery({ queryKey: ["ex", "metrics", service, minutes], queryFn: () => api.explorerMetrics(service, minutes), refetchInterval: live(on, 10_000), enabled: !!service, placeholderData: keepPreviousData });
export const useExplorerCompare = (metric: string, on: boolean) =>
  useQuery({ queryKey: ["ex", "compare", metric], queryFn: () => api.explorerCompare(metric), refetchInterval: live(on, 10_000), placeholderData: keepPreviousData });
export const useExplorerLogs = (params: Record<string, string>, on: boolean) =>
  useQuery({ queryKey: ["ex", "logs", params], queryFn: () => api.explorerLogs(params), refetchInterval: live(on, 5_000), placeholderData: keepPreviousData });
export const useExplorerTraces = (params: Record<string, string>, on: boolean) =>
  useQuery({ queryKey: ["ex", "traces", params], queryFn: () => api.explorerTraces(params), refetchInterval: live(on, 10_000), placeholderData: keepPreviousData });
export const useExplorerTrace = (id: string | null) =>
  useQuery({ queryKey: ["ex", "trace", id], queryFn: () => api.explorerTrace(id!), enabled: !!id, retry: false });

/** The current time, refreshed every 30 s, so render code never calls Date.now() itself. */
export function useNow(everyMs = 30_000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), everyMs); return () => clearInterval(t); }, [everyMs]);
  return now;
}
