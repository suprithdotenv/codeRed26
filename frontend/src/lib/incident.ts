import type { IncidentSummary, Severity } from "./types";

const RANK: Record<Severity, number> = { critical: 0, high: 1, medium: 2, low: 3 };
export const isActive = (i: IncidentSummary) => i.status !== "resolved" && i.status !== "rejected";
/** Open and alerting now. A live incident is what makes a service failing or degraded. */
export const isLive = (i: IncidentSummary) => i.activity === "live";
/** Open but not alerting: the service has recovered (or the fault is no longer re-observed) and an engineer has not closed it. */
export const isQuiet = (i: IncidentSummary) => i.activity === "quiet";
export const ACTIVITY_WORD = { live: "Live", quiet: "Quiet", closed: "Closed" } as const;
export const ACTIVITY_HINT = {
  live: "Still alerting now.",
  quiet: "No recent alert: the service is no longer failing, but the incident is still open until an engineer closes it.",
  closed: "Resolved or rejected.",
} as const;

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
/** Live incidents first (they need attention now), then by severity and recency. */
export const liveThenSeverity = (a: IncidentSummary, b: IncidentSummary) => Number(isLive(b)) - Number(isLive(a)) || bySeverityThenRecent(a, b);

export const SEV_BAR: Record<Severity, string> = { critical: "bg-crit", high: "bg-warn", medium: "bg-accent", low: "bg-line-strong" };
