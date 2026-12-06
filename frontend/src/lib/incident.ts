import type { IncidentSummary, Severity } from "./types";

const RANK: Record<Severity, number> = { critical: 0, high: 1, medium: 2, low: 3 };
export const isActive = (i: IncidentSummary) => i.status !== "resolved" && i.status !== "rejected";

/** The single most useful next step for an engineer, derived only from stored incident state. */
export function nextAction(i: IncidentSummary): string {
  if (i.status === "resolved") return "Resolved";
  if (i.status === "rejected") return "Rejected";
  if (i.recovery_status === "monitoring") return "Verifying recovery";
  if (i.status === "awaiting_review") return "Review the diagnosis";
  if (i.status === "investigating") return "Investigation running";
  return "Start an investigation";
}

export const bySeverityThenRecent = (a: IncidentSummary, b: IncidentSummary) =>
  RANK[a.severity] - RANK[b.severity] || new Date(b.last_updated_at).getTime() - new Date(a.last_updated_at).getTime();

export const SEV_BAR: Record<Severity, string> = { critical: "bg-crit", high: "bg-warn", medium: "bg-accent", low: "bg-line-strong" };
