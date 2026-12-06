"use client";
import { Check, Loader2, Pencil, X } from "lucide-react";
import { useState } from "react";
import { Notice, Problem, Skeleton, Status, Tag, type Tone } from "@/components/ui/primitives";
import { api, ApiError } from "@/lib/api";
import { useIncidentMutation } from "@/lib/hooks";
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
export function RemediationPanel({ id, items, decided }: { id: string; items?: Remediation[]; decided: boolean }) {
  const [form, setForm] = useState({ action: "", command: "", rationale: "" });
  const propose = useIncidentMutation(id, () => api.proposeRemediation(id, form));
  const decide = useIncidentMutation(id, (a: { rid: number; d: "approve" | "block" }) => api.decideRemediation(id, a.rid, a.d));
  return (
    <div className="space-y-5">
      <Notice tone="accent"><b className="font-medium text-fg">TRACE never runs a fix for you.</b> Approving records your decision. You apply the command yourself, and TRACE then checks recovery from live telemetry.</Notice>
      {items?.map((r) => (
        <article key={r.id} className={cn("rounded-card border bg-surface p-5", r.safety_verdict === "blocked" ? "border-crit/30" : "border-line")}>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1"><h3 className="text-[15px] font-medium">{r.action}</h3>
            <Status tone={r.safety_verdict === "allowed" ? "ok" : "crit"}>Safety check {r.safety_verdict === "allowed" ? "passed" : "blocked it"}</Status>
            <span className="t-meta capitalize">{r.status}, from {r.source}</span></div>
          {r.rationale && <p className="mt-1.5 text-[14px] text-muted">{r.rationale}</p>}
          {r.command && <pre className="id mt-3 overflow-x-auto rounded-lg bg-tint px-3.5 py-2.5 text-[12.5px]">{r.command}</pre>}
          {r.safety_reasons.length > 0 && <ul className="mt-2 list-disc pl-5 text-[13.5px] text-crit">{r.safety_reasons.map((x) => <li key={x}>{x}</li>)}</ul>}
          {r.dry_run.would && (
            <div className="mt-3 border-l-2 border-line-strong pl-3.5"><div className="text-[12.5px] font-medium text-muted">Dry run, nothing was changed</div><p className="text-[14px]">{r.dry_run.would}</p>
              {r.risks.length > 0 && <ul className="mt-1 list-disc pl-5 text-[13.5px] text-muted">{r.risks.map((x) => <li key={x}>{x}</li>)}</ul>}</div>
          )}
          {r.dry_run.checks && (
            <details className="mt-3 text-[13px]"><summary className="cursor-pointer text-accent">{r.dry_run.checks.filter((c) => c.pass).length} of {r.dry_run.checks.length} safety checks passed</summary>
              <ul className="mt-2 space-y-1">{r.dry_run.checks.map((c) => <li key={c.check} className="text-muted"><span className={c.pass ? "text-ok" : "text-crit"}>{c.pass ? "✓" : "✗"}</span> {c.check}: {c.detail}</li>)}</ul></details>
          )}
          {r.status === "proposed" && (
            <div className="mt-4 flex flex-wrap items-center gap-2">
              <button disabled={!decided || decide.isPending} onClick={() => decide.mutate({ rid: r.id, d: "approve" })} className="btn btn-primary btn-sm">Approve</button>
              <button disabled={decide.isPending} onClick={() => decide.mutate({ rid: r.id, d: "block" })} className="btn btn-secondary btn-sm">Block</button>
              {!decided && <span className="t-meta">Confirm or correct the diagnosis first.</span>}
            </div>
          )}
        </article>
      ))}
      {decide.error && <p role="alert" className="text-[13px] text-crit">{errMsg(decide.error)}</p>}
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
