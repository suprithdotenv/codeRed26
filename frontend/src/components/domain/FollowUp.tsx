"use client";
import { Check, CircleDashed, Loader2, Search } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { useRef } from "react";
import { Card, Notice } from "@/components/ui/primitives";
import { SOURCE_LABEL } from "@/lib/graph";
import { api } from "@/lib/api";
import { useFollowUp, useIncidentMutation } from "@/lib/hooks";
import type { InvestigationView } from "@/lib/types";
const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Animated "…" for work that is really happening. It is shown only while the backend says a step is running; it never fakes a delay. */
export function Ellipsis() {
  return <span aria-hidden className="inline-flex w-5 justify-start" data-testid="ellipsis"><span className="animate-pulse">.</span><span className="animate-pulse [animation-delay:200ms]">.</span><span className="animate-pulse [animation-delay:400ms]">.</span></span>;
}

function what(p: { source: string; metric?: string | null; contains?: string | null; errors_only?: boolean | null }) {
  if (p.source === "prometheus") return `Prometheus metric ${p.metric ?? ""}`;
  if (p.source === "loki") return p.contains ? `Loki logs containing “${p.contains}”` : "Loki logs (error-like lines)";
  if (p.source === "jaeger") return p.errors_only ? "Jaeger traces with errors" : "Jaeger traces";
  return "Kubernetes events";
}

/** Gemini's questions, the evidence it wants and why, the action that fetches it, and every earlier round. Nothing is shown as fetched until the backend says so. */
export function FollowUpPanel({ id, inv }: { id: string; inv: InvestigationView }) {
  const fu = useFollowUp(id);
  const qc = useQueryClient();
  const m = useIncidentMutation(id, () => api.runFollowUp(id));
  const sent = useRef(false);                       // a synchronous guard: two clicks in one frame must not send two requests
  const hold = useIncidentMutation(id, (a: "defer" | "stop" | "resume") => api.investigationHold(id, a));
  const running = !!inv.in_progress || m.isPending;
  const f = fu.data;
  const rounds = inv.rounds.filter((r) => r.status === "completed");
  if (!f) return null;
  const used = f.rounds_used;
  return (
    <div data-testid="follow-up"><Card className="p-5">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <h3 className="text-[15px] font-semibold">Follow-up investigation</h3>
        <span className="rounded-full border border-line px-2.5 py-0.5 text-[12.5px] font-medium" data-testid="round-indicator">Round {used} of {f.max_rounds}</span>
      </div>

      {rounds.length > 1 || rounds.some((r) => r.evidence_requests.length > 0) ? (
        <ol className="mt-4 space-y-3" data-testid="round-history">
          {rounds.map((r) => (
            <li key={r.round} className="rounded-lg border border-line p-3.5 text-[13.5px]" data-testid="round-item" data-round={r.round}>
              <div className="flex flex-wrap items-center gap-2"><b className="font-semibold">Round {r.round}</b>
                <span className="text-dim">{r.hypotheses[0] ? `Gemini’s view: ${r.hypotheses[0].cause} (${r.hypotheses[0].confidence})` : "no hypothesis"}</span></div>
              {r.evidence_requests.length > 0 && (
                <ul className="mt-2 space-y-1.5">
                  {r.evidence_requests.map((q, i) => {
                    const rq = q.request as { source?: string; service?: string; reason?: string };
                    return (
                      <li key={i} className="flex gap-2 text-muted">
                        {q.executed ? <Check className="mt-0.5 size-4 shrink-0 text-ok" /> : <CircleDashed className="mt-0.5 size-4 shrink-0 text-dim" />}
                        <span><b className="font-medium text-fg">{SOURCE_LABEL[rq.source as keyof typeof SOURCE_LABEL]?.short ?? rq.source} · {rq.service}</b> — {rq.reason}
                          {" "}{q.executed
                            ? <span className="text-ok">Retrieved {q.records ?? 0} record(s){q.evidence_ids?.length ? <>: <span className="id">{q.evidence_ids.join(", ")}</span></> : ""}.</span>
                            : q.accepted ? <span className="text-dim">Not fetched yet.</span> : <span className="text-warn">Refused by the backend: {q.reason}.</span>}</span>
                      </li>
                    );
                  })}
                </ul>
              )}
            </li>
          ))}
        </ol>
      ) : null}

      {running ? (
        <div role="status" aria-live="polite" className="mt-4 flex items-center gap-2 rounded-lg bg-ai-soft/60 px-3.5 py-3 text-[14px]" data-testid="follow-up-running">
          <Loader2 className="size-4 animate-spin text-ai" /><span>Gemini is investigating<Ellipsis /> fetching the evidence, then asking Gemini to refine its hypothesis.</span>
        </div>
      ) : f.can_continue ? (
        <div className="mt-4" data-testid="follow-up-request">
          <div className="text-[12.5px] font-semibold uppercase tracking-wide text-dim">Additional evidence requested by Gemini</div>
          <ul className="mt-2 space-y-2">
            {f.pending.map((p, i) => (
              <li key={i} className="rounded-lg bg-tint px-3.5 py-2.5 text-[13.5px]" data-testid="pending-request">
                <b className="font-semibold">{what(p)}</b> <span className="text-dim">· {p.service}</span>
                <div className="mt-0.5 text-muted">Why: {p.reason}</div>
              </li>
            ))}
          </ul>
          <button className="btn btn-primary mt-3" disabled={m.isPending} data-testid="fetch-followup"
            onClick={() => { if (sent.current) return; sent.current = true; qc.setQueryData<InvestigationView>(["investigation", id], (p) => (p ? { ...p, in_progress: true } : p)); m.mutate(undefined, { onError: () => qc.invalidateQueries({ queryKey: ["investigation", id] }), onSettled: () => { sent.current = false; } }); }}>
            <Search className="size-4" />Fetch requested evidence and continue investigation
          </button>
          <p className="t-meta mt-1.5">Read-only queries. The next round is {used + 1} of {f.max_rounds}.</p>
        </div>
      ) : f.can_retry ? (
        <div className="mt-4" data-testid="follow-up-retry">
          <Notice tone="warn"><span className="text-[13px]">{f.blocked_reason}</span></Notice>
          <button className="btn btn-primary mt-3" disabled={m.isPending} data-testid="retry-followup" onClick={() => m.mutate()}>Retry Gemini’s answer</button>
        </div>
      ) : (
        <p className="mt-4 text-[13.5px] text-muted" data-testid="follow-up-closed">No further evidence will be fetched: {f.blocked_reason ?? "nothing is pending"}.</p>
      )}
      {!running && f.rounds_used > 0 && (f.can_continue || f.hold) && (
        <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-line pt-3" data-testid="follow-up-hold">
          {f.hold ? <button className="btn btn-secondary btn-sm" disabled={hold.isPending} onClick={() => hold.mutate("resume")} data-testid="hold-resume">Resume investigation</button>
            : <><button className="btn btn-secondary btn-sm" disabled={hold.isPending} onClick={() => hold.mutate("defer")} data-testid="hold-defer">Defer</button>
              <button className="btn btn-secondary btn-sm" disabled={hold.isPending} onClick={() => hold.mutate("stop")} data-testid="hold-stop">Stop investigation</button></>}
          {f.hold && <span className="t-meta">{f.hold === "deferred" ? "Deferred: nothing will be fetched until you resume." : "Stopped by you. Earlier rounds are kept; resume to continue."}</span>}
        </div>
      )}
      {hold.error && <p role="alert" className="mt-2 text-[13px] text-crit">{errMsg(hold.error)}</p>}
      {f.rejected.length > 0 && !running && <Notice tone="warn"><span className="text-[13px]">{f.rejected.length} of Gemini’s requests were refused by the backend (outside the incident’s scope, source or catalog), for example: {f.rejected[0].reason}.</span></Notice>}
      {m.error && <p role="alert" className="mt-3 text-[13px] text-crit" data-testid="follow-up-error">{errMsg(m.error)} <button className="underline" onClick={() => m.mutate()}>Retry</button></p>}
    </Card></div>
  );
}
