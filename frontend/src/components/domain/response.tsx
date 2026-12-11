"use client";
import { Check, Loader2, Pencil, X } from "lucide-react";
import { useState } from "react";
import { Notice, Problem, Skeleton, Status, Tag, type Tone } from "@/components/ui/primitives";
import { api, ApiError } from "@/lib/api";
import { useIncidentMutation, useRecovery } from "@/lib/hooks";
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

/* ------------------------------------------------------------------ remediation */
type RemDecision = "approve" | "reject" | "defer" | "more_evidence";

function Stage({ label, state, note }: { label: string; state: "done" | "now" | "todo" | "off"; note?: string }) {
  return (
    <li className={cn("flex-1 rounded-lg border px-3 py-2 text-[12.5px]", state === "done" ? "border-ok/30 bg-ok-soft" : state === "now" ? "border-accent/40 bg-accent-soft" : "border-line text-dim")} data-state={state}>
      <div className="font-semibold">{label}</div>{note && <div className="text-[12px] text-muted">{note}</div>}
    </li>
  );
}

function RemediationCard({ id, r, decided, recovery }: { id: string; r: Remediation; decided: boolean; recovery?: string }) {
  const [confirming, setConfirming] = useState(false);
  const [note, setNote] = useState("");
  const decide = useIncidentMutation(id, (d: RemDecision) => api.decideRemediation(id, r.id, d, note || undefined));
  const go = (d: RemDecision) => decide.mutate(d, { onSuccess: () => { setConfirming(false); setNote(""); } });
  const open = r.status === "proposed";
  const approved = r.status === "approved";
  const cur = r.dry_run.current;
  return (
    <article className={cn("rounded-card border bg-surface p-5", r.safety_verdict === "blocked" ? "border-crit/30" : "border-line")} data-testid="remediation-card" data-status={r.status}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1"><h3 className="text-[15px] font-medium">{r.action}</h3>
        <Status tone={r.safety_verdict === "allowed" ? "ok" : "crit"}>Safety check {r.safety_verdict === "allowed" ? "passed" : "blocked it"}</Status>
        <span className="t-meta capitalize">{r.status}, from {r.source === "gemini" ? "Gemini’s recommendation" : "an engineer"}</span></div>

      <ol className="mt-3 flex flex-col gap-2 sm:flex-row" aria-label="Where this change stands" data-testid="rem-stages">
        <Stage label="1 · Recommended" state="done" note={r.source === "gemini" ? "by Gemini" : "by an engineer"} />
        <Stage label="2 · Engineer approval" state={approved ? "done" : open ? "now" : "off"} note={approved ? "approved" : open ? "waiting for you" : r.status} />
        <Stage label="3 · Applied" state={approved ? "now" : "todo"} note={approved ? "by you; TRACE does not run it" : "not applied"} />
        <Stage label="4 · Recovery verified" state={recovery === "recovered" || recovery === "resolved" ? "done" : approved ? "now" : "todo"} note={approved ? (recovery ?? "monitoring").replace(/_/g, " ") : "not started"} />
      </ol>

      <dl className="mt-4 grid gap-x-6 gap-y-3 text-[13.5px] sm:grid-cols-2">
        <div><dt className="field-label">Proposed change</dt><dd>{r.rationale || r.action}</dd></div>
        <div><dt className="field-label">Expected result</dt><dd>{r.expected_outcome || <span className="text-dim">not stated</span>}</dd></div>
        <div><dt className="field-label">Current configuration</dt><dd>{cur && Object.keys(cur).length ? <pre className="id overflow-x-auto rounded bg-tint px-2.5 py-1.5 text-[12px]">{JSON.stringify(cur, null, 1)}</pre> : <span className="text-dim">not read by the dry run</span>}</dd></div>
        <div><dt className="field-label">What the command would do</dt><dd>{r.dry_run.would ?? <span className="text-dim">no dry run (the command failed validation)</span>}</dd></div>
        <div><dt className="field-label">Supporting evidence</dt><dd>{r.supporting_evidence.length ? <span className="id">{r.supporting_evidence.join(", ")}</span> : <span className="text-dim">none cited</span>}</dd></div>
        <div><dt className="field-label">Rollback</dt><dd className="text-dim">No rollback plan was provided with this recommendation. Decide how you would undo it before approving.</dd></div>
      </dl>
      {r.command && <pre className="id mt-3 overflow-x-auto rounded-lg bg-tint px-3.5 py-2.5 text-[12.5px]" data-testid="rem-command">{r.command}</pre>}
      {r.risks.length > 0 && <div className="mt-3"><div className="field-label">Risks</div><ul className="list-disc pl-5 text-[13.5px] text-muted">{r.risks.map((x) => <li key={x}>{x}</li>)}</ul></div>}
      {r.safety_reasons.length > 0 && <ul className="mt-2 list-disc pl-5 text-[13.5px] text-crit">{r.safety_reasons.map((x) => <li key={x}>{x}</li>)}</ul>}
      {r.dry_run.checks && (
        <details className="mt-3 text-[13px]"><summary className="cursor-pointer text-accent">{r.dry_run.checks.filter((c) => c.pass).length} of {r.dry_run.checks.length} safety checks passed</summary>
          <ul className="mt-2 space-y-1">{r.dry_run.checks.map((c) => <li key={c.check} className="text-muted"><span className={c.pass ? "text-ok" : "text-crit"}>{c.pass ? "✓" : "✗"}</span> {c.check}: {c.detail}</li>)}</ul></details>
      )}

      {open && !confirming && (
        <div className="mt-4 border-t border-line pt-4">
          <label className="block"><span className="field-label">Note (optional, saved with your decision)</span><input className="input" value={note} onChange={(e) => setNote(e.target.value)} /></label>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <button disabled={!decided || r.safety_verdict !== "allowed" || decide.isPending} onClick={() => setConfirming(true)} className="btn btn-primary btn-sm" data-testid="rem-approve">Approve change</button>
            <button disabled={decide.isPending} onClick={() => go("reject")} className="btn btn-danger-quiet btn-sm" data-testid="rem-reject">Reject recommendation</button>
            <button disabled={decide.isPending} onClick={() => go("more_evidence")} className="btn btn-secondary btn-sm" data-testid="rem-more">Request more evidence</button>
            <button disabled={decide.isPending} onClick={() => go("defer")} className="btn btn-secondary btn-sm" data-testid="rem-defer">Defer decision</button>
          </div>
          {!decided && <p className="t-meta mt-2">Confirm or correct the diagnosis first; approval is unavailable until then.</p>}
        </div>
      )}
      {open && confirming && (
        <div role="alertdialog" aria-label="Confirm approval" className="mt-4 rounded-lg border border-accent/40 bg-accent-soft p-4" data-testid="rem-confirm">
          <div className="text-[14px] font-semibold">Confirm: approve exactly this change?</div>
          <p className="mt-1 text-[13.5px]">{r.action}</p>
          {r.command && <pre className="id mt-2 overflow-x-auto rounded bg-surface px-3 py-2 text-[12.5px]">{r.command}</pre>}
          <p className="mt-2 text-[13px] text-muted">Approving records your decision only. <b>TRACE will not run this.</b> You apply it yourself, then TRACE checks recovery from live telemetry. It is not shown as done until recovery is verified.</p>
          <div className="mt-3 flex gap-2">
            <button disabled={decide.isPending} onClick={() => go("approve")} className="btn btn-primary btn-sm" data-testid="rem-confirm-approve">{decide.isPending ? "Recording…" : "Confirm approval"}</button>
            <button disabled={decide.isPending} onClick={() => setConfirming(false)} className="btn btn-secondary btn-sm">Cancel</button>
          </div>
        </div>
      )}
      {decide.error && <p role="alert" className="mt-3 text-[13px] text-crit">{errMsg(decide.error)}</p>}
    </article>
  );
}

export function RemediationPanel({ id, items, decided }: { id: string; items?: Remediation[]; decided: boolean }) {
  const [form, setForm] = useState({ action: "", command: "", rationale: "" });
  const propose = useIncidentMutation(id, () => api.proposeRemediation(id, form));
  const rec = useRecovery(id);
  return (
    <div className="space-y-5">
      <Notice tone="accent"><b className="font-medium text-fg">TRACE never runs a fix for you.</b> Gemini recommends, you decide, you apply it, and TRACE verifies recovery from live telemetry. An approval is never shown as a completed change.</Notice>
      {items?.map((r) => <RemediationCard key={r.id} id={id} r={r} decided={decided} recovery={rec.data?.recovery_status} />)}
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
        {last && <span className="text-[13.5px] text-muted"><span className="num">{last.consecutive_healthy} of {rec.required}</span> healthy checks in a row</span>}
        <span className="ml-auto flex gap-2">
          {rec.recovery_status === "not_started" && <button onClick={() => start.mutate(undefined)} disabled={start.isPending} className="btn btn-primary btn-sm">I applied the fix, start verifying</button>}
          <button onClick={() => check.mutate(undefined)} disabled={check.isPending} className="btn btn-secondary btn-sm">{check.isPending && <Loader2 className="size-3.5 animate-spin" />}Check now</button>
        </span>
      </div>
      {rec.latest.length === 0 ? <p className="max-w-xl text-[14px] text-muted">Nothing has been checked yet. Recovery is declared only after {rec.required} checks in a row show every signal back inside the normal range learned before the incident.</p> : (
        <table className="tbl">
          <thead><tr><th>Signal</th><th className="text-right">Now</th><th className="text-right">Normal range</th><th className="text-right">Verdict</th></tr></thead>
          <tbody>{rec.latest.map((s) => (
            <tr key={`${s.service}-${s.metric}`}><td><span className="font-medium">{s.service}</span> <span className="text-muted">{s.label}</span></td>
              <td className="num text-right">{s.current != null ? `${fmtNum(s.current, 2)} ${s.unit}` : "—"}</td>
              <td className="num text-right text-muted">{s.normal_low != null ? `${fmtNum(s.normal_low, 2)} to ${fmtNum(s.normal_high, 2)}` : "not known"}</td>
              <td className="text-right" title={s.detail}>{s.state === "healthy" ? <Tag tone="ok">Healthy</Tag> : s.state === "unhealthy" ? <Tag tone="crit">Still abnormal</Tag> : <Tag>Can&apos;t tell</Tag>}</td></tr>))}</tbody>
        </table>
      )}
      {rec.latest.some((s) => s.state === "unverifiable") && <p className="t-meta">&ldquo;Can&apos;t tell&rdquo; means there is no learned normal range or no data. Recovery is never declared from missing data.</p>}
      {(start.error || check.error) && <Problem title="That did not work" error={start.error ?? check.error} />}
    </div>
  );
}
