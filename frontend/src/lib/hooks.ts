"use client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useSyncExternalStore } from "react";
import { api } from "./api";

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
export const useTimeline = (id: string | null) => useQuery({ queryKey: ["timeline", id], queryFn: () => api.timeline(id!), enabled: !!id, refetchInterval: POLL });
export const useInvestigation = (id: string) =>
  useQuery({ queryKey: ["investigation", id], queryFn: () => api.investigation(id), enabled: !!id, refetchInterval: (q) => (q.state.data?.status === "running" ? 2000 : POLL) });
export const useRemediations = (id: string) => useQuery({ queryKey: ["rem", id], queryFn: () => api.remediations(id), refetchInterval: POLL });
export const useDecisions = (id: string) => useQuery({ queryKey: ["decisions", id], queryFn: () => api.decisions(id), refetchInterval: POLL });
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
    onSettled: () => { for (const k of ["incident", "incidents", "investigation", "evidence", "timeline", "rem", "decisions", "recovery", "overview"]) qc.invalidateQueries({ queryKey: [k] }); },
  });
}

/* ---------------------------------------------------------------- Admin Control Center */
export const useAdminStatus = () => useQuery({ queryKey: ["admin", "status"], queryFn: api.adminStatus, refetchInterval: 10000 });
export const useAdminScenarios = () => useQuery({ queryKey: ["admin", "scenarios"], queryFn: api.adminScenarios, staleTime: 300000 });
export const useAdminCluster = (enabled = true) => useQuery({ queryKey: ["admin", "cluster"], queryFn: api.adminCluster, refetchInterval: 4000, enabled });
export const useAdminExperiments = () => useQuery({ queryKey: ["admin", "experiments"], queryFn: api.adminExperiments, refetchInterval: 3000 });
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
