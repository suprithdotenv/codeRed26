"use client";
import { useMemo, useState } from "react";
import { Ban, Check, ExternalLink, Loader2, Pencil, Play, RotateCw, ShieldCheck, X } from "lucide-react";
import type {
  Claim, ClaimOutcome, Decision, EvidenceBundle, Hypothesis, InvestigationView, RecoveryView, Remediation, SourceName, TimelineItem,
} from "@/lib/types";
import { Badge, EmptyState, ErrorState, Mono, SourceStateBadge, type Tone } from "@/components/ui/primitives";
import { api, ApiError } from "@/lib/api";
import { useIncidentMutation } from "@/lib/hooks";
import { cn, fmtNum, fmtTime } from "@/lib/utils";

const SRC_TONE: Record<string, Tone> = { prometheus: "warn", loki: "info", jaeger: "ai", kubernetes: "ok", trace: "neutral", engineer: "neutral" };
const OUTCOME: Record<ClaimOutcome, { tone: Tone; label: string }> = {
  VERIFIED: { tone: "ok", label: "VERIFIED" },
  CONTRADICTED: { tone: "crit", label: "CONTRADICTED" },
  NEEDS_MORE_EVIDENCE: { tone: "warn", label: "NEEDS_MORE_EVIDENCE" },
  UNVERIFIABLE: { tone: "neutral", label: "UNVERIFIABLE" },
};
export const OutcomeBadge = ({ o }: { o: ClaimOutcome }) => <Badge tone={OUTCOME[o].tone} dot className="font-mono">{OUTCOME[o].label}</Badge>;

function errMsg(e: unknown) { return e instanceof ApiError ? e.message : e instanceof Error ? e.message : String(e); }

/* ------------------------------------------------------------------ source quality */
export function QualityStrip({ bundle }: { bundle?: EvidenceBundle }) {
  const order: SourceName[] = ["prometheus", "loki", "jaeger", "kubernetes"];
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
      {order.map((s) => (
        <span key={s} className="flex items-center gap-1.5 text-[12px] text-muted"><span className="capitalize">{s}</span>
          {bundle?.quality[s] ? <SourceStateBadge state={bundle.quality[s]!} /> : <Badge>not queried</Badge>}</span>
      ))}
    </div>
  );
}

/* ------------------------------------------------------------------ evidence timeline */
export function EvidenceTimeline({ items, loading, cited }: { items?: TimelineItem[]; loading?: boolean; cited?: Set<string> }) {
  const [src, setSrc] = useState("all");
  const [svc, setSvc] = useState("all");
  const [minRel, setMinRel] = useState(0);
  const [open, setOpen] = useState<string | null>(null);
  const sources = useMemo(() => ["all", ...Array.from(new Set((items ?? []).map((i) => i.source)))], [items]);
  const services = useMemo(() => ["all", ...Array.from(new Set((items ?? []).map((i) => i.service).filter(Boolean) as string[])).sort()], [items]);
  const shown = (items ?? []).filter((i) => (src === "all" || i.source === src) && (svc === "all" || i.service === svc) && i.relevance >= minRel);
  const sel = "h-7 rounded-md border border-line bg-raised px-2 text-[11.5px] text-fg outline-none focus-visible:ring-1";
  if (loading) return <div className="skeleton h-40" />;
  if (!items?.length) return <EmptyState title="No evidence retrieved yet">Evidence is retrieved per incident from the read-only sources. Use “Retrieve evidence” or start an investigation.</EmptyState>;
  return (
    <div>
      <div className="mb-2.5 flex flex-wrap items-center gap-2 text-[11.5px] text-muted">
        <label className="flex items-center gap-1.5">source<select aria-label="source filter" className={sel} value={src} onChange={(e) => setSrc(e.target.value)}>{sources.map((s) => <option key={s}>{s}</option>)}</select></label>
        <label className="flex items-center gap-1.5">service<select aria-label="service filter" className={sel} value={svc} onChange={(e) => setSvc(e.target.value)}>{services.map((s) => <option key={s}>{s}</option>)}</select></label>
        <label className="flex items-center gap-1.5">min relevance<select aria-label="relevance filter" className={sel} value={minRel} onChange={(e) => setMinRel(Number(e.target.value))}>
          {[0, 0.3, 0.5, 0.7, 0.85].map((v) => <option key={v} value={v}>{v}</option>)}</select></label>
        <span className="ml-auto text-dim">{shown.length} of {items.length} · UTC · chronological</span>
      </div>
      <ol className="relative max-h-[520px] space-y-1.5 overflow-y-auto border-l border-line pl-4 pr-1">
        {shown.map((i, idx) => {
          const k = `${i.at}-${idx}`;
          const isOpen = open === k;
          return (
            <li key={k} className="relative">
              <span className={cn("absolute -left-[21px] top-2.5 size-2 rounded-full ring-2 ring-surface", i.kind === "anomaly" || i.kind === "incident" ? "bg-crit" : i.kind === "decision" ? "bg-ok" : "bg-info")} />
              <button onClick={() => setOpen(isOpen ? null : k)} className="w-full rounded-md border border-line bg-raised/40 px-2.5 py-1.5 text-left hover:bg-raised/70">
                <div className="flex flex-wrap items-center gap-1.5">
                  <Mono className="text-dim">{fmtTime(i.at)}</Mono>
                  <Badge tone={SRC_TONE[i.source] ?? "neutral"}>{i.source}</Badge>
                  {i.service && <Mono className="text-muted">{i.service}</Mono>}
                  {i.evidence_id && <Badge className={cn("font-mono", cited?.has(i.evidence_id) && "ring-ai/60 text-ai")}>{i.evidence_id}{cited?.has(i.evidence_id) ? " · cited" : ""}</Badge>}
                  <span className="ml-auto num text-[10.5px] text-dim">rel {i.relevance.toFixed(2)}</span>
                </div>
                <div className={cn("mt-1 text-[12px] text-fg", !isOpen && "line-clamp-2")}>{i.content || i.title}</div>
              </button>
              {isOpen && i.source_ref && (
                <div className="mt-1 flex items-center gap-1.5 pl-1 text-[11px] text-dim"><ExternalLink className="size-3" />
                  <a className="truncate font-mono text-info hover:underline" href={i.source_ref} target="_blank" rel="noreferrer">original source record</a></div>
              )}
            </li>
          );
        })}
      </ol>
    </div>
  );
}

/* ------------------------------------------------------------------ hypotheses */
export function Hypotheses({ inv }: { inv?: InvestigationView }) {
  if (!inv) return <div className="skeleton h-24" />;
  if (inv.status === "not_started") return <EmptyState title="No investigation yet">Gemini has not been called for this incident.</EmptyState>;
  if (inv.status === "running") return <div className="flex items-center gap-2 text-[12.5px] text-muted"><Loader2 className="size-4 animate-spin" />Investigating — retrieving evidence and asking Gemini…</div>;
  if (inv.status === "unavailable")
    return (
      <div className="rounded-md border border-warn/30 bg-warn/[0.06] p-3">
        <div className="text-[12.5px] font-medium text-warn">AI investigation unavailable</div>
        <p className="mt-1 text-[12px] text-muted">{inv.rounds[0]?.error ?? inv.ai.detail}</p>
        <p className="mt-1 text-[11.5px] text-dim">No hypotheses are shown because none were produced. The retrieved evidence and the deterministic summary remain available and nothing was simulated.</p>
      </div>
    );
  return (
    <ol className="space-y-2.5">
      {inv.hypotheses.map((h: Hypothesis) => {
        const cl = inv.claims.find((c) => c.hypothesis_rank === h.rank && c.type === "causal");
        const supported = cl?.checks.supports?.causal_status === "supported_hypothesis";
        return (
          <li key={h.rank} className="rounded-md border border-line bg-raised/40 p-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className="num grid size-5 place-items-center rounded bg-ai/15 text-[11px] font-semibold text-ai">{h.rank}</span>
              <span className="text-[13px] font-medium">{h.cause}</span>
              <Badge tone="ai" className="capitalize">model confidence: {h.confidence}</Badge>
              {cl && <OutcomeBadge o={cl.outcome} />}
              {supported && <Badge tone="ok">supported hypothesis · not proven</Badge>}
            </div>
            <p className="mt-1.5 text-[12px] text-muted">{h.reasoning}</p>
            <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[11.5px]">
              <span className="text-dim">supports: {h.supporting_evidence.map((e) => <Badge key={e} className="ml-1 font-mono">{e}</Badge>)}{!h.supporting_evidence.length && " none"}</span>
              <span className="text-dim">contradicts: {h.contradicting_evidence.map((e) => <Badge key={e} tone="crit" className="ml-1 font-mono">{e}</Badge>)}{!h.contradicting_evidence.length && " none"}</span>
            </div>
          </li>
        );
      })}
      {inv.uncertainties.length > 0 && (
        <li className="rounded-md border border-line bg-surface p-3"><div className="eyebrow mb-1">Remaining uncertainties (model-stated)</div>
          <ul className="list-disc space-y-0.5 pl-4 text-[12px] text-muted">{inv.uncertainties.map((u) => <li key={u}>{u}</li>)}</ul></li>
      )}
    </ol>
  );
}

/* ------------------------------------------------------------------ rounds */
export function Rounds({ inv }: { inv?: InvestigationView }) {
  if (!inv?.rounds.length) return <p className="text-[12px] text-muted">No Gemini round has run for this incident.</p>;
  return (
    <ol className="space-y-2">
      {inv.rounds.map((r) => (
        <li key={r.round} className="rounded-md border border-line bg-raised/40 p-2.5 text-[12px]">
          <div className="flex flex-wrap items-center gap-2">
            <span className="num text-[11px] font-semibold text-ai">ROUND {r.round}</span>
            <Badge tone={r.status === "completed" ? "ok" : "warn"}>{r.status}</Badge>
            {r.model && <Mono className="text-dim">{r.model}</Mono>}
          </div>
          <dl className="mt-1.5 grid grid-cols-3 gap-x-3 gap-y-0.5 text-[11px]">
            <div><dt className="text-dim">input / output tokens</dt><dd className="num">{r.input_tokens ?? "—"} / {r.output_tokens ?? "—"}</dd></div>
            <div><dt className="text-dim">context</dt><dd className="num">{fmtNum(r.context_chars / 1000, 1)}k chars</dd></div>
            <div><dt className="text-dim">retries · HTTP</dt><dd className="num">{r.retries} · {r.http_statuses.join(",") || "—"}</dd></div>
          </dl>
          {r.error && <p className="mt-1.5 rounded bg-warn/10 p-1.5 text-[11.5px] text-warn">{r.error}</p>}
          {r.evidence_requests.length > 0 && (
            <ul className="mt-2 space-y-1">
              {r.evidence_requests.map((q, i) => (
                <li key={i} className="flex items-start gap-1.5 text-[11.5px]">
                  {q.accepted ? <Check className="mt-0.5 size-3 shrink-0 text-ok" /> : <X className="mt-0.5 size-3 shrink-0 text-crit" />}
                  <span><Mono>{String(q.request.source)}/{String(q.request.service)}{q.request.metric ? `/${q.request.metric}` : ""}{q.request.contains ? ` “${q.request.contains}”` : ""}</Mono>
                    <span className="text-dim"> — {q.accepted ? "validated and executed by the backend" : `rejected: ${q.reason}`}</span></span>
                </li>
              ))}
            </ul>
          )}
        </li>
      ))}
      <li className="text-[11.5px] text-dim">Total tokens: <span className="num">{inv.usage.input_tokens + inv.usage.output_tokens}</span> · cost: {inv.usage.cost_usd != null ? `$${inv.usage.cost_usd}` : <span title={inv.usage.cost_note ?? ""}>not computed</span>}</li>
    </ol>
  );
}

/* ------------------------------------------------------------------ claims */
const CHECKS: [string, string][] = [["evidence_exists", "1 · evidence ID exists"], ["quote_matches", "2 · quote matches"], ["value_matches", "3 · number matches"], ["timestamp_fits", "4 · timestamp fits window"], ["supports", "5 · evidence supports claim"]];
export function ClaimList({ claims, evidenceIndex }: { claims?: Claim[]; evidenceIndex?: Map<string, string> }) {
  const [open, setOpen] = useState<number | null>(null);
  if (!claims?.length) return <EmptyState title="No claims to verify">Verification runs on a real Gemini result. Nothing is shown until one exists.</EmptyState>;
  return (
    <ul className="space-y-2">
      {claims.map((c) => (
        <li key={c.id} className="rounded-md border border-line bg-raised/40">
          <button onClick={() => setOpen(open === c.id ? null : c.id)} className="flex w-full items-start gap-2 p-2.5 text-left">
            <OutcomeBadge o={c.outcome} />
            <div className="min-w-0 flex-1">
              <div className="text-[12.5px] text-fg">{c.text}</div>
              <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px]"><Badge>{c.type === "causal" ? "causal hypothesis" : "fact"}</Badge><span className="text-dim">hypothesis #{c.hypothesis_rank}</span>
                {c.evidence_ids.map((e) => <Badge key={e} className="font-mono">{e}</Badge>)}</div>
            </div>
          </button>
          {open === c.id && (
            <div className="space-y-1 border-t border-line p-2.5">
              {CHECKS.map(([k, label]) => {
                const ck = c.checks[k];
                return (
                  <div key={k} className="flex items-start gap-2 text-[11.5px]">
                    <span className={cn("mt-px w-4 text-center font-mono", ck?.pass === true ? "text-ok" : ck?.pass === false ? "text-crit" : "text-dim")}>{ck?.pass === true ? "✓" : ck?.pass === false ? "✗" : "–"}</span>
                    <span className="w-44 shrink-0 text-muted">{label}</span><span className="text-dim">{ck?.detail ?? "not evaluated"}</span>
                  </div>
                );
              })}
              {evidenceIndex && c.evidence_ids.map((e) => <div key={e} className="mt-1 rounded bg-bg/50 p-1.5 text-[11px] text-muted"><Mono className="text-info">{e}</Mono> {evidenceIndex.get(e) ?? "— no such record (invented reference)"}</div>)}
            </div>
          )}
        </li>
      ))}
    </ul>
  );
}

/* ------------------------------------------------------------------ engineer decision */
export function DecisionPanel({ id, current, decisions, hasDiagnosis }: { id: string; current: string | null; decisions?: Decision[]; hasDiagnosis: boolean }) {
  const [note, setNote] = useState("");
  const [cause, setCause] = useState("");
  const [correcting, setCorrecting] = useState(false);
  const m = useIncidentMutation(id, (b: { decision: string; note?: string; corrected_cause?: string }) => api.decide(id, b));
  const send = (decision: string) => m.mutate({ decision, note: note || undefined, corrected_cause: decision === "correct" ? cause : undefined }, { onSuccess: () => { setNote(""); setCorrecting(false); } });
  return (
    <div>
      <p className="mb-2 text-[11.5px] text-dim">{hasDiagnosis ? "Decide on the AI diagnosis." : "No AI diagnosis exists; you can still record your own assessment."} Recorded decisions are persisted and auditable.</p>
      <textarea aria-label="decision note" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Note (optional)" rows={2}
        className="mb-2 w-full resize-none rounded-md border border-line bg-raised px-2.5 py-1.5 text-[12px] outline-none placeholder:text-dim focus-visible:ring-1" />
      {correcting && <input aria-label="corrected cause" value={cause} onChange={(e) => setCause(e.target.value)} placeholder="Corrected root cause (required)"
        className="mb-2 h-8 w-full rounded-md border border-line bg-raised px-2.5 text-[12px] outline-none placeholder:text-dim focus-visible:ring-1" />}
      <div className="grid grid-cols-3 gap-2">
        <button disabled={m.isPending} onClick={() => send("confirm")} className="flex h-8 items-center justify-center gap-1.5 rounded-md border border-ok/30 bg-ok/10 text-[12.5px] text-ok hover:bg-ok/20 disabled:opacity-50"><Check className="size-3.5" />Confirm</button>
        <button disabled={m.isPending} onClick={() => (correcting ? send("correct") : setCorrecting(true))} className="flex h-8 items-center justify-center gap-1.5 rounded-md border border-info/30 bg-info/10 text-[12.5px] text-info hover:bg-info/20 disabled:opacity-50"><Pencil className="size-3.5" />{correcting ? "Submit correction" : "Correct"}</button>
        <button disabled={m.isPending} onClick={() => send("reject")} className="flex h-8 items-center justify-center gap-1.5 rounded-md border border-crit/30 bg-crit/10 text-[12.5px] text-crit hover:bg-crit/20 disabled:opacity-50"><X className="size-3.5" />Reject</button>
      </div>
      {m.error && <p className="mt-2 text-[11.5px] text-crit">{errMsg(m.error)}</p>}
      <p className="mt-2 text-[12px] text-muted">Current decision: <b className="font-medium text-fg">{current ?? "none"}</b></p>
      {!!decisions?.length && (
        <ul className="mt-2 space-y-1 border-t border-line pt-2">
          {decisions.map((d) => <li key={d.id} className="text-[11.5px] text-muted"><Mono className="text-dim">{fmtTime(d.created_at)}</Mono> <b className="font-medium text-fg">{d.decision}</b> <span className="text-dim">({d.kind})</span>{d.corrected_cause ? ` → ${d.corrected_cause}` : ""}{d.note ? ` — ${d.note}` : ""}</li>)}
        </ul>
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
    <div className="space-y-3">
      <div className="flex items-start gap-2 rounded-md border border-warn/25 bg-warn/[0.06] p-2.5 text-[11.5px] text-muted"><ShieldCheck className="mt-0.5 size-3.5 shrink-0 text-warn" />
        <span><b className="font-medium text-warn">TRACE never executes remediation.</b> Approving records your decision; you apply the command yourself, then recovery is verified from live telemetry.</span></div>
      {items?.map((r) => (
        <div key={r.id} className={cn("rounded-md border p-3", r.safety_verdict === "blocked" ? "border-crit/30 bg-crit/[0.04]" : "border-line bg-raised/40")}>
          <div className="flex flex-wrap items-center gap-2"><span className="text-[13px] font-medium">{r.action}</span>
            <Badge tone={r.safety_verdict === "allowed" ? "ok" : "crit"}>safety: {r.safety_verdict}</Badge><Badge tone={r.status === "approved" ? "ok" : r.status === "blocked" ? "crit" : "warn"}>{r.status}</Badge><Badge>{r.source}</Badge></div>
          {r.rationale && <p className="mt-1 text-[12px] text-muted">{r.rationale}</p>}
          {r.command && <pre className="mt-2 overflow-x-auto rounded bg-bg/70 p-2 font-mono text-[11.5px] text-fg">{r.command}</pre>}
          {r.safety_reasons.length > 0 && <ul className="mt-1.5 list-disc pl-4 text-[11.5px] text-crit">{r.safety_reasons.map((x) => <li key={x}>blocked: {x}</li>)}</ul>}
          {r.dry_run.would && <div className="mt-2 rounded border border-line bg-bg/40 p-2 text-[11.5px]"><div className="eyebrow mb-1">Dry run · read-only</div><div className="text-fg">{r.dry_run.would}</div>
            {r.risks.length > 0 && <ul className="mt-1 list-disc pl-4 text-muted">{r.risks.map((x) => <li key={x}>{x}</li>)}</ul>}</div>}
          {r.dry_run.checks && <details className="mt-1.5 text-[11px] text-dim"><summary className="cursor-pointer">Safety checks ({r.dry_run.checks.filter((c) => c.pass).length}/{r.dry_run.checks.length} passed)</summary>
            <ul className="mt-1 space-y-0.5">{r.dry_run.checks.map((c) => <li key={c.check}><span className={c.pass ? "text-ok" : "text-crit"}>{c.pass ? "✓" : "✗"}</span> {c.check} — {c.detail}</li>)}</ul></details>}
          {r.status === "proposed" && (
            <div className="mt-2.5 flex gap-2">
              <button disabled={!decided || decide.isPending} title={decided ? "" : "Confirm or correct the diagnosis first"} onClick={() => decide.mutate({ rid: r.id, d: "approve" })}
                className="flex h-8 items-center gap-1.5 rounded-md border border-ok/30 bg-ok/10 px-3 text-[12.5px] text-ok hover:bg-ok/20 disabled:cursor-not-allowed disabled:opacity-40"><Check className="size-3.5" />Approve</button>
              <button disabled={decide.isPending} onClick={() => decide.mutate({ rid: r.id, d: "block" })}
                className="flex h-8 items-center gap-1.5 rounded-md border border-crit/30 bg-crit/10 px-3 text-[12.5px] text-crit hover:bg-crit/20 disabled:opacity-50"><Ban className="size-3.5" />Block</button>
              {!decided && <span className="self-center text-[11px] text-dim">Review the diagnosis first.</span>}
            </div>
          )}
        </div>
      ))}
      {decide.error && <p className="text-[11.5px] text-crit">{errMsg(decide.error)}</p>}
      {!items?.length && <p className="text-[12px] text-muted">No remediation proposed. Gemini proposes one only when it concludes; you can also propose one below — it goes through the same safety gate.</p>}
      <details className="rounded-md border border-line p-2.5"><summary className="cursor-pointer text-[12px] text-muted">Propose a remediation manually</summary>
        <div className="mt-2 space-y-2">
          <input aria-label="action" placeholder="Action summary" value={form.action} onChange={(e) => setForm({ ...form, action: e.target.value })} className="h-8 w-full rounded-md border border-line bg-raised px-2.5 text-[12px] outline-none focus-visible:ring-1" />
          <input aria-label="command" placeholder="kubectl rollout restart deployment/<service>" value={form.command} onChange={(e) => setForm({ ...form, command: e.target.value })} className="h-8 w-full rounded-md border border-line bg-raised px-2.5 font-mono text-[11.5px] outline-none focus-visible:ring-1" />
          <input aria-label="rationale" placeholder="Why (optional)" value={form.rationale} onChange={(e) => setForm({ ...form, rationale: e.target.value })} className="h-8 w-full rounded-md border border-line bg-raised px-2.5 text-[12px] outline-none focus-visible:ring-1" />
          <button disabled={!form.action || !form.command || propose.isPending} onClick={() => propose.mutate(undefined, { onSuccess: () => setForm({ action: "", command: "", rationale: "" }) })}
            className="h-8 rounded-md border border-line bg-raised px-3 text-[12.5px] hover:bg-hover disabled:opacity-50">Validate &amp; dry-run</button>
          {propose.error && <p className="text-[11.5px] text-crit">{errMsg(propose.error)}</p>}
        </div>
      </details>
    </div>
  );
}

/* ------------------------------------------------------------------ recovery */
export function RecoveryPanel({ id, rec }: { id: string; rec?: RecoveryView }) {
  const start = useIncidentMutation(id, () => api.recoveryStart(id));
  const check = useIncidentMutation(id, () => api.recoveryCheck(id));
  if (!rec) return <div className="skeleton h-24" />;
  const tone: Tone = rec.recovery_status === "recovered" ? "ok" : rec.recovery_status === "monitoring" ? "warn" : "neutral";
  const last = rec.history[rec.history.length - 1];
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2"><Badge tone={tone} dot className="capitalize">{rec.recovery_status.replace("_", " ")}</Badge>
        {last && <span className="text-[11.5px] text-muted">healthy checks in a row: <span className="num text-fg">{last.consecutive_healthy}/{rec.required}</span></span>}
        <span className="ml-auto flex gap-2">
          {rec.recovery_status === "not_started" && <button onClick={() => start.mutate(undefined)} className="flex h-8 items-center gap-1.5 rounded-md border border-line px-3 text-[12.5px] hover:bg-raised"><Play className="size-3.5" />Fix applied — start verifying</button>}
          <button onClick={() => check.mutate(undefined)} disabled={check.isPending} className="flex h-8 items-center gap-1.5 rounded-md border border-line px-3 text-[12.5px] hover:bg-raised disabled:opacity-50"><RotateCw className={cn("size-3.5", check.isPending && "animate-spin")} />Check now</button></span></div>
      {rec.latest.length === 0 ? <p className="text-[12px] text-muted">No recovery check has run. Recovery is declared only after {rec.required} consecutive checks show every signal back inside the normal range learned before the incident.</p> : (
        <table className="w-full text-[12px]"><thead><tr className="text-left"><th className="eyebrow py-1">Signal</th><th className="eyebrow py-1 text-right">Now</th><th className="eyebrow py-1 text-right">Learned normal range</th><th className="eyebrow py-1 text-right">State</th></tr></thead>
          <tbody className="divide-y divide-line">{rec.latest.map((s) => (
            <tr key={`${s.service}-${s.metric}`}><td className="py-1.5"><span className="font-medium">{s.service}</span> <span className="text-muted">{s.label}</span></td>
              <td className="num py-1.5 text-right">{s.current != null ? `${fmtNum(s.current, 2)} ${s.unit}` : "—"}</td>
              <td className="num py-1.5 text-right text-muted">{s.normal_low != null ? `${fmtNum(s.normal_low, 2)} – ${fmtNum(s.normal_high, 2)}` : "n/a"}</td>
              <td className="py-1.5 text-right"><span title={s.detail}><Badge tone={s.state === "healthy" ? "ok" : s.state === "unhealthy" ? "crit" : "neutral"}>{s.state}</Badge></span></td></tr>))}</tbody></table>
      )}
      {rec.latest.some((s) => s.state === "unverifiable") && <p className="text-[11.5px] text-dim">“Unverifiable” = no learned pre-incident range or no data. Recovery is never declared from missing data.</p>}
      {(start.error || check.error) && <ErrorState title="Recovery action failed" error={start.error ?? check.error} />}
    </div>
  );
}

/* ------------------------------------------------------------------ investigate button */
export function InvestigateControls({ id, inv, hasEvidence }: { id: string; inv?: InvestigationView; hasEvidence: boolean }) {
  const start = useIncidentMutation(id, () => api.startInvestigation(id));
  const collect = useIncidentMutation(id, () => api.collectEvidence(id));
  const started = inv && inv.status !== "not_started";
  return (
    <div className="flex flex-wrap items-center gap-2">
      {!hasEvidence && !started && <button onClick={() => collect.mutate(undefined)} disabled={collect.isPending} className="flex h-8 items-center gap-1.5 rounded-md border border-line px-3 text-[12.5px] hover:bg-raised disabled:opacity-50">
        {collect.isPending ? <Loader2 className="size-3.5 animate-spin" /> : <ExternalLink className="size-3.5" />}Retrieve evidence only</button>}
      {!started && <button onClick={() => start.mutate(undefined)} disabled={start.isPending} className="flex h-8 items-center gap-1.5 rounded-md border border-ai/40 bg-ai/10 px-3 text-[12.5px] text-ai hover:bg-ai/20 disabled:opacity-50">
        {start.isPending ? <Loader2 className="size-3.5 animate-spin" /> : <Play className="size-3.5" />}Start investigation</button>}
      {(start.error || collect.error) && <span className="text-[11.5px] text-crit">{errMsg(start.error ?? collect.error)}</span>}
      {inv && !inv.ai.available && !started && <span className="text-[11.5px] text-dim">Gemini is not configured: evidence is retrieved and reported, no hypotheses are generated.</span>}
    </div>
  );
}

