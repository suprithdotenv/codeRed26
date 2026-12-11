"use client";
import { AlertTriangle, Check, CircleDashed, Loader2, Minus, PauseCircle, X } from "lucide-react";
import { useMemo } from "react";
import { DependencyFacts, DependencyMap, type MapRole } from "@/components/command/DependencyMap";
import { Skeleton } from "@/components/ui/primitives";
import { ResolveIncident } from "./ResolveIncident";
import { rolesFromInvestigation } from "@/lib/graph";
import { isActive } from "@/lib/incident";
import { useEdgeCheck, useEvidenceSources, useFollowUp, useRecovery, useRemediations, useTopology } from "@/lib/hooks";
import type { IncidentDetail, InvestigationView } from "@/lib/types";
import { ago, cn } from "@/lib/utils";

export type CaseState = "done" | "current" | "pending" | "failed" | "blocked" | "skipped";
export interface CaseStage { id: string; label: string; state: CaseState; note: string; caveat?: boolean }

/** The six stages of a case. Every state and every sentence comes from something the backend reports; none is a timer or a guess.
 *  Investigation, decision, application and recovery are separate stages on purpose: a recommendation being approved does not mean it was applied,
 *  and healthy telemetry does not mean TRACE (or anyone) applied it. */
export function caseStages(i: IncidentDetail, iv: InvestigationView | undefined, d: {
  records: number; sourcesWithData: number; sourcesFailed: string[]; rem: { status: string; source: string; id: number }[]; recovery: { status: string; healthy: number; required: number };
  followUp: { pending: number; used: number; max: number; hold: string | null | undefined; canContinue: boolean };
}): CaseStage[] {
  const out: CaseStage[] = [];
  const active = isActive(i);
  out.push({ id: "detected", label: "Detected", state: "done", note: `${i.alert_count} alert${i.alert_count === 1 ? "" : "s"}, the first ${ago(i.first_detected_at)}` });

  const evDone = d.records > 0;
  out.push({ id: "evidence", label: "Evidence", state: evDone ? "done" : active ? "current" : "pending",
    note: evDone ? `${d.records} records from ${d.sourcesWithData} of 4 sources${d.sourcesFailed.length ? `; ${d.sourcesFailed.join(", ")} could not be collected` : ""}`
      : d.sourcesFailed.length ? `${d.sourcesFailed.join(", ")} could not be collected` : "Not collected yet", caveat: evDone && d.sourcesFailed.length > 0 });

  const st = iv?.status ?? "not_started";
  let inv: CaseStage;
  if (d.followUp.hold) inv = { id: "investigation", label: "Gemini investigation", state: "blocked", note: `${d.followUp.hold === "stopped" ? "Stopped" : "Deferred"} by the engineer after round ${d.followUp.used} of ${d.followUp.max}` };
  else if (st === "running") inv = { id: "investigation", label: "Gemini investigation", state: "current", note: `Round ${d.followUp.used + 1} of ${d.followUp.max} is running` };
  else if (st === "unavailable") inv = { id: "investigation", label: "Gemini investigation", state: "failed", note: iv?.rounds[iv.rounds.length - 1]?.error ?? "The investigation could not run" };
  else if (st === "completed" && d.followUp.pending > 0) inv = { id: "investigation", label: "Gemini investigation", state: "current", note: `Round ${d.followUp.used} of ${d.followUp.max} done; Gemini is asking for more evidence` };
  else if (st === "completed") inv = { id: "investigation", label: "Gemini investigation", state: "done", note: `${d.followUp.used} round${d.followUp.used === 1 ? "" : "s"} of ${d.followUp.max} complete` };
  else inv = { id: "investigation", label: "Gemini investigation", state: evDone && active ? "current" : "pending", note: evDone ? "Waiting for you to choose the evidence and start it" : "Starts once evidence is collected" };
  out.push(inv);

  const rem = d.rem.filter((r) => r.status !== "blocked");
  const approved = rem.find((r) => r.status === "approved" || r.status === "applied");
  const rejected = !approved && rem.length > 0 && rem.every((r) => r.status === "rejected");
  const open = rem.find((r) => r.status === "proposed");
  const diagnosed = i.engineer_decision === "confirm" || i.engineer_decision === "correct";
  let dec: CaseStage;
  if (st !== "completed") dec = { id: "decision", label: "Engineer decision", state: "pending", note: "Waits for the investigation" };
  else if (approved) dec = { id: "decision", label: "Engineer decision", state: "done", note: "You approved the recommendation. Approval is a record, not an action" };
  else if (rejected) dec = { id: "decision", label: "Engineer decision", state: "done", note: "You rejected the recommendation" };
  else if (!i.engineer_decision) dec = { id: "decision", label: "Engineer decision", state: "current", note: "Confirm, correct or reject the diagnosis" };
  else if (i.engineer_decision === "reject") dec = { id: "decision", label: "Engineer decision", state: "done", note: "You rejected the diagnosis" };
  else if (open) dec = { id: "decision", label: "Engineer decision", state: "current", note: "Approve, reject or defer the recommendation" };
  else dec = { id: "decision", label: "Engineer decision", state: diagnosed ? "done" : "current", note: diagnosed ? "Diagnosis reviewed; no recommendation to decide on" : "Review the diagnosis" };
  out.push(dec);

  const applied = rem.find((r) => r.status === "applied");
  out.push(applied ? { id: "applied", label: "Applied", state: "done", note: "You recorded that you applied it. TRACE did not run it and cannot see it" }
    : approved ? { id: "applied", label: "Applied", state: "current", note: "Approved, not applied. Apply it yourself, then mark it applied" }
      : rejected || i.engineer_decision === "reject" ? { id: "applied", label: "Applied", state: "skipped", note: "Nothing to apply" }
        : { id: "applied", label: "Applied", state: "pending", note: "Nothing has been applied" });

  const rec = d.recovery;
  out.push(rec.status === "recovered"
    ? { id: "recovery", label: "Recovery verified", state: "done", caveat: !applied,
      note: applied ? `Telemetry stayed healthy for ${rec.healthy} checks after your change` : "Telemetry is healthy, but no applied change was recorded in TRACE, so this is not credited to a fix" }
    : rec.status === "monitoring" ? { id: "recovery", label: "Recovery verified", state: "current", note: `${rec.healthy} of ${rec.required} healthy checks so far${applied ? "" : "; no applied change has been recorded"}` }
      : { id: "recovery", label: "Recovery verified", state: "pending", note: "Needs consecutive healthy telemetry checks" });
  const resolved = i.status === "resolved";
  out.push(resolved ? { id: "resolved", label: "Resolved", state: "done", note: i.resolution_note ? `Closed by an engineer: ${i.resolution_note}` : "Closed" }
    : rec.status === "recovered" ? { id: "resolved", label: "Resolved", state: "current", note: "Recovery is verified. Closing the incident is your decision" }
      : { id: "resolved", label: "Resolved", state: "pending", note: "An engineer closes the incident once recovery is verified" });
  return out;
}

const DOT: Record<CaseState, string> = {
  done: "bg-ok-bright text-white", current: "bg-accent text-white ring-4 ring-accent/15", pending: "bg-tint text-dim ring-1 ring-line",
  failed: "bg-crit text-white", blocked: "bg-warn-bright text-white", skipped: "bg-tint text-dim ring-1 ring-line",
};
const WORD: Record<CaseState, string> = { done: "Complete", current: "Now", pending: "Pending", failed: "Failed", blocked: "On hold", skipped: "Not needed" };

export function CaseRail({ stages }: { stages: CaseStage[] }) {
  const now = stages.find((s) => s.state === "current" || s.state === "failed" || s.state === "blocked");
  return (
    <div data-testid="case-rail">
      <h2 className="text-[12px] font-semibold uppercase tracking-[0.08em] text-dim">Where this case stands</h2>
      <p className="mt-1 text-[14px] font-medium" data-testid="case-next">{now ? <>{now.label}: <span className="font-normal text-muted">{now.note}</span></> : "No step is waiting on anyone."}</p>
      <ol className="mt-4" aria-label="Case progress">
        {stages.map((s, n) => {
          const Icon = s.state === "done" ? (s.caveat ? Minus : Check) : s.state === "current" ? Loader2 : s.state === "failed" ? X : s.state === "blocked" ? PauseCircle : s.state === "skipped" ? Minus : CircleDashed;
          return (
            <li key={s.id} className="relative flex gap-3 pb-4 last:pb-0" data-testid="case-stage" data-stage={s.id} data-state={s.state} data-caveat={s.caveat ? "true" : "false"} aria-current={s.state === "current" ? "step" : undefined}>
              {n < stages.length - 1 && <span aria-hidden className={cn("absolute left-[13px] top-7 h-[calc(100%-20px)] w-px", s.state === "done" ? "bg-ok-bright/50" : "bg-line")} />}
              <span className={cn("relative z-[1] grid size-7 shrink-0 place-items-center rounded-full", DOT[s.state], s.caveat && "bg-warn-bright")}>
                <Icon className={cn("size-3.5", s.state === "current" && "animate-spin motion-reduce:animate-none")} strokeWidth={2.6} />
              </span>
              <div className="min-w-0 leading-snug">
                <div className="flex flex-wrap items-center gap-x-2">
                  <span className={cn("text-[13px] font-semibold uppercase tracking-wide", s.state === "pending" || s.state === "skipped" ? "text-dim" : "text-fg")}>{s.label}</span>
                  <span className={cn("rounded-full px-1.5 py-px text-[10.5px] font-semibold uppercase tracking-wide", s.state === "current" ? "bg-accent-soft text-accent" : s.state === "failed" ? "bg-crit-soft text-crit" : s.state === "blocked" || s.caveat ? "bg-warn-soft text-warn" : "bg-tint text-dim")}>{s.caveat && s.state === "done" ? (s.id === "recovery" ? "Healthy, not credited" : "Partial") : WORD[s.state]}</span>
                </div>
                <p className="mt-0.5 text-[13px] text-muted">{s.note}</p>
              </div>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

/** The case's two permanent fixtures: where it stands, and the one dependency map. The map is mounted once for the whole case, so it is the same map before,
 *  during and after the investigation: only node styling changes (a pulse before it starts, cause marks after a validated result, a ring on a service picked
 *  in the report). Layout, zoom and pan are never touched. */
export function CaseBand({ i, iv, focus }: { i: IncidentDetail; iv: InvestigationView | undefined; focus: string | null }) {
  const topo = useTopology(); const edge = useEdgeCheck();
  const src = useEvidenceSources(i.id); const rem = useRemediations(i.id); const rec = useRecovery(i.id); const fu = useFollowUp(i.id);
  const ids = useMemo(() => new Set((topo.data?.nodes ?? []).map((n) => n.id)), [topo.data]);
  const mr = useMemo(() => rolesFromInvestigation(iv, ids, i.id), [iv, ids, i.id]);
  const roles = useMemo(() => { const r: Record<string, MapRole> = {}; if (mr.origin) r[mr.origin] = "origin"; for (const a of mr.affected) r[a] = "affected"; return r; }, [mr]);
  const observed = useMemo(() => Object.fromEntries((edge.data?.edges ?? []).map((e) => [`${e.source}->${e.target}`, e.observed])), [edge.data]);
  const needs = i.needs_investigation && iv?.status === "not_started";
  const sources = src.data?.sources ?? [];
  const last = rec.data?.history[rec.data.history.length - 1];
  const stages = caseStages(i, iv, {
    records: sources.reduce((a, s) => a + s.records, 0), sourcesWithData: sources.filter((s) => s.records > 0).length,
    sourcesFailed: sources.filter((s) => s.state === "error").map((s) => s.title.split(" ")[0]),
    rem: (rem.data ?? []).map((r) => ({ status: r.status, source: r.source, id: r.id })),
    recovery: { status: i.recovery_status, healthy: last?.consecutive_healthy ?? 0, required: rec.data?.required ?? 3 },
    followUp: { pending: fu.data?.pending.length ?? 0, used: fu.data?.rounds_used ?? (iv?.rounds.filter((r) => r.status === "completed").length ?? 0), max: fu.data?.max_rounds ?? 3, hold: fu.data?.hold, canContinue: !!fu.data?.can_continue },
  });
  return (
    <section aria-label="Case overview" className="mb-5 grid gap-4 xl:grid-cols-[minmax(0,340px)_minmax(0,1fr)]" data-testid="case-band">
      <div className="card p-5"><CaseRail stages={stages} />
        {i.recovery_status === "recovered" && isActive(i) && <div className="mt-4 border-t border-line pt-4"><ResolveIncident id={i.id} className="btn btn-primary w-full justify-center" /></div>}</div>
      <div className="card min-w-0 p-5">
        <div className="mb-3 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
          <h2 className="text-[15px] font-semibold">Dependency map</h2>
          <p className="t-meta" data-testid="case-map-note">{needs ? "Services with an alert of their own pulse until the investigation starts. That marks an incident to investigate, not a cause." : "The same map throughout the case. Only highlighting changes, never the layout."}</p>
        </div>
        {!topo.data ? <Skeleton className="h-[360px]" /> : <DependencyMap topology={topo.data} roles={roles} observed={observed} flowing={iv?.status === "completed" && !!mr.origin && i.activity === "live"} investigated={mr.phase === "completed"}
          hrefFor={(id) => `/services/${id}?i=${i.id}`} attention={needs ? i.alerting_services : []} focus={focus} height={360} confirmedOrigin={i.engineer_decision === "confirm" ? mr.origin : null} />}
        {topo.data && <details className="mt-3"><summary className="cursor-pointer text-[13px] font-medium text-accent">What the map shows</summary>
          <div className="mt-3"><DependencyFacts topology={topo.data} roles={roles} edgeCheck={edge.data} state={mr} incidentId={i.id} quiet={false} pastIncident={null} /></div></details>}
        {mr.phase === "failed" && <p className="mt-2 flex items-center gap-1.5 text-[13px] text-warn"><AlertTriangle className="size-3.5" />The investigation did not complete, so no cause is drawn.</p>}
      </div>
    </section>
  );
}
