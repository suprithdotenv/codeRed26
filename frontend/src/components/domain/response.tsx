"use client";
import { CalendarClock, Check, CheckCircle2, Play, RotateCcw, Terminal, Loader2, Pencil, FilePlus2, Wrench, X, XCircle } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ResolveIncident } from "./ResolveIncident";
import { Notice, Problem, Skeleton, Status, Tag, type Tone } from "@/components/ui/primitives";
import { api, ApiError } from "@/lib/api";
import { Dialog } from "@/components/ui/Dialog";
import { ManualRequest } from "./FollowUp";
import { classify, compare, rollback as rollbackOf, target } from "@/lib/remediation";
import { useDecisions, useExecutions, useFollowUp, useIncident, useIncidentMutation, useInvestigation, useRecovery } from "@/lib/hooks";
import type { Decision, RecoveryView, Remediation } from "@/lib/types";
import { cn, fmtNum, fmtTime } from "@/lib/utils";

const errMsg = (e: unknown) => (e instanceof ApiError ? e.message : e instanceof Error ? e.message : String(e));
const DECISION_WORD: Record<string, string> = { confirm: "You confirmed the diagnosis", correct: "You corrected the diagnosis", reject: "You rejected the diagnosis" };

/* ------------------------------------------------------------------ the engineer's call */
export function DecisionPanel({ id, current, decisions, hasDiagnosis }: { id: string; current: string | null; decisions?: Decision[]; hasDiagnosis: boolean }) {
  const [note, setNote] = useState("");
  const [cause, setCause] = useState("");
  const [correcting, setCorrecting] = useState(false);
  const m = useIncidentMutation(id, (b: { decision: string; note?: string; corrected_cause?: string }) => api.decide(id, b));
  const send = (decision: string) => m.mutate({ decision, note: note || undefined, corrected_cause: decision === "correct" ? cause : undefined }, { onSuccess: () => { setNote(""); setCorrecting(false); } });
  return (
    <div className="max-w-xl">
      <p className="text-[14px] text-muted">{hasDiagnosis ? "Read the diagnosis and the evidence behind it, then record your decision. It is saved and auditable." : "There is no AI diagnosis, but you can still record your own assessment."}</p>
      <label className="mt-4 block"><span className="field-label">Note (optional)</span><textarea aria-label="Decision note" className="input" rows={2} value={note} onChange={(e) => setNote(e.target.value)} /></label>
      {correcting && <label className="mt-3 block"><span className="field-label">What is the real cause?</span><input aria-label="Corrected cause" className="input" value={cause} onChange={(e) => setCause(e.target.value)} placeholder="Required for a correction" /></label>}
      <div className="mt-4 flex flex-wrap gap-2">
        <button disabled={m.isPending} onClick={() => send("confirm")} className="btn btn-primary"><Check className="size-4" />Confirm diagnosis</button>
        <button disabled={m.isPending || (correcting && !cause.trim())} onClick={() => (correcting ? send("correct") : setCorrecting(true))} className="btn btn-secondary"><Pencil className="size-4" />{correcting ? "Submit correction" : "Correct it"}</button>
        <button disabled={m.isPending} onClick={() => send("reject")} className="btn btn-danger-quiet"><X className="size-4" />Reject</button>
      </div>
      {m.error && <p role="alert" className="mt-2 text-[13px] text-crit">{errMsg(m.error)}</p>}
      <p className="mt-5 text-[14px]">{current ? <><span className="font-medium">{DECISION_WORD[current] ?? current}.</span></> : <span className="text-dim">No decision recorded yet.</span>}</p>
      {!!decisions?.length && (
        <ul className="mt-3 space-y-1.5 border-t border-line pt-3">{decisions.map((d) => (
          <li key={d.id} className="text-[13px] text-muted"><span className="num text-dim">{fmtTime(d.created_at)}</span> {DECISION_WORD[d.decision] ?? d.decision}{d.corrected_cause ? `: ${d.corrected_cause}` : ""}{d.note ? `. ${d.note}` : ""}</li>))}</ul>
      )}
    </div>
  );
}

/** Every recorded decision on a recommendation: who, what, when, why, which recommendation, and the state it left that recommendation in. */
function DecisionHistory({ items, decisions }: { items: Remediation[]; decisions: Decision[] }) {
  const rows = decisions.filter((d) => d.kind === "remediation");
  if (!rows.length) return null;
  const STATE: Record<string, string> = { approve: "Approved, not applied", reject: "Rejected", defer: "Still open (deferred)", more_evidence: "Still open (more evidence requested)", applied: "Applied by engineer (not run by TRACE)", block: "Blocked" };
  return (
    <section aria-label="Decision history" data-testid="decision-history" className="rounded-card border border-line bg-surface p-5">
      <h3 className="text-[15px] font-semibold">Decision history</h3>
      <div className="mt-3 overflow-x-auto"><table className="tbl min-w-[640px]">
        <thead><tr><th>When (UTC)</th><th>Who</th><th>Decision</th><th>Recommendation</th><th>State after</th><th>Reason</th></tr></thead>
        <tbody>{rows.slice().reverse().map((d) => {
          const n = items.findIndex((r) => r.id === d.remediation_id);
          return <tr key={d.id} data-testid="decision-row"><td className="num whitespace-nowrap text-muted">{fmtTime(d.created_at, true)}</td><td>{d.actor}</td>
            <td className="font-medium capitalize">{d.decision.replace(/_/g, " ")}</td>
            <td>{d.remediation_id ? <>#{d.remediation_id}{n >= 0 && items.length > 1 ? <span className="t-meta"> (version {n + 1} of {items.length})</span> : null}</> : <span className="text-dim">not recorded</span>}</td>
            <td>{STATE[d.decision] ?? d.decision}</td><td className="text-muted [overflow-wrap:anywhere]">{d.note || <span className="text-dim">none given</span>}</td></tr>;
        })}</tbody></table></div>
    </section>
  );
}

/* ------------------------------------------------------------------ remediation */
type RemDecision = "approve" | "reject" | "defer" | "more_evidence" | "applied";

function Stage({ label, state, note }: { label: string; state: "done" | "now" | "todo" | "off" | "bad"; note?: string }) {
  return (
    <li className={cn("flex-1 rounded-lg border px-3 py-2 text-[12.5px]", state === "done" ? "border-ok/30 bg-ok-soft" : state === "now" ? "border-accent/40 bg-accent-soft" : state === "bad" ? "border-crit/30 bg-crit-soft" : "border-line text-dim")} data-state={state}>
      <div className="font-semibold">{label}</div>{note && <div className="text-[12px] text-muted">{note}</div>}
    </li>
  );
}

/** The separate, explicit step after approval: TRACE applies exactly what was approved, through the allowlisted adapter, and shows what it did.
 *  It reports "the API accepted the change". It never reports recovery: that comes from telemetry, below. */
function ExecutionPanel({ id, r }: { id: string; r: Remediation }) {
  const ex = useExecutions(id);
  const [dlg, setDlg] = useState<null | "run" | "back">(null);
  const run = useIncidentMutation(id, () => api.executeRemediation(id, r.id));
  const back = useIncidentMutation(id, (eid: number) => api.rollbackExecution(id, eid));
  const d = ex.data; const mine = (d?.items ?? []).filter((e) => e.remediation_id === r.id); const last = mine[mine.length - 1];
  const tg = target(r); const done = last?.status === "executed";
  const step = (x: { t: string; msg: string }) => <li key={x.t + x.msg} className="flex gap-2"><span className="num shrink-0 text-dim">{fmtTime(x.t, true)}</span><span className="[overflow-wrap:anywhere]">{x.msg}</span></li>;
  return (
    <section className="mt-5 rounded-xl border-2 border-line p-4" aria-label="Remediation execution" data-testid="exec-panel" data-state={last?.status ?? (r.status === "applied" ? "attested" : "ready")}>
      <h4 className="flex items-center gap-2 text-[15px] font-semibold"><Terminal className="size-4 text-accent" aria-hidden />Remediation execution</h4>
      <dl className="mt-3 grid gap-x-8 gap-y-2 text-[13.5px] sm:grid-cols-2">
        <div><dt className="field-label">Approved action</dt><dd>{r.action}</dd></div>
        <div><dt className="field-label">Target</dt><dd>{d?.namespace ?? "…"} / <b className="font-medium">{tg.resource ?? "—"}</b></dd></div>
        <div className="sm:col-span-2"><dt className="field-label">Exact operation</dt><dd className="id break-all">{r.command ?? "none"}</dd></div>
        <div><dt className="field-label">Status</dt><dd className="font-medium" data-testid="exec-status">{!last ? (r.status === "applied" ? "Recorded as applied by an engineer (not run by TRACE)" : "Approved, not executed") : last.status === "executed" ? "Executed: the API accepted the change" : last.status === "preflight_failed" ? "Not executed: preflight failed" : last.status === "rolled_back" ? "Executed, then rolled back" : "Execution failed"}</dd></div>
        {last && <div><dt className="field-label">Time</dt><dd className="num">{fmtTime(last.started_at, true)} UTC</dd></div>}
      </dl>
      {!d?.enabled && r.status === "approved" && <p className="mt-3 rounded-lg bg-tint px-3.5 py-2.5 text-[13px]" data-testid="exec-disabled"><b className="font-medium">Execution is disabled on this server.</b> Nothing will be changed by TRACE. Apply the command yourself and record it below, or enable it with <span className="id">TRACE_EXECUTION_ENABLED=true</span> and the write proxy.</p>}
      {last && last.preflight.length > 0 && <details className="mt-3 text-[13px]" open={last.status === "preflight_failed"} data-testid="exec-preflight"><summary className="cursor-pointer font-medium">Preflight ({last.preflight.filter((c) => c.pass).length} of {last.preflight.length} passed)</summary>
        <ul className="mt-2 space-y-1">{last.preflight.map((c) => <li key={c.check} className="text-muted"><span className={c.pass ? "text-ok" : "text-crit"}>{c.pass ? "✓" : "✗"}</span> {c.check}: {c.detail}</li>)}</ul></details>}
      {last && last.log.length > 0 && <div className="mt-3" data-testid="exec-output"><div className="field-label">Output</div><ul className="mt-1 space-y-0.5 rounded-lg bg-tint px-3 py-2 font-mono text-[12px]">{last.log.map(step)}</ul></div>}
      {done && d?.workload && <p className="mt-3 text-[13.5px]" data-testid="exec-workload">Workload now: <b className="font-medium">{d.workload.ready} of {d.workload.desired ?? "?"}</b> pods ready, {d.workload.updated} updated{d.workload.generation_observed ? "" : " (rollout still being observed)"}. <span className="text-muted">Pod readiness is not recovery; recovery needs consecutive healthy telemetry checks.</span></p>}
      {run.error && <p role="alert" className="mt-3 text-[13px] text-crit" data-testid="exec-error">{errMsg(run.error)}</p>}
      {back.error && <p role="alert" className="mt-3 text-[13px] text-crit">{errMsg(back.error)}</p>}
      <div className="mt-4 flex flex-wrap gap-2">
        {r.status === "approved" && <button className="btn btn-primary" disabled={!d?.enabled || run.isPending} onClick={() => setDlg("run")} data-testid="exec-run"><Play className="size-4" />Execute approved remediation</button>}
        {done && last.reversible && <button className="btn btn-secondary" disabled={back.isPending} onClick={() => setDlg("back")} data-testid="exec-rollback"><RotateCcw className="size-4" />Roll back</button>}
      </div>
      <Dialog open={dlg === "run"} onClose={() => setDlg(null)} title="Execute this change now?" testId="exec-confirm">
        <p className="text-[13.5px]">TRACE will apply <b>exactly</b> the approved operation to <b>{tg.resource ?? "the target"}</b> in namespace <b>{d?.namespace}</b>, through its least-privilege write identity:</p>
        <pre className="id mt-2 overflow-x-auto rounded bg-tint px-3 py-2 text-[12.5px]">{r.command}</pre>
        <p className="mt-3 text-[13px]">Preflight runs first and the change is refused if anything about it differs from what you approved. This changes a live workload. Afterwards TRACE shows what happened, then verifies recovery from telemetry; it does not assume the fix worked.</p>
        <div className="mt-4 flex justify-end gap-2"><button className="btn btn-secondary" onClick={() => setDlg(null)}>Cancel</button>
          <button className="btn btn-primary" disabled={run.isPending} onClick={() => run.mutate(undefined, { onSettled: () => setDlg(null) })} data-testid="exec-confirm-run">{run.isPending ? "Executing…" : "Execute"}</button></div>
      </Dialog>
      <Dialog open={dlg === "back"} onClose={() => setDlg(null)} title="Roll this change back?" testId="exec-rollback-dialog">
        <p className="text-[13.5px]">TRACE will restore the values it recorded before the change. This is another change to a live workload.</p>
        <div className="mt-4 flex justify-end gap-2"><button className="btn btn-secondary" onClick={() => setDlg(null)}>Cancel</button>
          <button className="btn btn-primary" disabled={back.isPending} onClick={() => last && back.mutate(last.id, { onSettled: () => setDlg(null) })} data-testid="exec-rollback-confirm">Roll back</button></div>
      </Dialog>
    </section>
  );
}

function RemediationCard({ id, r, decided, recovery, decisions }: { id: string; r: Remediation; decided: boolean; recovery?: string; decisions: Decision[] }) {
  const [dlg, setDlg] = useState<null | "approve" | "reject" | "more" | "applied">(null);
  const [note, setNote] = useState("");
  const { data: fu } = useFollowUp(id);
  const decide = useIncidentMutation(id, (a: { d: RemDecision; note?: string }) => api.decideRemediation(id, r.id, a.d, a.note));
  const go = (d: RemDecision, n?: string) => decide.mutate({ d, note: n || undefined }, { onSuccess: () => { setDlg(null); setNote(""); } });
  const open = r.status === "proposed";
  const applied = r.status === "applied";
  const approved = r.status === "approved" || applied;
  const mine = decisions.filter((d) => d.kind === "remediation").slice().reverse();   // newest first
  const lastDec = mine[0];
  const deferred = open && lastDec?.decision === "defer";
  const cls = classify(r); const tg = target(r); const rb = rollbackOf(r); const rows = compare(r);
  const pre = [
    { ok: decided, text: "The diagnosis was confirmed or corrected by an engineer" },
    { ok: r.safety_verdict === "allowed" || r.safety_verdict === "advisory", text: r.safety_verdict === "advisory" ? "This is guidance: there is no command for TRACE to run" : "The safety gate allows this command" },
    { ok: !!r.dry_run.current, text: "The dry run read the target's current configuration" },
  ];
  const recovered = recovery === "recovered" || recovery === "resolved";
  return (
    <article className={cn("min-w-0 rounded-card border bg-surface p-5", r.safety_verdict === "blocked" ? "border-crit/30" : "border-line")} data-testid="remediation-card" data-status={r.status}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <h3 className="text-[16px] font-semibold">{r.action}</h3>
        <Tag tone={cls.disruptive ? "warn" : "neutral"} className="font-medium">{cls.label}</Tag>
        <Status tone={r.safety_verdict === "allowed" ? "ok" : r.safety_verdict === "advisory" ? "neutral" : "crit"}>{r.safety_verdict === "advisory" ? "Guidance: no command to run" : `Safety check ${r.safety_verdict === "allowed" ? "passed" : "blocked it"}`}</Status>
        <span className="t-meta">{r.source === "gemini" ? "Recommended by Gemini" : "Proposed by an engineer"}</span>
      </div>
      {cls.note && <p className="mt-1 text-[13px] text-muted">{cls.note}</p>}

      {recovered && open && <p className="mt-3 rounded-lg border border-warn/30 bg-warn-soft px-3 py-2 text-[13px]" data-testid="rem-stale">Recovery has already been verified from live telemetry, without this change. Check that it is still needed before you approve it.</p>}
      <ol className="mt-3 grid gap-2 sm:grid-cols-5" aria-label="Where this change stands" data-testid="rem-stages">
        <Stage label="Recommended" state="done" note={r.source === "gemini" ? "by Gemini" : "by an engineer"} />
        <Stage label="Engineer reviewed" state={decided || !open ? "done" : "now"} note={decided ? "diagnosis reviewed" : "review the diagnosis first"} />
        <Stage label={approved ? "Approved" : r.status === "rejected" || r.status === "blocked" ? "Rejected" : deferred ? "Deferred" : "Decision"} state={approved ? "done" : r.status === "rejected" || r.status === "blocked" ? "bad" : open && decided ? "now" : "todo"}
          note={approved || r.status === "rejected" || r.status === "blocked" ? (lastDec ? `${lastDec.actor}, ${fmtTime(lastDec.created_at)}` : r.status) : deferred ? `${lastDec.actor}, ${fmtTime(lastDec.created_at)}` : "waiting for you"} />
        <Stage label="Applied" state={applied ? "done" : approved ? "now" : "todo"} note={applied ? "you recorded it; TRACE did not run it" : approved ? "not applied yet; you apply it, then mark it applied" : "not applied"} />
        <Stage label="Recovery verified" state={recovered ? "done" : approved ? "now" : "todo"} note={recovered ? (approved ? "verified from telemetry" : "telemetry is healthy; this change was not applied through TRACE") : approved ? (recovery ?? "monitoring").replace(/_/g, " ") : "not started"} />
      </ol>
      {lastDec && (r.status !== "proposed" || deferred) && <p className="mt-2 text-[13px]" data-testid="rem-decision-record"><b className="font-medium capitalize">{lastDec.decision.replace(/_/g, " ")}</b> by {lastDec.actor} at <span className="num">{fmtTime(lastDec.created_at)}</span>{lastDec.note ? <>: “{lastDec.note}”</> : <span className="text-dim"> (no reason given)</span>}</p>}

      {/* the short version: what, why, where, what changes, what to expect, the main risk */}
      <div className="mt-4 grid gap-x-8 gap-y-3 text-[13.5px] sm:grid-cols-2" data-testid="rem-summary">
        <div className="sm:col-span-2"><div className="field-label">Why Gemini recommends it</div><p>{r.rationale || <span className="text-dim">no reason stated</span>}</p></div>
        <div><div className="field-label">Target</div><p><b className="font-medium">{tg.service ?? "—"}</b>{tg.resource ? <span className="id ml-1.5 text-muted">{tg.resource}</span> : null}</p></div>
        <div><div className="field-label">Change</div><p className="id">{rows[0] ? `${rows[0].field}: ${rows[0].current} → ${rows[0].proposed}` : <span className="text-dim font-sans">see details</span>}</p></div>
        <div><div className="field-label">Expected result</div><p>{r.expected_outcome || <span className="text-dim">not stated</span>}</p></div>
        <div><div className="field-label">Main risk</div><p>{r.risks[0] ?? <span className="text-dim">none stated</span>}</p></div>
      </div>
      {r.safety_reasons.length > 0 && <div className="mt-3 rounded-lg border border-crit/30 bg-crit-soft/60 px-3.5 py-2.5 text-[13.5px]" data-testid="rem-blocked"><b className="font-semibold text-crit">{r.status === "blocked" || r.safety_verdict === "blocked" ? "Blocked, cannot be approved." : "Safety note."}</b><ul className="mt-1 list-disc pl-5">{r.safety_reasons.map((x) => <li key={x}>{x}</li>)}</ul>{r.safety_verdict === "blocked" && <p className="mt-1 text-muted">To proceed, a corrected recommendation is needed: change the command so it targets exactly one allowed resource, or propose your own below. Nothing here can be approved as it stands.</p>}</div>}

      <div className="mt-3 divide-y divide-line rounded-lg border border-line text-[13px]" data-testid="rem-details">
        <details className="group px-3.5 py-2"><summary className="cursor-pointer font-medium">Supporting evidence ({r.supporting_evidence.length})</summary><div className="mt-2"><p>{r.supporting_evidence.length ? r.supporting_evidence.map((e) => <a key={e} href={`#ev-${e}`} className="id mr-1.5 rounded bg-evid-soft px-1.5 py-0.5 text-evid hover:underline">{e}</a>) : <span className="text-dim">none cited</span>}</p></div></details>
        <details className="group px-3.5 py-2"><summary className="cursor-pointer font-medium">Current versus proposed configuration</summary><div className="mt-2">
          <div className="overflow-x-auto"><table className="mt-1 w-full text-left text-[13px] [&_td]:break-words" data-testid="rem-compare"><thead className="text-dim"><tr><th className="py-1 pr-3 font-medium">Field</th><th className="pr-3 font-medium">Current</th><th className="font-medium">Proposed</th></tr></thead>
            <tbody>{rows.map((x) => <tr key={x.field} className="border-t border-line"><td className="py-1 pr-3 text-muted">{x.field}</td><td className="pr-3 id">{x.current}</td><td className="id font-medium">{x.proposed}</td></tr>)}</tbody></table></div>
          <p className="t-meta mt-1">Target {tg.service ? <>service <b className="font-medium text-fg">{tg.service}</b>, resource <b className="font-medium text-fg">{tg.resource}</b></> : "not a cluster resource"}.{r.dry_run.would ? ` Dry run: ${r.dry_run.would}.` : ""}</p>
          {r.command && <pre className="id mt-2 overflow-x-auto rounded-lg bg-tint px-3.5 py-2.5 text-[12.5px]" data-testid="rem-command">{r.command}</pre>}</div></details>
        <details className="group px-3.5 py-2"><summary className="cursor-pointer font-medium">Preconditions</summary><div className="mt-2"><div><div className="field-label">Preconditions</div><ul className="space-y-0.5">{pre.map((x) => <li key={x.text} className="flex gap-1.5"><span className={x.ok ? "text-ok" : "text-warn"}>{x.ok ? "✓" : "•"}</span><span className={x.ok ? "text-muted" : ""}>{x.text}</span></li>)}</ul></div>
        </div></details>
        {r.dry_run.checks && <details className="group px-3.5 py-2"><summary className="cursor-pointer font-medium">Safety checks ({r.dry_run.checks.filter((c) => c.pass).length} of {r.dry_run.checks.length} passed)</summary>
          <ul className="mt-2 space-y-1">{r.dry_run.checks.map((c) => <li key={c.check} className="text-muted"><span className={c.pass ? "text-ok" : "text-crit"}>{c.pass ? "✓" : "✗"}</span> {c.check}: {c.detail}</li>)}</ul></details>}
        <details className="group px-3.5 py-2"><summary className="cursor-pointer font-medium">Risks ({r.risks.length})</summary><div className="mt-2"><div><div className="field-label">Risks</div>{r.risks.length ? <ul className="list-disc pl-5 text-muted">{r.risks.map((x) => <li key={x}>{x}</li>)}</ul> : <p className="text-dim">none stated</p>}</div>
        </div></details>
        <details className="group px-3.5 py-2"><summary className="cursor-pointer font-medium">Rollback plan</summary><div className="mt-2"><div><div className="field-label">Rollback</div>{rb ? <>{rb.derived ? <pre className="id overflow-x-auto rounded bg-tint px-2 py-1 text-[12px] whitespace-pre-wrap">{rb.text}</pre> : <p className="text-muted">{rb.text}</p>}<p className="t-meta mt-0.5">{rb.derived ? "Derived by TRACE from the configuration the dry run read." : ""}</p></> : <p className="text-dim">No verified rollback is available for this action.</p>}</div>
</div></details>
      </div>
      <p className="mt-3 text-[13px] text-muted" data-testid="rem-verify">Recovery will be verified from live telemetry, not from this decision: it needs consecutive healthy checks of the affected service.</p>
      {mine.length > 0 && (
        <details className="mt-3 text-[13px]" data-testid="rem-audit"><summary className="cursor-pointer text-accent">Audit history ({mine.length})</summary>
          <ul className="mt-2 space-y-1">{mine.map((d) => <li key={d.id} className="text-muted"><span className="num text-dim">{fmtTime(d.created_at)}</span> {d.actor}: <b className="font-medium capitalize text-fg">{d.decision.replace(/_/g, " ")}</b>{d.note ? ` — ${d.note}` : ""}</li>)}</ul></details>
      )}

      {open && (
        <div className="mt-5 border-t border-line pt-5" role="group" aria-label="Engineer decision" data-testid="decision-workspace">
          <h4 className="text-[12px] font-semibold uppercase tracking-[0.08em] text-dim">Your decision</h4>
          <div className="mt-3 grid gap-3 md:grid-cols-2">
            <button disabled={!decided || r.safety_verdict === "blocked" || decide.isPending} onClick={() => setDlg("approve")} data-testid="rem-approve"
              className="group flex items-start gap-3.5 rounded-xl border-2 border-ok/40 bg-ok-soft/50 p-4 text-left transition-colors hover:border-ok hover:bg-ok-soft disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:border-ok/40">
              <CheckCircle2 className="mt-0.5 size-7 shrink-0 text-ok" aria-hidden />
              <span><span className="block text-[16px] font-bold uppercase tracking-wide text-ok">Approve</span>
                <span className="mt-0.5 block text-[13px] text-muted">Record that this change may go ahead. Approval does not run it; applying is a separate, explicit step.</span></span>
            </button>
            <button disabled={decide.isPending} onClick={() => setDlg("reject")} data-testid="rem-reject"
              className="group flex items-start gap-3.5 rounded-xl border-2 border-crit/40 bg-crit-soft/50 p-4 text-left transition-colors hover:border-crit hover:bg-crit-soft disabled:cursor-not-allowed disabled:opacity-50">
              <XCircle className="mt-0.5 size-7 shrink-0 text-crit" aria-hidden />
              <span><span className="block text-[16px] font-bold uppercase tracking-wide text-crit">Reject</span>
                <span className="mt-0.5 block text-[13px] text-muted">Decline it. A reason is required and stays on record.</span></span>
            </button>
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <button disabled={decide.isPending || fu?.can_request_more === false} onClick={() => setDlg("more")} className="btn btn-secondary btn-sm" data-testid="rem-more"><FilePlus2 className="size-4" />Request more evidence</button>
            <button disabled={decide.isPending || deferred} onClick={() => go("defer")} className="btn btn-secondary btn-sm" data-testid="rem-defer"><CalendarClock className="size-4" />{deferred ? "Deferred" : "Defer decision"}</button>
            {!decided && <span className="t-meta">Confirm or correct the diagnosis first; approval is unavailable until then.</span>}
            {decided && r.safety_verdict === "blocked" && <span className="t-meta">The safety gate blocked this command, so it cannot be approved.</span>}
          </div>
        </div>
      )}
      {(r.status === "approved" || r.status === "applied") && !!r.command && <ExecutionPanel id={id} r={r} />}
      {r.status === "approved" && (
        <div className="mt-5 rounded-xl border border-warn/40 bg-warn-soft/60 p-4" data-testid="applied-prompt">
          <p className="text-[14px] font-medium">Approved, not applied. Nothing has changed yet.</p>
          <p className="mt-0.5 text-[13px] text-muted">Apply it yourself with the command above. When you have, record it here so the case shows what happened; recovery is still judged from live telemetry, not from this button.</p>
          <button className="btn btn-secondary btn-sm mt-3" onClick={() => setDlg("applied")} data-testid="rem-mark-applied"><Wrench className="size-4" />I applied this change</button>
        </div>
      )}
      {applied && <p className="mt-4 rounded-lg bg-tint px-3.5 py-2.5 text-[13.5px]" data-testid="rem-applied-note"><b className="font-medium">Recorded as applied by you.</b> TRACE did not run it and cannot see it. Recovery is only verified when live telemetry stays healthy.</p>}
      {decide.error && <p role="alert" className="mt-3 text-[13px] text-crit" data-testid="rem-error">{errMsg(decide.error)}</p>}

      <Dialog open={dlg === "approve"} onClose={() => setDlg(null)} title="Approve this change?" testId="rem-confirm">
        <p className="text-[14px] font-medium">{r.action}</p>
        <p className="mt-1 text-[13px] text-muted">{cls.label}. Target {tg.resource ?? "none"}.</p>
        {r.command && <pre className="id mt-2 overflow-x-auto rounded bg-tint px-3 py-2 text-[12.5px]">{r.command}</pre>}
        {rows.length > 0 && <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-[13px]" data-testid="approve-params"><dt className="col-span-2 field-label">Parameters</dt>{rows.map((x) => <><dt key={x.field + "k"} className="text-dim">{x.field}</dt><dd key={x.field + "v"} className="id">{x.current} → {x.proposed}</dd></>)}</dl>}
        <p className="mt-2 text-[13px]"><b className="font-medium">Expected:</b> {r.expected_outcome || "not stated"}</p>
        {r.risks.length > 0 && <p className="mt-1 text-[13px]"><b className="font-medium">Risks:</b> {r.risks.join("; ")}</p>}
        <p className="mt-3 text-[13px]"><b>Approving records your decision. It does not run the change.</b> You apply it yourself, then TRACE checks recovery from live telemetry. It is not shown as done until recovery is verified.</p>
        <label className="mt-3 block"><span className="field-label">Note (optional)</span><input className="input" value={note} onChange={(e) => setNote(e.target.value)} /></label>
        <div className="mt-4 flex justify-end gap-2"><button className="btn btn-secondary" onClick={() => setDlg(null)}>Cancel</button>
          <button className="btn btn-primary" disabled={decide.isPending} onClick={() => go("approve", note)} data-testid="rem-confirm-approve">{decide.isPending ? "Recording…" : "Confirm approval"}</button></div>
      </Dialog>
      <Dialog open={dlg === "applied"} onClose={() => setDlg(null)} title="Record that you applied this change?" testId="rem-applied-dialog">
        <p className="text-[13.5px] text-muted">This records your statement. TRACE did not run the change and cannot confirm it happened; it keeps checking live telemetry for recovery.</p>
        <label className="mt-3 block"><span className="field-label">Note (optional)</span><input className="input" value={note} onChange={(e) => setNote(e.target.value)} /></label>
        <div className="mt-4 flex justify-end gap-2"><button className="btn btn-secondary" onClick={() => setDlg(null)}>Cancel</button>
          <button className="btn btn-primary" disabled={decide.isPending} onClick={() => go("applied", note)} data-testid="rem-applied-confirm">{decide.isPending ? "Recording…" : "Record as applied"}</button></div>
      </Dialog>
      <Dialog open={dlg === "reject"} onClose={() => setDlg(null)} title="Reject this recommendation?" testId="rem-reject-dialog">
        <p className="text-[13.5px] text-muted">The recommendation stays on record as rejected, with your reason. Nothing is changed in the cluster.</p>
        <label className="mt-3 block"><span className="field-label">Reason</span><textarea className="input min-h-20" value={note} onChange={(e) => setNote(e.target.value)} data-testid="rem-reject-reason" /></label>
        <div className="mt-4 flex justify-end gap-2"><button className="btn btn-secondary" onClick={() => setDlg(null)}>Cancel</button>
          <button className="btn btn-danger-quiet" disabled={decide.isPending || note.trim().length < 3} onClick={() => go("reject", note)} data-testid="rem-reject-confirm">Reject recommendation</button></div>
      </Dialog>
      {fu && <ManualRequest id={id} f={fu} open={dlg === "more"} onClose={() => setDlg(null)} onDone={() => decide.mutate({ d: "more_evidence", note: "asked for more evidence" })} />}
    </article>
  );
}

export function RemediationPanel({ id, items, decided }: { id: string; items?: Remediation[]; decided: boolean }) {
  const [form, setForm] = useState({ action: "", command: "", rationale: "" });
  const propose = useIncidentMutation(id, () => api.proposeRemediation(id, form));
  const rec = useRecovery(id);
  const dec = useDecisions(id);
  const inv = useInvestigation(id);
  const qc = useQueryClient();
  const asked = useRef(false);
  // Gemini was overloaded, answered without a command, or proposed something the safety gate refused: offer a rule-based suggestion from the incident's
  // own alert, once. The server adds nothing if a usable recommendation exists, and labels this one "Rule-based".
  const finished = !!inv.data && !inv.data.in_progress && inv.data.status !== "not_started";
  const hasLive = (items ?? []).some((r) => ["proposed", "approved", "applied"].includes(r.status));
  useEffect(() => {
    if (!items || !finished || hasLive || asked.current) return;
    asked.current = true;
    api.suggestRemediation(id).then((r) => { if (r.created) qc.invalidateQueries({ queryKey: ["rem", id] }); }).catch(() => {});
  }, [items, finished, hasLive, id, qc]);
  // ONE actionable recommendation: the newest open (proposed, approved or applied). Equivalent ones (same action and command) are collapsed into it.
  // If every candidate is blocked, the newest blocked one is shown, with why, so the engineer sees what is wrong rather than an empty panel.
  const key = (r: Remediation) => `${r.action.trim().toLowerCase()}|${(r.command ?? "").trim()}`;
  const byNewest = [...(items ?? [])].sort((x, y) => y.id - x.id);
  const live = byNewest.filter((r) => ["proposed", "approved", "applied"].includes(r.status));
  const active = live[0] ?? (byNewest.every((r) => r.status === "blocked") ? byNewest[0] : undefined);
  const history = byNewest.filter((r) => r.id !== active?.id && !(active && r.status === "proposed" && key(r) === key(active)))   // an equivalent open duplicate is folded into the active card
    .filter((r, n, all) => all.findIndex((x) => key(x) === key(r) && x.status === r.status) === n);   // identical repeats appear once
  return (
    <div className="space-y-5">
      <Notice tone="accent"><b className="font-medium text-fg">TRACE runs nothing on its own.</b> Gemini recommends, you decide, and applying is a separate explicit step (your own, or Execute when enabled). TRACE verifies recovery from live telemetry. An approval is never shown as a completed change.</Notice>
      {active && <RemediationCard key={active.id} id={id} r={active} decided={decided} recovery={rec.data?.recovery_status} decisions={dec.data ?? []} />}
      {!active && !!items?.length && <p className="rounded-card border border-line bg-surface p-5 text-[14px] text-muted" data-testid="no-active-rec">No recommendation is waiting for a decision. Earlier ones are in the history below.</p>}
      {history.length > 0 && (
        <details className="rounded-card border border-line bg-surface px-5 py-3" data-testid="rem-history">
          <summary className="cursor-pointer text-[14px] font-medium">Earlier recommendations ({history.length}): rejected, blocked or superseded</summary>
          <div className="mt-3 space-y-4">{history.map((r) => <RemediationCard key={r.id} id={id} r={r} decided={decided} recovery={rec.data?.recovery_status} decisions={dec.data ?? []} />)}</div>
        </details>
      )}
      <DecisionHistory items={items ?? []} decisions={dec.data ?? []} />
      <CloseAlert id={id} />
      {!items?.length && <p className="text-[14px] text-muted">No fix has been proposed. The model proposes one when it reaches a conclusion, and you can propose your own below. It goes through the same safety checks.</p>}
      <details className="rounded-card border border-line bg-surface px-5 py-3">
        <summary className="cursor-pointer text-[14px] font-medium">Propose a fix yourself</summary>
        <div className="mt-4 space-y-3">
          <label className="block"><span className="field-label">What it does</span><input className="input" value={form.action} onChange={(e) => setForm({ ...form, action: e.target.value })} /></label>
          <label className="block"><span className="field-label">Command</span><input className="input id" placeholder="kubectl rollout restart deployment/<service>" value={form.command} onChange={(e) => setForm({ ...form, command: e.target.value })} /></label>
          <label className="block"><span className="field-label">Why (optional)</span><input className="input" value={form.rationale} onChange={(e) => setForm({ ...form, rationale: e.target.value })} /></label>
          <button disabled={!form.action || !form.command || propose.isPending} onClick={() => propose.mutate(undefined, { onSuccess: () => setForm({ action: "", command: "", rationale: "" }) })} className="btn btn-secondary">Check safety and dry run</button>
          {propose.error && <p role="alert" className="text-[13px] text-crit">{errMsg(propose.error)}</p>}
        </div>
      </details>
    </div>
  );
}

/* ------------------------------------------------------------------ recovery */
export function RecoveryPanel({ id, rec }: { id: string; rec?: RecoveryView }) {
  const start = useIncidentMutation(id, () => api.recoveryStart(id));
  const check = useIncidentMutation(id, () => api.recoveryCheck(id));
  if (!rec) return <Skeleton className="h-32" />;
  const tone: Tone = rec.recovery_status === "recovered" ? "ok" : rec.recovery_status === "monitoring" ? "warn" : "neutral";
  const word = rec.recovery_status === "recovered" ? "Recovered" : rec.recovery_status === "monitoring" ? "Verifying" : "Not started";
  const last = rec.history[rec.history.length - 1];
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <Status tone={tone} pulse={rec.recovery_status === "monitoring"} className="text-[15px] font-medium">{word}</Status>
        {last && <span className="text-[13.5px] text-muted"><span className="num">{last.consecutive_healthy}</span> healthy checks in a row <span className="text-dim">({rec.required} needed)</span></span>}
        <span className="ml-auto flex gap-2">
          {rec.recovery_status === "not_started" && <button onClick={() => start.mutate(undefined)} disabled={start.isPending} className="btn btn-primary btn-sm">I applied the fix, start verifying</button>}
          <button onClick={() => check.mutate(undefined)} disabled={check.isPending} className="btn btn-secondary btn-sm">{check.isPending && <Loader2 className="size-3.5 animate-spin" />}Check now</button>
        </span>
      </div>
      {rec.latest.length === 0 ? <p className="max-w-xl text-[14px] text-muted">Nothing has been checked yet. Recovery is declared only after {rec.required} checks in a row show every signal back inside the normal range learned before the incident.</p> : (
        <div className="overflow-x-auto"><table className="tbl">
          <thead><tr><th>Signal</th><th className="text-right">Now</th><th className="text-right">Normal range</th><th className="text-right">Verdict</th></tr></thead>
          <tbody>{rec.latest.map((s) => (
            <tr key={`${s.service}-${s.metric}`}><td><span className="font-medium">{s.service}</span> <span className="text-muted">{s.label}</span></td>
              <td className="num text-right">{s.current != null ? `${fmtNum(s.current, 2)} ${s.unit}` : "—"}</td>
              <td className="num text-right text-muted">{s.normal_low != null ? `${fmtNum(s.normal_low, 2)} to ${fmtNum(s.normal_high, 2)}` : "not known"}</td>
              <td className="text-right" title={s.detail}>{s.state === "healthy" ? <Tag tone="ok">Healthy</Tag> : s.state === "unhealthy" ? <Tag tone="crit">Still abnormal</Tag> : <Tag>Can&apos;t tell</Tag>}</td></tr>))}</tbody>
        </table></div>
      )}
      {rec.latest.some((s) => s.state === "unverifiable") && <p className="t-meta">&ldquo;Can&apos;t tell&rdquo; means there is no learned normal range or no data. Recovery is never declared from missing data.</p>}
      {(start.error || check.error) && <Problem title="That did not work" error={start.error ?? check.error} />}
    </div>
  );
}

/** The last step: the engineer closes the alert. This resolves the incident, so it leaves the Overview and its services stop being coloured by it. If the
 *  fault is still there, TRACE's detector will raise a new incident, so closing never hides a live problem. */
function CloseAlert({ id }: { id: string }) {
  const inc = useIncident(id);
  if (!inc.data || ["resolved", "rejected"].includes(inc.data.status)) return null;
  return (
    <section className="flex flex-wrap items-center justify-between gap-3 rounded-card border border-line bg-tint/50 px-5 py-4" data-testid="close-alert">
      <div className="min-w-0 max-w-xl"><h3 className="text-[15px] font-semibold">Done with this alert?</h3>
        <p className="mt-0.5 text-[13.5px] text-muted">Closing resolves the incident and clears it from the Overview. The report, evidence and your decisions stay in the incident history. If the fault is still happening, TRACE raises a new alert.</p></div>
      <ResolveIncident id={id} label="Close this alert" title={`Close ${id}?`} defaultNote="Reviewed and closed by the engineer." className="btn btn-primary h-11 px-5" />
    </section>
  );
}
