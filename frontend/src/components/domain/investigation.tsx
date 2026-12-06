"use client";
import { Check, Loader2, Minus, X } from "lucide-react";
import { useState } from "react";
import { Notice, Problem, Skeleton, Tag, TONE, type Tone } from "@/components/ui/primitives";
import { api, ApiError } from "@/lib/api";
import { useEvidence, useIncidentMutation, useInvestigation } from "@/lib/hooks";
import type { Claim, ClaimOutcome, EvidenceItem, Hypothesis, InvestigationView } from "@/lib/types";
import { cn, fmtNum, fmtTime } from "@/lib/utils";
import { SOURCE_LABEL } from "./evidence";

const errMsg = (e: unknown) => (e instanceof ApiError ? e.message : e instanceof Error ? e.message : String(e));
const OUTCOME: Record<ClaimOutcome, { tone: Tone; word: string }> = {
  VERIFIED: { tone: "ok", word: "Verified against the original records" },
  CONTRADICTED: { tone: "crit", word: "Contradicted by the original records" },
  NEEDS_MORE_EVIDENCE: { tone: "warn", word: "Needs more evidence" },
  UNVERIFIABLE: { tone: "neutral", word: "Cannot be verified" },
};
const CHECKS: [string, string][] = [["evidence_exists", "The cited record exists"], ["quote_matches", "The quoted text matches it"], ["value_matches", "The number matches it"], ["timestamp_fits", "The time fits the incident window"], ["supports", "The record supports the claim"]];

export function Outcome({ o }: { o: ClaimOutcome }) {
  const m = OUTCOME[o];
  const Icon = o === "VERIFIED" ? Check : o === "CONTRADICTED" ? X : Minus;
  return <span className={cn("inline-flex items-center gap-1.5 text-[13px] font-medium", TONE[m.tone].text)}><Icon className="size-3.5" strokeWidth={2.4} />{m.word}</span>;
}

/** A quoted piece of telemetry: always shown with its source and time, set on a solid rail because it is recorded fact. */
function Quote({ id, rec, tone = "neutral" }: { id: string; rec?: EvidenceItem; tone?: "neutral" | "crit" }) {
  return (
    <li className={cn("border-l-2 pl-3.5", tone === "crit" ? "border-crit" : "border-line-strong")}>
      <div className="flex flex-wrap items-center gap-x-2.5 text-[12.5px] text-dim">
        <span className="id text-fg">{id}</span>
        {rec ? <><span>{SOURCE_LABEL[rec.source] ?? rec.source}</span>{rec.service && <span>{rec.service}</span>}<span className="num">{fmtTime(rec.timestamp)}</span></> : <span className="text-crit">No such record exists. The model invented this reference.</span>}
      </div>
      {rec && <p className="mt-0.5 line-clamp-3 text-[13.5px]">{rec.content}</p>}
    </li>
  );
}

function ClaimRow({ c, index }: { c: Claim; index: Map<string, EvidenceItem> }) {
  const [open, setOpen] = useState(false);
  return (
    <li className="py-3">
      <button onClick={() => setOpen(!open)} aria-expanded={open} className="w-full text-left">
        <div className="text-[14px]">{c.text}</div>
        <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1"><Outcome o={c.outcome} /><span className="t-meta">{c.type === "causal" ? "A causal claim, so it can be supported but not proven" : "A factual claim"}</span><span className="t-meta text-accent">{open ? "Hide checks" : "Show checks"}</span></div>
      </button>
      {open && (
        <div className="mt-3 space-y-3 rounded-lg bg-tint p-4">
          <ul className="space-y-1.5">{CHECKS.map(([k, label]) => {
            const ck = c.checks[k];
            return (
              <li key={k} className="flex gap-2.5 text-[13px]">
                <span className={cn("mt-0.5 w-4 text-center", ck?.pass === true ? "text-ok" : ck?.pass === false ? "text-crit" : "text-dim")}>{ck?.pass === true ? "✓" : ck?.pass === false ? "✗" : "–"}</span>
                <span className="w-56 shrink-0 text-muted">{label}</span><span className="text-dim">{ck?.detail ?? "Not evaluated"}</span>
              </li>);
          })}</ul>
          {c.evidence_ids.length > 0 && <ul className="space-y-2.5 pt-1">{c.evidence_ids.map((e) => <Quote key={e} id={e} rec={index.get(e)} />)}</ul>}
        </div>
      )}
    </li>
  );
}

function HypothesisBlock({ h, inv, index }: { h: Hypothesis; inv: InvestigationView; index: Map<string, EvidenceItem> }) {
  const claims = inv.claims.filter((c) => c.hypothesis_rank === h.rank);
  const causal = claims.find((c) => c.type === "causal");
  const supported = causal?.checks.supports?.causal_status === "supported_hypothesis";
  return (
    <article className="border-t border-line pt-7 first:border-0 first:pt-0">
      <div className="flex gap-4">
        <span className="num font-display text-[28px] font-semibold leading-none text-line-strong">{h.rank}</span>
        <div className="min-w-0 flex-1 space-y-5">
          <header>
            <h3 className="font-display text-[19px] font-semibold leading-snug tracking-tight">{h.cause}</h3>
            <p className="t-meta mt-1 capitalize">Model confidence: {h.confidence}{h.service ? `, points to ${h.service}` : ""}</p>
          </header>

          <section aria-label="Model reasoning" className="rounded-r-lg border-l-2 border-dashed border-ai bg-ai-soft/60 px-4 py-3">
            <div className="text-[12.5px] font-medium text-ai">The model&apos;s reasoning</div>
            <p className="mt-1 text-[14px] text-fg/90">{h.reasoning}</p>
          </section>

          <section aria-label="Supporting evidence">
            <div className="mb-2.5 text-[12.5px] font-medium text-muted">Recorded evidence it cites</div>
            {h.supporting_evidence.length ? <ul className="space-y-3">{h.supporting_evidence.map((e) => <Quote key={e} id={e} rec={index.get(e)} />)}</ul> : <p className="text-[13.5px] text-dim">It cites no evidence.</p>}
            {h.contradicting_evidence.length > 0 && (<><div className="mb-2.5 mt-4 text-[12.5px] font-medium text-crit">Evidence that argues against it</div><ul className="space-y-3">{h.contradicting_evidence.map((e) => <Quote key={e} id={e} rec={index.get(e)} tone="crit" />)}</ul></>)}
          </section>

          <section aria-label="Verification">
            <div className="mb-1 flex flex-wrap items-center gap-x-3"><span className="text-[12.5px] font-medium text-muted">Checked by TRACE, without the model</span>{supported && <Tag tone="ok">Supported, not proven</Tag>}</div>
            {claims.length ? <ul className="divide-y divide-line">{claims.map((c) => <ClaimRow key={c.id} c={c} index={index} />)}</ul> : <p className="text-[13.5px] text-dim">No claims were extracted from this hypothesis.</p>}
          </section>
        </div>
      </div>
    </article>
  );
}

/** What an engineer needs to start or follow an investigation. */
export function InvestigateControls({ id, inv, hasEvidence }: { id: string; inv?: InvestigationView; hasEvidence: boolean }) {
  const start = useIncidentMutation(id, () => api.startInvestigation(id));
  const collect = useIncidentMutation(id, () => api.collectEvidence(id));
  const started = inv && inv.status !== "not_started";
  if (started) return null;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <button onClick={() => start.mutate(undefined)} disabled={start.isPending} className="btn btn-primary">{start.isPending && <Loader2 className="size-4 animate-spin" />}Start investigation</button>
      {!hasEvidence && <button onClick={() => collect.mutate(undefined)} disabled={collect.isPending} className="btn btn-secondary">{collect.isPending && <Loader2 className="size-4 animate-spin" />}Gather evidence only</button>}
      {(start.error || collect.error) && <span role="alert" className="text-[13px] text-crit">{errMsg(start.error ?? collect.error)}</span>}
    </div>
  );
}

export function InvestigationWorkspace({ id }: { id: string }) {
  const inv = useInvestigation(id);
  const ev = useEvidence(id);
  const index = new Map<string, EvidenceItem>((ev.data?.evidence ?? []).map((e) => [e.evidence_id, e]));
  const d = inv.data;
  if (inv.error) return <Problem error={inv.error} />;
  if (!d) return <Skeleton className="h-64" />;
  const sum = d.verification_summary;

  return (
    <div className="space-y-8">
      <InvestigateControls id={id} inv={d} hasEvidence={!!ev.data?.evidence.length} />
      {d.status === "not_started" && !d.ai.available && <Notice tone="accent">The AI model is not configured, so TRACE gathers and reports the evidence but cannot propose causes. Nothing is simulated.</Notice>}
      {d.status === "not_started" && d.ai.available && <p className="max-w-xl text-[14px] text-muted">Start an investigation to gather evidence from metrics, logs, traces and cluster events. The model then proposes causes, and TRACE checks every claim against the original records.</p>}
      {d.status === "running" && <div className="flex items-center gap-2.5 text-[14px] text-muted"><Loader2 className="size-4 animate-spin text-accent" />Gathering evidence and asking the model. This page updates by itself.</div>}
      {d.status === "unavailable" && (
        <Notice><div className="font-medium text-warn">The AI investigation could not run</div><p className="mt-0.5">{d.rounds[0]?.error ?? d.ai.detail}</p>
          <p className="mt-1 text-dim">No causes are shown because none were produced. The evidence and the rule-based summary remain available.</p></Notice>
      )}

      {d.status === "completed" && (
        <>
          <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-[13px] text-muted">
            <span className="inline-flex items-center gap-2"><span className="h-3 w-0 border-l-2 border-line-strong" />Solid line: recorded in your telemetry</span>
            <span className="inline-flex items-center gap-2"><span className="h-3 w-0 border-l-2 border-dashed border-ai" />Dashed violet: the model&apos;s interpretation</span>
            {sum && <span className="ml-auto text-fg"><span className="num font-medium">{sum.verified} of {sum.fact_claims}</span> factual claims verified{sum.invented_references > 0 && <span className="text-crit">, {sum.invented_references} invented {sum.invented_references === 1 ? "reference" : "references"}</span>}</span>}
          </div>
          <div className="space-y-7">{d.hypotheses.map((h) => <HypothesisBlock key={h.rank} h={h} inv={d} index={index} />)}</div>
          {d.uncertainties.length > 0 && <div><h3 className="t-h2 mb-2">What the model is unsure about</h3><ul className="list-disc space-y-1 pl-5 text-[14px] text-muted">{d.uncertainties.map((u) => <li key={u}>{u}</li>)}</ul></div>}
        </>
      )}

      {d.rounds.length > 0 && (
        <details className="text-[13.5px]">
          <summary className="cursor-pointer text-accent">How the investigation ran, {d.rounds.length} {d.rounds.length === 1 ? "round" : "rounds"}</summary>
          <ol className="mt-4 space-y-4">{d.rounds.map((r) => (
            <li key={r.round} className="border-l-2 border-line-strong pl-4">
              <div className="font-medium">Round {r.round} <span className="font-normal text-dim">{r.status}{r.model ? `, ${r.model}` : ""}</span></div>
              <div className="t-meta num">{r.input_tokens ?? "—"} tokens in, {r.output_tokens ?? "—"} out, {fmtNum(r.context_chars / 1000, 1)}k characters of context{r.retries ? `, ${r.retries} retries` : ""}</div>
              {r.error && <p className="mt-1 text-warn">{r.error}</p>}
              {r.evidence_requests.map((q, i) => (
                <div key={i} className="mt-1 flex gap-2 text-muted">{q.accepted ? <Check className="mt-0.5 size-3.5 shrink-0 text-ok" /> : <X className="mt-0.5 size-3.5 shrink-0 text-crit" />}
                  <span><span className="id">{String(q.request.source)}/{String(q.request.service)}{q.request.metric ? `/${q.request.metric}` : ""}</span>{" "}{q.accepted ? "validated and run by the backend" : `refused: ${q.reason}`}</span></div>))}
            </li>))}</ol>
          <p className="t-meta mt-3">Total {d.usage.input_tokens + d.usage.output_tokens} tokens, cost {d.usage.cost_usd != null ? `$${d.usage.cost_usd}` : "not computed"}.</p>
        </details>
      )}
    </div>
  );
}
