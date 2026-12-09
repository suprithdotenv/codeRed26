"use client";
import Link from "next/link";
import { AlertCircle, CheckCircle2, ChevronDown, CircleHelp, ListChecks, RotateCcw, ShieldCheck, Wrench } from "lucide-react";
import { useState, type ReactNode } from "react";
import { GeminiSparkle } from "@/components/ui/icons";
import { ServiceIcon } from "@/components/command/ServiceIcon";
import type { EvidenceItem, Hypothesis, IncidentDetail, InvestigationView, Remediation } from "@/lib/types";
import { cn, fmtTime } from "@/lib/utils";
import { EvidenceCard } from "./EvidenceCard";
import type { Prompt } from "./prompts";

/* ------------------------------------------------------------------ messages */
export function UserMessage({ prompt, note }: { prompt: Prompt; note?: string }) {
  return (
    <div className="g-in flex flex-col items-end" data-testid="user-message">
      <div className="max-w-[82%] whitespace-pre-wrap break-words rounded-[22px] rounded-tr-md bg-[#28292B] px-5 py-3 text-[15px] leading-relaxed text-fg">{prompt.text}</div>
      <div className="mt-1.5 pr-1 text-[11.5px] text-dim">{fmtTime(prompt.at)} UTC{note ? ` · ${note}` : ""}</div>
    </div>
  );
}

function AiAvatar({ busy }: { busy?: boolean }) {
  return (
    <span className="grid size-8 shrink-0 place-items-center rounded-full bg-[#25253b]" aria-hidden>
      <GeminiSparkle className={cn("size-[18px] text-ai", busy && "sparkle-glow")} strokeWidth={2} />
    </span>
  );
}

function AiTurn({ children, meta, busy }: { children: ReactNode; meta?: ReactNode; busy?: boolean }) {
  return (
    <div className="g-in flex gap-3.5" data-testid="assistant-message">
      <AiAvatar busy={busy} />
      <div className="min-w-0 flex-1 pt-1">
        <div className="mb-2 flex flex-wrap items-center gap-x-2.5 text-[13px]"><span className="font-semibold">TRACE AI</span>{meta && <span className="text-dim">{meta}</span>}</div>
        {children}
      </div>
    </div>
  );
}

/** Shown only while the backend reports the investigation as running; the details are what it actually reports. */
export function Thinking({ inv, evidenceCount, maxRounds }: { inv?: InvestigationView; evidenceCount: number; maxRounds?: number }) {
  const rounds = inv?.rounds.length ?? 0;
  return (
    <AiTurn busy meta="Investigating">
      <div className="flex items-center gap-2 text-[14.5px] text-muted" role="status">
        <span className="flex gap-1" aria-hidden>{[0, 1, 2].map((i) => <span key={i} className="g-dot size-1.5 rounded-full bg-ai" style={{ animationDelay: `${i * 0.15}s` }} />)}</span>
        {rounds ? `Analysing the evidence, round ${rounds}${maxRounds ? ` of up to ${maxRounds}` : ""}` : "Starting the investigation"}
      </div>
      {evidenceCount > 0 && <p className="mt-1.5 text-[12.5px] text-dim">{evidenceCount} evidence records retrieved for this incident so far.</p>}
    </AiTurn>
  );
}

export function ErrorTurn({ message, onRetry, retrying }: { message: string; onRetry: () => void; retrying: boolean }) {
  return (
    <AiTurn meta="Could not complete">
      <div className="rounded-2xl border border-crit/40 bg-crit-soft/50 px-4 py-3.5" role="alert">
        <div className="flex items-start gap-2.5 text-[14px]"><AlertCircle className="mt-0.5 size-4 shrink-0 text-crit" /><span className="min-w-0 break-words">{message}</span></div>
        <p className="mt-1.5 text-[12.5px] text-dim">No causes are shown because none were produced. Nothing was simulated.</p>
        <button type="button" onClick={onRetry} disabled={retrying} className="btn btn-secondary mt-3 h-9 rounded-full px-4"><RotateCcw className={cn("size-3.5", retrying && "animate-spin")} />{retrying ? "Retrying" : "Retry"}</button>
      </div>
    </AiTurn>
  );
}

export function NoticeTurn({ children }: { children: ReactNode }) {
  return <AiTurn><div className="text-[14.5px] leading-relaxed text-muted">{children}</div></AiTurn>;
}

/* ------------------------------------------------------------------ the structured answer */
const CONF: Record<string, number> = { low: 0.3, medium: 0.6, high: 0.9 };
const STATUS_WORD: Record<string, { word: string; cls: string }> = {
  supported: { word: "Supported", cls: "bg-ok-soft text-ok" }, needs_more_evidence: { word: "Needs more evidence", cls: "bg-warn-soft text-warn" },
  weak: { word: "Weak", cls: "bg-tint text-muted" }, contradicted: { word: "Contradicted", cls: "bg-crit-soft text-crit" },
};

function Section({ icon, title, children, open: initial = true, kind, testId }: { icon: ReactNode; title: string; children: ReactNode; open?: boolean; kind: "ai" | "observed" | "checked"; testId?: string }) {
  const [open, setOpen] = useState(initial);
  return (
    <section className="border-t border-line pt-4" data-testid={testId}>
      <button type="button" onClick={() => setOpen(!open)} aria-expanded={open} className="flex w-full items-center gap-2.5 text-left">
        {icon}<span className="text-[15px] font-semibold">{title}</span><Badge kind={kind} />
        <ChevronDown className={cn("ml-auto size-4 text-dim transition-transform", open && "rotate-180")} />
      </button>
      {open && <div className="mt-3">{children}</div>}
    </section>
  );
}
function Badge({ kind }: { kind: "ai" | "observed" | "checked" }) {
  if (kind === "ai") return <span className="inline-flex items-center gap-1 rounded-full bg-ai-soft px-2 py-0.5 text-[11px] font-semibold text-ai"><GeminiSparkle className="size-3" />AI generated</span>;
  if (kind === "checked") return <span className="inline-flex items-center gap-1 rounded-full bg-ok-soft px-2 py-0.5 text-[11px] font-semibold text-ok"><ShieldCheck className="size-3" />Checked by TRACE</span>;
  return <span className="rounded-full bg-evid-soft px-2 py-0.5 text-[11px] font-semibold text-evid">Observed telemetry</span>;
}

function HypothesisCard({ h, inv, index, incident, first }: { h: Hypothesis; inv: InvestigationView; index: Map<string, EvidenceItem>; incident: string; first: boolean }) {
  const [open, setOpen] = useState(first);
  const claims = inv.claims.filter((c) => c.hypothesis_rank === h.rank && c.type === "fact");
  const verified = claims.filter((c) => c.outcome === "VERIFIED").length;
  const conf = CONF[h.confidence.toLowerCase()];
  const st = STATUS_WORD[h.status] ?? { word: h.status.replace(/_/g, " "), cls: "bg-tint text-muted" };
  return (
    <li className="ai-card overflow-hidden" data-testid="hypothesis">
      <button type="button" onClick={() => setOpen(!open)} aria-expanded={open} className="flex w-full items-start gap-3.5 px-4 py-4 text-left">
        <span className="num mt-0.5 grid size-7 shrink-0 place-items-center rounded-full bg-ai-soft text-[13px] font-semibold text-ai">{h.rank}</span>
        <span className="min-w-0 flex-1">
          <span className="block text-[15.5px] font-semibold leading-snug">{h.cause}</span>
          <span className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[12.5px] text-muted">
            <span className="inline-flex items-center gap-2">Model confidence <b className="font-semibold capitalize text-fg">{h.confidence}</b>
              {conf != null && <span aria-hidden className="h-1 w-16 overflow-hidden rounded-full bg-[#303134]"><span className="block h-full rounded-full bg-ai" style={{ width: `${conf * 100}%` }} /></span>}</span>
            <span><b className="num font-semibold text-ok">{h.supporting_evidence.length}</b> supporting</span>
            <span><b className="num font-semibold text-crit">{h.contradicting_evidence.length}</b> contradicting</span>
            <span className={cn("rounded-full px-2 py-0.5 text-[11.5px] font-semibold", st.cls)}>{st.word}</span>
            {h.service && <span>points to <b className="font-medium text-fg">{h.service}</b></span>}
          </span>
        </span>
        <ChevronDown className={cn("mt-1 size-4 shrink-0 text-dim transition-transform", open && "rotate-180")} />
      </button>
      {open && (
        <div className="space-y-4 border-t border-line px-4 pb-4 pt-3.5">
          <div><div className="mb-1 flex items-center gap-2 text-[12px] font-semibold uppercase tracking-wide text-ai"><GeminiSparkle className="size-3" />Explanation</div>
            <p className="text-[14px] leading-relaxed text-fg/90">{h.reasoning}</p></div>
          <div>
            <div className="mb-2 text-[12px] font-semibold uppercase tracking-wide text-ok">Supporting evidence</div>
            {h.supporting_evidence.length ? <ul className="space-y-2">{h.supporting_evidence.map((e) => <EvidenceCard key={e} id={e} rec={index.get(e)} incident={incident} />)}</ul> : <p className="text-[13px] text-dim">The model cited no supporting records.</p>}
          </div>
          {h.contradicting_evidence.length > 0 && (
            <div><div className="mb-2 text-[12px] font-semibold uppercase tracking-wide text-crit">Contradicting evidence</div>
              <ul className="space-y-2">{h.contradicting_evidence.map((e) => <EvidenceCard key={e} id={e} rec={index.get(e)} incident={incident} against />)}</ul></div>
          )}
          {claims.length > 0 && <p className="flex items-center gap-2 text-[12.5px] text-muted"><ShieldCheck className="size-3.5 text-ok" />TRACE verified <b className="num font-semibold text-fg">{verified} of {claims.length}</b> factual claims in this hypothesis against the original records.</p>}
        </div>
      )}
    </li>
  );
}

/** The completed investigation, laid out as an answer: summary, hypotheses, affected services, next steps. Every part is
 *  backend data; AI output and observed telemetry are labelled as such. */
export function InvestigationAnswer({ inv, inc, index, remediations, incident }: {
  inv: InvestigationView; inc?: IncidentDetail; index: Map<string, EvidenceItem>; remediations: Remediation[]; incident: string;
}) {
  const top = inv.hypotheses[0];
  const sum = inv.verification_summary;
  const last = inv.rounds[inv.rounds.length - 1];
  const implicated = new Set(inv.hypotheses.map((h) => h.service).filter(Boolean) as string[]);
  const services = inc ? Array.from(new Set([inc.service, ...inc.related_services, ...inc.downstream_affected, ...implicated].filter(Boolean))) : Array.from(implicated);
  const proposals = remediations.filter((r) => r.source !== "engineer");

  return (
    <AiTurn meta={<>{last?.model ?? "Gemini"} · {inv.rounds.length} {inv.rounds.length === 1 ? "round" : "rounds"}{last ? ` · ${fmtTime(last.started_at)} UTC` : ""}</>}>
      <div className="space-y-4" data-testid="investigation-answer">
        <div data-testid="inv-summary">
          {top ? (
            <p className="text-[16px] leading-relaxed">
              The most likely cause is <b className="g-text-ai font-semibold">{top.cause}</b>{top.service ? <> in <b className="font-semibold">{top.service}</b></> : null}, with <b className="font-semibold">{top.confidence}</b> model confidence.
              {inv.hypotheses.length > 1 ? ` The model weighed ${inv.hypotheses.length} explanations.` : ""}
            </p>
          ) : <p className="text-[15px] text-muted">The model returned no hypotheses for this incident.</p>}
          {sum && sum.fact_claims > 0 && (
            <p className="mt-2 flex flex-wrap items-center gap-x-2 text-[13px] text-muted"><CheckCircle2 className="size-3.5 text-ok" />
              {sum.verified} of {sum.fact_claims} factual claims verified against the original records{sum.contradicted ? `, ${sum.contradicted} contradicted` : ""}{sum.invented_references ? <span className="text-crit">, {sum.invented_references} invented {sum.invented_references === 1 ? "reference" : "references"}</span> : null}.</p>
          )}
          {inc?.basic_summary && <p className="mt-2 rounded-xl bg-tint/70 px-3.5 py-2.5 text-[13px] text-muted"><span className="mr-1.5 rounded-full bg-evid-soft px-2 py-0.5 text-[11px] font-semibold text-evid">Detector</span>{inc.basic_summary}</p>}
        </div>

        {inv.hypotheses.length > 0 && (
          <Section icon={<GeminiSparkle className="size-4 text-ai" />} title="Root-cause hypotheses" kind="ai" testId="inv-hypotheses">
            <ol className="space-y-3">{inv.hypotheses.map((h, i) => <HypothesisCard key={h.rank} h={h} inv={inv} index={index} incident={incident} first={i === 0} />)}</ol>
          </Section>
        )}

        {services.length > 0 && (
          <Section icon={<ListChecks className="size-4 text-evid" />} title="Affected services" kind="observed" testId="inv-services">
            <ul className="flex flex-wrap gap-2">{services.map((s) => (
              <li key={s}><Link href={`/services/${s}?i=${incident}`} className={cn("inline-flex items-center gap-2 rounded-full border px-3 py-1.5 text-[13px] transition-colors hover:bg-hover", implicated.has(s) ? "border-ai/50" : "border-line")}>
                <ServiceIcon id={s} className="size-3.5 text-accent" />{s}
                {s === inc?.service && <span className="text-[11px] text-dim">origin</span>}{implicated.has(s) && <GeminiSparkle className="size-3 text-ai" aria-label="named by a hypothesis" />}</Link></li>))}</ul>
            <p className="mt-2 text-[12px] text-dim">From the incident record. A sparkle marks a service a hypothesis names.</p>
          </Section>
        )}

        {(proposals.length > 0 || inv.uncertainties.length > 0) && (
          <Section icon={<Wrench className="size-4 text-accent" />} title="Recommended next steps" kind="ai" testId="inv-next">
            {proposals.length > 0 && <ul className="space-y-2">{proposals.map((r) => (
              <li key={r.id} className="rounded-xl border border-line bg-tint/60 px-3.5 py-3 text-[13.5px]">
                <div className="flex flex-wrap items-center gap-2"><b className="font-semibold">{r.action}</b>
                  <span className={cn("rounded-full px-2 py-0.5 text-[11px] font-semibold", r.safety_verdict === "allowed" ? "bg-ok-soft text-ok" : r.safety_verdict === "blocked" ? "bg-crit-soft text-crit" : "bg-tint text-muted")}>safety check: {r.safety_verdict}</span></div>
                <p className="mt-1 text-muted">{r.rationale}</p>
                {r.command && <code className="id mt-2 block break-all rounded-lg bg-[#131314] px-2.5 py-1.5">{r.command}</code>}
              </li>))}</ul>}
            {inv.uncertainties.length > 0 && (
              <div className={cn(proposals.length > 0 && "mt-3")}>
                <div className="mb-1.5 flex items-center gap-2 text-[12.5px] font-medium text-muted"><CircleHelp className="size-3.5" />Still unresolved, worth checking next</div>
                <ul className="list-disc space-y-1 pl-5 text-[13.5px] text-fg/90">{inv.uncertainties.map((u) => <li key={u}>{u}</li>)}</ul>
              </div>
            )}
            <Link href={`/incidents/${incident}?tab=response`} className="mt-3 inline-block text-[13px] font-medium text-accent hover:underline">Decide on the incident</Link>
          </Section>
        )}
      </div>
    </AiTurn>
  );
}
