"use client";
import Link from "next/link";
import { AlertTriangle, Check, CircleDashed, ExternalLink, FileSearch, GitBranch, HelpCircle, Layers, ListChecks, Loader2, Microscope, ShieldCheck, ShieldX, Target, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { SeverityStatus, Tabs, Tag } from "@/components/ui/primitives";
import { rolesFromInvestigation, SOURCE_LABEL, SOURCES } from "@/lib/graph";
import { GeminiSparkle } from "@/components/ui/icons";
import { useEvidenceSources, useFollowUp, useRecovery, useRemediations, useTopology } from "@/lib/hooks";
import { classify } from "@/lib/remediation";
import type { EvidenceItem, IncidentDetail, InvestigationView, SourceName } from "@/lib/types";
import { cn, fmtTime } from "@/lib/utils";

const NO_SUM = { fact_claims: 0, verified: 0, contradicted: 0, needs_more_evidence: 0, unverifiable: 0, invented_references: 0, support_rate: null };
type S = "done" | "current" | "waiting" | "failed";

/** Real stages of one investigation, each derived from something the backend reports. No percentage: there is no honest one. */
export function InvestigationProgress({ id, inv }: { id: string; inv: InvestigationView }) {
  const src = useEvidenceSources(id);
  const round = inv.rounds[inv.rounds.length - 1];
  const collecting = !!src.data?.collecting;
  const running = inv.status === "running", done = inv.status === "completed", failed = inv.status === "unavailable";
  const built = !!round;                              // the backend creates the round row only after it has built the evidence package
  const sentChosen = round?.sources ?? null;
  const st = (n: number): [S, string] => {
    if (n === 1) return collecting ? ["current", "Reading the selected sources from Prometheus, Loki, Jaeger and Kubernetes"] : ["done", sentChosen ? `${round?.evidence_sent ?? "?"} records from ${sentChosen.map((s) => SOURCE_LABEL[s].short).join(", ")}` : "Collected"];
    if (n === 2) return built ? ["done", "Records that share a trace ID, service or time were linked in the request"] : collecting ? ["waiting", "Waits for collection"] : ["current", "Building the request"];
    if (n === 3) return built ? ["done", "Callers and callees of the services involved were added"] : ["waiting", "Waits for correlation"];
    if (n === 4) return failed && built ? ["failed", round?.error ?? "The request failed"] : done ? ["done", `${round?.model ?? "Gemini"} answered in ${((round?.duration_ms ?? 0) / 1000).toFixed(1)} s${round?.input_tokens ? `, ${round.input_tokens} tokens in` : ""}`] : built && running ? ["current", "Waiting for Gemini’s answer"] : ["waiting", "Waits for the request"];
    if (n === 5) return done ? ["done", `${(inv.verification_summary ?? NO_SUM).verified} of ${(inv.verification_summary ?? NO_SUM).fact_claims} factual claims verified against the stored records`] : ["waiting", "Runs after Gemini answers"];
    return done ? ["done", "Results are below"] : ["waiting", "Waits for validation"];
  };
  const stages = ["Collecting selected telemetry", "Correlating logs, metrics and traces", "Analyzing service dependencies", "Sending evidence to Gemini", "Validating evidence references", "Preparing investigation results"];
  return (
    <section className="card p-5" aria-label="Investigation progress" data-testid="inv-progress" data-status={inv.status}>
      <h2 className="flex items-center gap-2 text-[16px] font-semibold">{running ? <Loader2 className="size-4 animate-spin text-ai" /> : failed ? <AlertTriangle className="size-4 text-warn" /> : <Check className="size-4 text-ok" />}{running ? "Investigating with Gemini" : failed ? "The investigation could not finish" : "Investigation finished"}</h2>
      {/* Only what is real: the tiles are the sources actually sent, the line moves only while the backend says Gemini is working. */}
      <div className="mt-4 grid items-center gap-3 sm:grid-cols-[minmax(0,1fr)_72px_auto]" data-testid="handoff" data-active={running && built}>
        <ul className="grid grid-cols-2 gap-2" aria-label="Sources sent to Gemini">
          {SOURCES.map((sname) => {
            const sent = (sentChosen ?? SOURCES).includes(sname); const n = src.data?.sources.find((x) => x.source === sname)?.records ?? 0;
            return <li key={sname} data-testid="handoff-source" data-sent={sent} className={cn("rounded-lg border px-3 py-2 text-[12.5px]", sent && n > 0 ? "border-accent bg-accent-soft/40" : "border-line bg-tint/50 text-dim")}>
              <span className="block font-semibold">{SOURCE_LABEL[sname].short}</span><span className="num">{sent ? `${n} record${n === 1 ? "" : "s"}` : "not sent"}</span></li>;
          })}
        </ul>
        <svg viewBox="0 0 72 12" className="hidden h-3 w-full sm:block" aria-hidden><line x1="2" y1="6" x2="70" y2="6" stroke="currentColor" strokeWidth="2" strokeLinecap="round" className={cn(running && built ? "handoff-line text-ai" : done ? "text-ok" : "text-line-strong")} /></svg>
        <div className={cn("flex items-center gap-2 rounded-xl border-2 px-4 py-3 text-[14px] font-semibold", failed ? "border-warn/50" : done ? "border-ok/50" : "border-ai/50")}><GeminiSparkle className="size-5 text-ai" />{failed ? "Gemini did not answer" : done ? "Gemini answered" : built ? "Gemini is investigating" : "Preparing the request"}</div>
      </div>
      <ol className="mt-4 space-y-3">
        {stages.map((name, i) => {
          const [s, note] = st(i + 1);
          return (
            <li key={name} className="flex gap-3" data-testid="inv-stage" data-stage={i + 1} data-state={s}>
              <span className={cn("grid size-7 shrink-0 place-items-center rounded-full", s === "done" ? "bg-ok-bright text-white" : s === "current" ? "bg-accent text-white" : s === "failed" ? "bg-crit text-white" : "bg-tint text-dim")}>
                {s === "done" ? <Check className="size-3.5" strokeWidth={3} /> : s === "current" ? <Loader2 className="size-3.5 animate-spin" /> : s === "failed" ? <X className="size-3.5" strokeWidth={3} /> : <CircleDashed className="size-3.5" />}</span>
              <span className="min-w-0 leading-snug"><span className={cn("block text-[14px] font-semibold", s === "waiting" && "text-muted")}>{name}</span><span className={cn("block text-[13px]", s === "failed" ? "text-warn" : "text-muted")}>{note}</span></span>
            </li>);
        })}
      </ol>
      <p className="t-meta mt-4">Each step turns green only when the backend reports it. Steps 2 and 3 happen inside the request builder, so they complete together once the request exists.</p>
    </section>
  );
}

const Label = ({ children }: { children: React.ReactNode }) => <dt className="text-[12px] font-semibold uppercase tracking-wide text-dim">{children}</dt>;

/** One section of the report: a lettered heading and its body, separated from the next by a rule. */
function Sec({ letter, title, hint, id, testId, hidden, children }: { letter: string; title: string; hint?: string; id?: string; testId?: string; hidden?: boolean; children: React.ReactNode }) {
  return (
    <section aria-label={title} id={id} data-testid={testId} hidden={hidden} className="border-t border-line px-5 py-5 first:border-t-0 sm:px-6 [&[hidden]]:hidden">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
        <span aria-hidden className="grid size-6 place-items-center rounded-md bg-tint text-[12px] font-semibold text-muted">{letter}</span>
        <h3 className="text-[15px] font-semibold">{title}</h3>
        {hint && <span className="text-[12.5px] text-dim">{hint}</span>}
      </div>
      <div className="mt-3 text-[14px]">{children}</div>
    </section>
  );
}

type Verdict = { key: "confirmed" | "probable" | "inconclusive" | "insufficient"; label: string; tone: "ok" | "warn" | "crit"; why: string };
/** confirmed = an engineer confirmed it; probable = Gemini is not unsure, nothing contradicts it and its factual claims check out; otherwise inconclusive. */
function verdictOf(inv: InvestigationView, engineer: string | null | undefined, rejected: boolean, gapSources = 0, citedCount = 99): Verdict {
  const top = inv.hypotheses[0]; const sum = inv.verification_summary ?? NO_SUM;
  if (engineer && engineer !== "reject" && !rejected) return { key: "confirmed", label: "Confirmed by an engineer", tone: "ok", why: "An engineer reviewed this diagnosis and confirmed or corrected it." };
  if (rejected || sum.contradicted > 0 || sum.invented_references > 0) return { key: "inconclusive", label: sum.contradicted > 0 ? "Contradicted by evidence" : "Inconclusive", tone: "crit", why: sum.contradicted > 0 ? `${sum.contradicted} claim(s) were contradicted by the stored evidence.` : sum.invented_references > 0 ? "Gemini cited evidence that does not exist." : "An engineer rejected this diagnosis." };
  // Insufficient evidence is an outcome, not a failure: the model could not support a cause AND the telemetry it was given is genuinely incomplete.
  if ((top.status === "needs_more_evidence" || top.status === "weak" || top.confidence === "low") && gapSources >= 2 && citedCount <= 3)
    return { key: "insufficient", label: "Insufficient evidence", tone: "warn", why: `The evidence available does not establish a cause: ${gapSources} of the 4 telemetry sources were unavailable or empty, and only ${citedCount} record${citedCount === 1 ? " is" : "s are"} cited.` };
  const causalOpen = inv.claims.some((c) => c.hypothesis_rank === 1 && c.type === "causal" && c.outcome === "NEEDS_MORE_EVIDENCE");
  if (causalOpen && sum.verified > 0) return { key: "inconclusive", label: "Cause not established", tone: "warn", why: `The ${sum.verified} factual claim(s) were verified, but the claim that this caused the incident needs more evidence. Treat the observations as fact and the cause as open.` };
  if (top.confidence === "low" || top.status === "weak" || top.status === "needs_more_evidence" || sum.verified === 0 && sum.fact_claims > 0) return { key: "inconclusive", label: "Inconclusive", tone: "warn", why: "The evidence does not yet establish this cause; Gemini or TRACE's checks leave it open." };
  return { key: "probable", label: "Hypothesis, not confirmed", tone: "warn", why: `${sum.verified} of ${sum.fact_claims} factual claims were verified against stored records. This is a supported hypothesis, not a proven cause.` };
}

type FocusKey = "hyp" | "evidence" | "propagation" | "impact" | "alternatives" | "gaps" | "actions";
type RoleFilter = "all" | "supports" | "contradicts";

export function InvestigationReport({ id, inc, inv, evidence, onFocusService, focus }: {
  id: string; inc?: IncidentDetail; inv: InvestigationView; evidence: EvidenceItem[]; onFocusService?: (service: string) => void; focus?: string | null;
}) {
  const top = inv.hypotheses[0];
  const topo = useTopology();
  const rem = useRemediations(id);
  const fu = useFollowUp(id);
  const rec = useRecovery(id);
  const srcs = useEvidenceSources(id);
  const index = useMemo(() => new Map(evidence.map((e) => [e.evidence_id, e])), [evidence]);
  const ids = useMemo(() => new Set((topo.data?.nodes ?? []).map((n) => n.id)), [topo.data]);
  const mr = useMemo(() => rolesFromInvestigation(inv, ids, id), [inv, ids, id]);
  const role = useMemo(() => {                                   // how each cited record relates to the leading hypothesis
    const m = new Map<string, "supports" | "contradicts" | "context">();
    inv.hypotheses.forEach((h, k) => { h.supporting_evidence.forEach((e) => k === 0 && m.set(e, "supports")); h.contradicting_evidence.forEach((e) => k === 0 && m.set(e, "contradicts")); });
    return m;
  }, [inv]);
  const why = useMemo(() => {                                    // "why it matters" = the verified claims that cite the record
    const m = new Map<string, { text: string; outcome: string }[]>();
    inv.claims.filter((c) => c.hypothesis_rank === 1).forEach((c) => c.evidence_ids.forEach((e) => m.set(e, [...(m.get(e) ?? []), { text: c.text, outcome: c.outcome }])));
    return m;
  }, [inv]);
  const cited = useMemo(() => {
    const set = new Set<string>(inv.hypotheses.flatMap((h) => [...h.supporting_evidence, ...h.contradicting_evidence]));
    inv.claims.forEach((c) => c.evidence_ids.forEach((e) => set.add(e)));
    return [...set].map((e) => index.get(e)).filter((r): r is EvidenceItem => !!r).sort((a, b) => a.timestamp.localeCompare(b.timestamp));
  }, [inv, index]);
  const invented = [...new Set(inv.hypotheses.flatMap((h) => [...h.supporting_evidence, ...h.contradicting_evidence]))].filter((e) => !index.has(e));
  const sent: SourceName[] | null = inv.rounds[inv.rounds.length - 1]?.sources ?? null;
  const firstTab = SOURCES.find((s) => cited.some((c) => c.source === s)) ?? "prometheus";
  const [tab, setTab] = useState<SourceName>(firstTab);
  // What the engineer is looking at: one section at a time (a tile), or all of them. Opened evidence rows are remembered.
  const [detailed, setDetailed] = useState(false);          // the report opens as a short summary; the full report is one click away
  const [fk, setFk] = useState<FocusKey | null>(null);
  const [rf, setRf] = useState<RoleFilter>("all");
  const [openEv, setOpenEv] = useState<Set<string>>(new Set());
  const [scrollTo, setScrollTo] = useState<{ id: string; n: number } | null>(null);
  useEffect(() => {   // after the section and row are shown, bring the requested record into view (no state is set here)
    if (scrollTo) document.getElementById(scrollTo.id)?.scrollIntoView({ behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "center" });
  }, [scrollTo]);
  if (!top) return null;
  const nodes = topo.data?.nodes ?? [];
  const label = (sid: string) => nodes.find((n) => n.id === sid)?.label ?? sid;
  const rounds = inv.rounds.filter((r) => r.status === "completed");
  const last = rounds[rounds.length - 1];
  const proposals = rem.data ?? [];
  const sum = inv.verification_summary ?? NO_SUM;
  const nonOk = (srcs.data?.sources ?? []).filter((s) => s.status && s.status !== "records");
  const v = verdictOf(inv, inc?.engineer_decision, inc?.engineer_decision === "reject", nonOk.length, cited.length);
  const tabItems = cited.filter((c) => c.source === tab && (rf === "all" || (role.get(c.evidence_id) ?? "context") === rf));
  const symptom = top.symptoms?.[0];
  const pending = fu.data?.pending ?? [];
  const nextStep = pending.length && fu.data?.can_continue ? "Gemini asked for more evidence. Review the request below and fetch it, or decide now."
    : v.key === "insufficient" ? "Add the missing evidence, or ask Gemini a question, in the investigation rounds below."
      : !inc?.engineer_decision ? "Confirm or correct this diagnosis in the engineer review below."
        : proposals.some((p) => p.status === "proposed") ? "Review the proposed action in the engineer review below." : proposals.some((p) => p.status === "approved") ? "Apply the approved change yourself, then mark it applied." : "No action is proposed. Decide whether more investigation is needed.";
  const gaps = [...(top.uncertainty ? [top.uncertainty] : []), ...inv.uncertainties.filter((u) => u !== top.uncertainty)];
  const realGaps = gaps.filter((u) => !/^(none|no\b)/i.test(u.trim()));
  const needMore = inv.claims.filter((c) => c.hypothesis_rank === 1 && c.outcome === "NEEDS_MORE_EVIDENCE");
  const metricsCited = cited.filter((c) => c.source === "prometheus" && c.value != null);
  const unhealthy = nodes.filter((n) => n.health === "degraded" || n.health === "failing");
  const affected = top.affected_services ?? [];
  const alternatives = inv.hypotheses.slice(1);
  const supportN = top.supporting_evidence.filter((e) => index.has(e)).length, contraN = top.contradicting_evidence.filter((e) => index.has(e)).length;
  const gapN = realGaps.length + needMore.length + nonOk.length;
  const causalOpen = inv.claims.some((c) => c.hypothesis_rank === 1 && c.type === "causal" && c.outcome === "NEEDS_MORE_EVIDENCE");
  const confidenceWhy = `Gemini rates this ${top.confidence}. TRACE checked ${sum.fact_claims} factual claim${sum.fact_claims === 1 ? "" : "s"} against the stored records and ${sum.verified} held up${causalOpen ? "; whether this CAUSED the incident cannot be verified from the records alone" : ""}.${nonOk.length ? ` ${nonOk.length} of 4 telemetry sources were unavailable or empty.` : ""}`;
  const show = (...k: FocusKey[]) => fk === null || k.includes(fk);
  const pick = (k: FocusKey, f: RoleFilter = "all") => { if (fk === k && rf === f) { setFk(null); setRf("all"); return; } setFk(k); setRf(f); if (k === "evidence" && f !== "all") { const first = cited.find((c) => (role.get(c.evidence_id) ?? "context") === f); if (first) setTab(first.source); } };
  const openEvidence = (evId: string) => {
    const r = index.get(evId); if (!r) return;
    setFk("evidence"); setRf("all"); setTab(r.source); setOpenEv((p) => new Set(p).add(evId)); setScrollTo({ id: `ev-${evId}`, n: Date.now() });
  };
  const EvChip = ({ e, tone = "evid" }: { e: string; tone?: "evid" | "crit" }) => index.has(e)
    ? <button type="button" onClick={() => openEvidence(e)} className={cn("id mr-1.5 rounded px-1.5 py-0.5 text-[12.5px] hover:underline", tone === "crit" ? "bg-crit-soft text-crit" : "bg-evid-soft text-evid")} title="Open this record" data-testid="ev-chip">{e}</button>
    : <span className="id mr-1.5 text-crit" title="No such record exists">{e}</span>;
  const svcChip = (sv: string, extra?: React.ReactNode) => (
    <span className="inline-flex items-center overflow-hidden rounded-md border border-line text-[13px]" data-testid="svc-chip">
      <button type="button" onClick={() => onFocusService?.(sv)} aria-pressed={focus === sv} className={cn("px-2.5 py-1 font-medium hover:bg-tint", focus === sv && "bg-accent-soft text-accent")} title="Highlight this service on the dependency map">{label(sv)}</button>
      {extra}
      <Link href={`/services/${sv}?i=${id}`} aria-label={`Open ${label(sv)} details`} className="border-l border-line px-1.5 py-1.5 text-dim hover:text-accent"><ExternalLink className="size-3" /></Link>
    </span>
  );
  const tiles: { k: FocusKey; f?: RoleFilter; icon: typeof Target; title: string; count: string; tone?: string }[] = [
    { k: "hyp", icon: Target, title: "Primary hypothesis", count: v.label },
    { k: "evidence", f: "supports", icon: ShieldCheck, title: "Supporting evidence", count: `${supportN} record${supportN === 1 ? "" : "s"}` },
    { k: "evidence", f: "contradicts", icon: ShieldX, title: "Contradictory evidence", count: contraN ? `${contraN} record${contraN === 1 ? "" : "s"}` : "none cited" },
    { k: "propagation", icon: GitBranch, title: "Failure propagation", count: affected.length ? `${affected.length} service${affected.length === 1 ? "" : "s"}` : "none named" },
    { k: "impact", icon: Layers, title: "Impact assessment", count: metricsCited.length ? `${metricsCited.length} measured` : "nothing measured" },
    { k: "alternatives", icon: Microscope, title: "Alternative hypotheses", count: alternatives.length ? String(alternatives.length) : "none offered" },
    { k: "gaps", icon: HelpCircle, title: "Evidence gaps", count: gapN ? String(gapN) : "none reported" },
    { k: "actions", icon: ListChecks, title: "Next actions", count: `${proposals.length || "no"} recommendation${proposals.length === 1 ? "" : "s"}` },
  ];

  const model = last?.model ?? rounds[0]?.model ?? null;
  const records = (srcs.data?.sources ?? []).reduce((a, x) => a + x.records, 0);
  const openRec = proposals.find((p) => p.status === "proposed");
  const recoItem = openRec ?? proposals.find((p) => p.status === "approved") ?? proposals.find((p) => p.status === "applied");
  return (
    <div className={cn("grid gap-5", detailed && "xl:grid-cols-[minmax(0,1fr)_320px]")} data-testid="report-layout" data-detailed={detailed}>
    <article className="card min-w-0 overflow-hidden" data-testid="inv-report" aria-label="Gemini investigation report" data-verdict={v.key}>
      {detailed && (
      <div className="grid grid-cols-2 gap-x-6 gap-y-2 border-b border-line bg-tint/50 px-5 py-3 text-[12.5px] sm:grid-cols-4 lg:grid-cols-7 sm:px-6" data-testid="report-strip">
        <div><Label>Incident</Label><dd className="mt-0.5 font-medium"><span className="id">{id}</span></dd></div>
        <div className="col-span-2 sm:col-span-3 lg:col-span-2"><Label>Title</Label><dd className="mt-0.5 truncate font-medium" title={inc?.title}>{inc?.title ?? "—"}</dd></div>
        <div><Label>Severity</Label><dd className="mt-0.5 font-medium capitalize">{inc?.severity ?? "—"}</dd></div>
        <div><Label>Status</Label><dd className="mt-0.5 font-medium">{v.label}</dd></div>
        <div><Label>Model · round</Label><dd className="mt-0.5 font-medium">{model ?? "—"} · {rounds.length}/{fu.data?.max_rounds ?? 3}</dd></div>
        <div><Label>Evidence records</Label><dd className="mt-0.5 font-medium">{records}{sent ? ` (${sent.length} source${sent.length === 1 ? "" : "s"} sent)` : ""}</dd></div>
      </div>
      )}
      <header className="px-5 py-5 sm:px-6" data-testid="report-header">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[12.5px] text-muted">
          <span className="inline-flex items-center gap-1.5 font-semibold uppercase tracking-wide text-ai"><GeminiSparkle className="size-3.5" />Gemini investigation report</span>
          <span className="id">{id}</span>
          {inc && <SeverityStatus severity={inc.severity} />}
          <span data-testid="report-rounds">Round {rounds.length} of {fu.data?.max_rounds ?? 3}</span>
          {last && <span className="num">Updated {fmtTime(last.started_at)}</span>}
        </div>

        {v.key === "insufficient" && (
          <div role="status" data-testid="insufficient-banner" className="mt-4 rounded-xl border-2 border-warn/60 bg-warn-soft px-4 py-3.5">
            <div className="flex items-center gap-2 text-[15px] font-bold uppercase tracking-wide text-warn"><FileSearch className="size-5" />Insufficient evidence — root cause not established</div>
            <p className="mt-1 text-[13.5px]">This is a result, not a failure. {v.why} Gemini did not commit to a cause; what it could and could not establish is below, with the evidence that would settle it.</p>
          </div>
        )}

        {/* the primary hypothesis: the visual centre of the page */}
        <div className="mt-4 grid gap-5 rounded-xl border border-line bg-tint/40 p-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,300px)]" data-testid="primary-hypothesis">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2"><span data-testid="diagnosis-status"><Tag tone={v.tone} className="px-2.5 py-1 text-[12.5px] font-semibold uppercase tracking-wide">{v.label}</Tag></span><span className="text-[12.5px] text-dim">Primary hypothesis</span></div>
            <h2 className="mt-2.5 text-[22px] font-semibold leading-snug tracking-tight text-fg" data-testid="report-headline">{top.cause}</h2>
            <p className="mt-3 text-[13.5px] text-muted" data-testid="confidence-why"><b className="font-semibold capitalize text-fg">Confidence: {top.confidence}.</b> {confidenceWhy}</p>
          </div>
          <dl className="grid grid-cols-2 gap-x-4 gap-y-3 text-[13.5px] lg:grid-cols-1" data-testid="hypothesis-facts">
            <div><Label>Affected service</Label><dd className="mt-1">{top.service ? svcChip(top.service) : <span className="text-muted">No service named</span>}</dd></div>
            <div><Label>Confidence</Label><dd className="mt-1 font-medium capitalize">{top.confidence} <span className="font-normal normal-case text-dim">(Gemini’s rating)</span></dd></div>
            <div><Label>Evidence</Label><dd className="mt-1"><b className="num font-semibold text-ok">{supportN}</b> supporting · <b className={cn("num font-semibold", contraN ? "text-crit" : "text-dim")}>{contraN}</b> contradicting</dd></div>
          </dl>
        </div>

        {/* the short report: one recommended action, then a way to the full report */}
        <div className="mt-4 rounded-xl border border-accent/25 bg-accent-soft/40 p-5" data-testid="report-recommendation">
          <div className="flex flex-wrap items-center justify-between gap-2"><Label>Recommended action</Label>
            {recoItem && <span className="flex gap-1.5 text-[12px]"><Tag tone="neutral">{recoItem.source === "gemini" ? "Gemini" : recoItem.source === "rules" ? "Rule-based" : "Engineer"}</Tag><Tag tone={recoItem.command ? "accent" : "neutral"}>{recoItem.command ? "Runnable change" : "Guidance"}</Tag></span>}</div>
          {recoItem ? (
            <>
              <p className="mt-1.5 text-[17px] font-semibold leading-snug" data-testid="reco-action">{recoItem.action}</p>
              {recoItem.rationale && <p className="mt-1.5 line-clamp-3 text-[14px] text-muted" data-testid="reco-why">{recoItem.rationale}</p>}
              {recoItem.expected_outcome && <p className="mt-1.5 text-[13.5px]"><b className="font-medium">Expected result:</b> <span className="text-muted">{recoItem.expected_outcome}</span></p>}
              <a href="#engineer-review" className="btn btn-primary mt-3.5" data-testid="reco-review">Review and decide</a>
            </>
          ) : <p className="mt-1.5 text-[14px] text-muted" data-testid="reco-pending">{rem.isLoading ? "Preparing a recommendation…" : "No recommendation has been produced yet."}</p>}
        </div>
        <p className="mt-3 text-[13.5px] text-muted" data-testid="next-step"><b className="font-medium text-fg">Next:</b> {nextStep}</p>
        <button type="button" onClick={() => setDetailed((d) => !d)} aria-expanded={detailed} className="btn btn-secondary mt-4" data-testid="toggle-detail">{detailed ? "Hide the detailed report" : "View the detailed report"}</button>
        {detailed && (
          <>
        <dl className="mt-4 grid gap-x-8 gap-y-3 text-[13.5px] sm:grid-cols-2 lg:grid-cols-5" data-testid="at-a-glance">
            <div><Label>What happened</Label><dd className="mt-1">{symptom ?? top.cause}</dd></div>
            <div><Label>Where</Label><dd className="mt-1 font-medium">{top.service ? <Link href={`/services/${top.service}?i=${id}`} className="hover:text-accent">{label(top.service)}</Link> : "No service named"}</dd></div>
            <div><Label>Confidence</Label><dd className="mt-1"><b className="font-medium capitalize">{top.confidence}</b> <span className="text-dim">(Gemini’s own rating)</span></dd></div>
            <div><Label>Evidence</Label><dd className="mt-1">{cited.length} cited record{cited.length === 1 ? "" : "s"}{sum.fact_claims > 0 ? `, ${sum.verified} of ${sum.fact_claims} factual claims verified` : ""}</dd></div>
            <div><Label>Next</Label><dd className="mt-1 font-medium text-accent">{nextStep}</dd></div>
          </dl>

          <nav aria-label="Explore the investigation" className="mt-5" data-testid="report-tiles">
            <ul className="grid grid-cols-2 gap-2 md:grid-cols-4">
              {tiles.map((t) => {
                const on = fk === t.k && (t.k !== "evidence" || rf === (t.f ?? "all"));
                return (
                  <li key={t.title}><button type="button" aria-pressed={on} onClick={() => pick(t.k, t.f)} data-testid={`tile-${t.k}${t.f ? `-${t.f}` : ""}`}
                    className={cn("flex h-full w-full items-start gap-2.5 rounded-lg border px-3 py-2.5 text-left transition-colors", on ? "border-accent bg-accent-soft" : "border-line bg-surface hover:border-line-strong hover:bg-tint/60")}>
                    <t.icon className={cn("mt-0.5 size-4 shrink-0", on ? "text-accent" : "text-dim")} aria-hidden />
                    <span className="min-w-0"><span className="block text-[13px] font-semibold leading-tight">{t.title}</span><span className="mt-0.5 block truncate text-[12px] text-muted">{t.count}</span></span>
                  </button></li>);
              })}
            </ul>
            {fk && <p className="mt-2 text-[12.5px] text-muted">Showing one section. <button type="button" onClick={() => { setFk(null); setRf("all"); }} className="font-medium text-accent hover:underline" data-testid="show-all-sections">Show every section</button></p>}
          </nav>
          </>
        )}
      </header>

      {detailed && (
      <>
      <Sec letter="A" title="Executive summary" testId="sec-summary" hidden={!show("hyp")}>
        <p className="leading-relaxed" data-testid="exec-summary">
          {inc ? <><b className="font-medium">{inc.title}</b> was raised on <b className="font-medium">{inc.service}</b> as {inc.severity}. </> : null}
          After {rounds.length} investigation round{rounds.length === 1 ? "" : "s"} Gemini {v.key === "inconclusive" ? "could not establish" : "points to"} {top.service ? <b className="font-medium">{label(top.service)}</b> : "no specific service"} as the likely origin.
          {" "}{v.why}
        </p>
      </Sec>

      <Sec letter="B" title="Root-cause assessment" testId="inv-root-cause" hidden={!show("hyp")}>
        <div className="flex flex-wrap items-center gap-2"><Tag tone={v.tone}>{v.label}</Tag>
          {sum.fact_claims > 0 && <span className="text-[13px] text-muted"><span className="num font-medium text-fg">{sum.verified} of {sum.fact_claims}</span> factual claims verified against stored evidence</span>}</div>
        <p className="mt-3 text-[16px] text-fg font-semibold leading-snug">{top.cause}</p>
        <dl className="mt-3 grid gap-x-8 gap-y-3 sm:grid-cols-3">
          <div><Label>Suspected root-cause service</Label><dd className="mt-1 font-medium" data-testid="rc-service">{top.service ? <Link href={`/services/${top.service}?i=${id}`} className="hover:text-accent">{label(top.service)}</Link> : "Root cause undetermined"}</dd></div>
          <div><Label>Model confidence</Label><dd className="mt-1 font-medium capitalize" data-testid="rc-confidence">{top.confidence}</dd></div>
          <div><Label>Supporting evidence</Label><dd className="mt-1 flex flex-wrap gap-1.5">{top.supporting_evidence.length ? top.supporting_evidence.map((e) => <EvChip key={e} e={e} />) : <span className="text-dim">none cited</span>}</dd></div>
        </dl>
        <div className="mt-3 rounded-lg border-l-2 border-dashed border-ai bg-ai-soft/60 px-4 py-3"><div className="text-[12.5px] font-medium text-ai">Why Gemini believes this</div><p className="mt-1 leading-relaxed">{top.reasoning}</p></div>
        {top.contradicting_evidence.length > 0 && <p className="mt-3 text-[13.5px]" data-testid="rc-contradicting"><b className="font-medium text-crit">Contradicting evidence:</b> {top.contradicting_evidence.map((e) => <EvChip key={e} e={e} tone="crit" />)}</p>}
        {(top.uncertainty || inv.uncertainties.length > 0) && <div className="mt-3" data-testid="rc-uncertainty"><Label>What is still uncertain</Label><ul className="mt-1 list-disc space-y-0.5 pl-5 text-[13.5px]">{gaps.map((u, i) => <li key={i}>{u}</li>)}</ul></div>}
        {invented.length > 0 && <p className="mt-3 text-[13.5px] text-crit" role="alert">Gemini cited {invented.join(", ")}, which {invented.length === 1 ? "does" : "do"} not exist in the stored evidence. TRACE rejected {invented.length === 1 ? "that reference" : "those references"} and the map draws no cause.</p>}
      </Sec>

      <Sec letter="C" title="Evidence and observations" hint={`${sent ? `Sent to Gemini: ${sent.map((s) => SOURCE_LABEL[s].short).join(", ")}.` : "All sources were sent."} Click a row to inspect the record.`} testId="sec-evidence" hidden={!show("evidence")}>
        <Tabs label="Evidence source" value={tab} onChange={setTab} tabs={SOURCES.map((s) => ({ id: s, label: SOURCE_LABEL[s].short === "Cluster events" ? "Kubernetes events" : SOURCE_LABEL[s].short, count: cited.filter((c) => c.source === s).length }))} />
        <ul className="mt-3 divide-y divide-line rounded-lg border border-line" data-testid="inv-evidence-list" data-source={tab}>
          {tabItems.map((r) => {
            const rl = role.get(r.evidence_id) ?? "context"; const cl = why.get(r.evidence_id) ?? [];
            return (
              <li key={r.evidence_id} id={`ev-${r.evidence_id}`} data-testid="inv-evidence" data-role={rl}>
                <details className="group" open={openEv.has(r.evidence_id)} onToggle={(e) => { const o = (e.currentTarget as HTMLDetailsElement).open; setOpenEv((p) => { if (p.has(r.evidence_id) === o) return p; const n = new Set(p); if (o) n.add(r.evidence_id); else n.delete(r.evidence_id); return n; }); }}>
                  <summary className="grid cursor-pointer list-none grid-cols-[auto_1fr_auto] items-start gap-x-3 gap-y-1 px-3.5 py-2.5 hover:bg-tint/60">
                    <span className="id rounded bg-evid-soft px-1.5 py-0.5 text-[12.5px] text-evid">{r.evidence_id}</span>
                    <span className="min-w-0"><span className="line-clamp-2 text-[13.5px] [overflow-wrap:anywhere]">{r.content}</span>
                      <span className="mt-0.5 block text-[12px] text-dim">{SOURCE_LABEL[r.source].short}{r.service ? ` · ${r.service}` : ""} · <span className="num">{fmtTime(r.timestamp)}</span></span></span>
                    <Tag tone={rl === "supports" ? "ok" : rl === "contradicts" ? "crit" : "neutral"}>{rl === "supports" ? "Supports" : rl === "contradicts" ? "Contradicts" : "Context"}</Tag>
                  </summary>
                  <div className="space-y-2 border-t border-line bg-tint/40 px-3.5 py-3 text-[13px]">
                    <p className="whitespace-pre-wrap break-words [overflow-wrap:anywhere]">{r.content}</p>
                    {cl.length > 0 && <div><Label>Why it matters</Label><ul className="mt-1 space-y-0.5">{cl.map((c, i) => <li key={i}><span className={c.outcome === "VERIFIED" ? "text-ok" : c.outcome === "CONTRADICTED" ? "text-crit" : "text-warn"}>{c.outcome.replace(/_/g, " ").toLowerCase()}</span>: {c.text}</li>)}</ul></div>}
                    <div className="flex flex-wrap gap-x-4 gap-y-1 text-[12px] text-dim"><span>Round {r.round}</span>{r.trace_id && <span className="id">trace {r.trace_id.slice(0, 12)}…</span>}<span className="id break-all">{r.query}</span></div>
                    <Link href={`/evidence?incident=${id}&ev=${r.evidence_id}`} className="text-[12.5px] font-medium text-accent hover:underline">Open in the evidence explorer</Link>
                  </div>
                </details>
              </li>
            );
          })}
        </ul>
        {!tabItems.length && <p className="mt-3 text-[13.5px] text-muted" data-testid="inv-evidence-empty">Gemini cited no {SOURCE_LABEL[tab].short.toLowerCase()} record{sent && !sent.includes(tab) ? `. This source was not sent to Gemini.` : ". Absence of a citation is not evidence that nothing happened there."}</p>}
      </Sec>

      <Sec letter="D" title="Failure propagation" hint="Observed means a cited record is about that service; inferred means Gemini named it from the call graph." testId="sec-propagation" hidden={!show("propagation")}>
        <div data-testid="impact-affected" className="flex flex-wrap gap-2">
          {affected.length ? affected.map((x) => {
            const observed = cited.some((c) => c.service === x);
            return <span key={x} data-kind={observed ? "observed" : "inferred"}>{svcChip(x, <span className={cn("border-l border-line px-2 py-1 text-[12px]", observed ? "text-ok" : "text-dim")}>{observed ? "observed" : "inferred"}</span>)}</span>;
          }) : <span className="text-muted">Gemini named no downstream service.</span>}
        </div>
        {mr.origin && <p className="mt-3 text-[13.5px] text-muted" data-testid="propagation">A service that calls {label(mr.origin)} depends on it, so its failures surface in its callers: the failure runs against the arrow, from the callee back to its callers. {mr.affected.length ? "Red arrows join only the services Gemini marked." : "Gemini marked no affected service, so no arrow is red."} Gemini is not certain, so treat this as a hypothesis.</p>}
        {mr.warning && <p className="mt-3 text-[13.5px] text-warn" role="alert" data-testid="impact-warning">Investigation warning: {mr.warning}</p>}
        <p className="mt-3 text-[12.5px] text-dim">Click a service to highlight it on the dependency map above. The map itself is never rearranged.</p>
      </Sec>

      <Sec letter="E" title="Impact assessment" hint="Only what was measured. Customer impact and request counts are not inferred." testId="impact" hidden={!show("impact")}>
        {metricsCited.length > 0 ? (
          <ul className="space-y-1" data-testid="impact-measured">{metricsCited.slice(0, 5).map((m) => <li key={m.evidence_id}><EvChip e={m.evidence_id} />{m.content}</li>)}</ul>
        ) : <p className="text-muted">No cited metric measured the impact, so none is stated.</p>}
        <p className="mt-3 text-[13.5px]" data-testid="impact-health">Service health now: <b className="font-medium">{nodes.length - unhealthy.length} of {nodes.length || "—"}</b> healthy{unhealthy.length ? <>; degraded or failing: {unhealthy.map((n) => <Link key={n.id} href={`/services/${n.id}?i=${id}`} className="ml-1 rounded bg-warn-soft px-1.5 py-0.5 text-warn">{n.label}</Link>)}</> : ""}.</p>
        {top.symptoms && top.symptoms.length > 0 && <div className="mt-3"><Label>Symptoms (consequences, not the cause)</Label><ul className="mt-1 list-disc space-y-0.5 pl-5 text-[13.5px]">{top.symptoms.map((x, i) => <li key={i}>{x}</li>)}</ul></div>}
      </Sec>

      <Sec letter="F" title="Alternative hypotheses" testId="sec-alternatives" hidden={!show("alternatives")}>
        {alternatives.length ? <ul className="space-y-3">{alternatives.map((h) => (
          <li key={h.rank} className="rounded-lg border border-line px-3.5 py-3 text-[13.5px]" data-testid="alt-hypothesis">
            <div className="flex flex-wrap items-center gap-2"><b className="font-medium">{h.cause}</b><Tag>{h.status.replace(/_/g, " ")}</Tag><span className="text-dim capitalize">confidence {h.confidence}</span>{h.service && <span className="text-dim">· {label(h.service)}</span>}</div>
            <p className="mt-1 text-muted">{h.reasoning}</p>
            {h.supporting_evidence.length > 0 && <p className="mt-1 text-[12.5px] text-dim">Cites {h.supporting_evidence.map((e) => <EvChip key={e} e={e} />)}</p>}
          </li>))}</ul> : <p className="text-muted">Gemini offered no alternative explanation. That is not evidence that none exists.</p>}
      </Sec>

      <Sec letter="G" title="Evidence gaps" testId="sec-gaps" hidden={!show("gaps")}>
        <ul className="list-disc space-y-1 pl-5" data-testid="gap-list">
          {gaps.filter((u) => !/^(none|no\b)/i.test(u.trim())).map((u, i) => <li key={`u${i}`}>{u}</li>)}
          {needMore.map((c) => <li key={c.id}>Not yet verifiable: {c.text}</li>)}
          {nonOk.map((s) => <li key={s.source}><b className="font-medium">{s.title}</b>: {s.status_text}{s.state_detail ? `. ${s.state_detail}` : ""}{sent && !sent.includes(s.source) ? " (not sent to Gemini)" : ""}</li>)}
          {!gaps.filter((u) => !/^(none|no\b)/i.test(u.trim())).length && !needMore.length && !nonOk.length && <li className="list-none text-muted">No gap was reported. Missing telemetry is never proof that nothing happened.</li>}
        </ul>
      </Sec>

      <Sec letter="H" title="Recommended next actions" testId="sec-actions" hidden={!show("actions")}>
        <div className="grid gap-4 sm:grid-cols-2">
          <div><Label>Investigate</Label>
            {pending.length && fu.data?.can_continue ? <ul className="mt-1 space-y-1" data-testid="action-investigate">{pending.map((p, i) => <li key={i}><b className="font-medium">{p.service}</b> · {SOURCE_LABEL[p.source].short}: <span className="text-muted">{p.reason}</span></li>)}</ul>
              : <p className="mt-1 text-muted" data-testid="action-investigate">No further evidence is pending.</p>}
            <a href="#follow-up" className="mt-1 inline-block text-[13px] font-medium text-accent hover:underline">Open the investigation rounds</a></div>
          <div><Label>Remediate</Label>
            {!proposals.length ? <p className="mt-1 text-muted" data-testid="no-remediation">No action has been proposed.</p> : (
              <ul className="mt-1 space-y-1.5">{proposals.slice(0, 3).map((r, i) => (
                <li key={r.id} data-testid="remediation"><span className="mr-1.5 text-dim">{i + 1}.</span><b className="font-medium">{r.action}</b> <Tag tone={r.status === "approved" ? "ok" : r.status === "blocked" || r.status === "rejected" ? "crit" : "warn"}>{r.status}</Tag>
                  <span className="ml-1.5 text-[12.5px] text-dim">{classify(r).label}</span></li>))}</ul>)}
            <a href="#engineer-review" className="mt-1 inline-block text-[13px] font-medium text-accent hover:underline">Open the engineer review</a></div>
        </div>
        <p className="mt-3 text-[12.5px] text-dim">TRACE runs nothing on its own. Approval records your decision; applying it is a separate step (yours, or an explicit Execute if enabled); TRACE verifies recovery.</p>
      </Sec>

      <Sec letter="I" title="Recovery verification criteria" testId="sec-recovery" hidden={!show("actions")}>
        <p>Recovery counts as verified only when TRACE’s checks of live telemetry stay healthy for <b className="font-medium">{rec.data?.required ?? 3} consecutive checks</b>; approving or applying a change does not verify it.</p>
        {rec.data && rec.data.latest.length > 0 ? (
          <ul className="mt-2 grid gap-2 sm:grid-cols-2" data-testid="recovery-criteria">{rec.data.latest.map((g) => (
            <li key={g.service + g.metric} className="rounded-lg bg-tint px-3 py-2 text-[13px]"><span className={cn("font-semibold", g.state === "healthy" ? "text-ok" : g.state === "unhealthy" ? "text-crit" : "text-dim")}>{g.label}</span> on {g.service}: {g.state}
              <span className="block text-[12px] text-dim">{g.detail}</span></li>))}</ul>
        ) : <p className="mt-2 text-muted" data-testid="recovery-criteria">The signals to be checked appear here once a recovery check has run. Until then recovery is {rec.data?.recovery_status.replace(/_/g, " ") ?? "not started"}.</p>}
      </Sec>
      </>
      )}
    </article>

    {detailed && (
    <aside className="space-y-4 xl:sticky xl:top-4 xl:self-start" aria-label="Evidence context and decision" data-testid="report-aside">
      <section className="card p-4" data-testid="aside-evidence">
        <h3 className="text-[13px] font-semibold uppercase tracking-wide text-dim">Evidence context</h3>
        <ul className="mt-2 space-y-1.5 text-[13px]">
          {SOURCES.map((x) => {
            const total = srcs.data?.sources.find((q) => q.source === x)?.records ?? 0; const used = cited.filter((c) => c.source === x).length;
            return <li key={x} className="flex items-center justify-between gap-2"><button type="button" onClick={() => { setFk("evidence"); setRf("all"); setTab(x); }} className="text-left font-medium hover:text-accent">{SOURCE_LABEL[x].short}</button>
              <span className="num text-muted">{used} cited / {total}{sent && !sent.includes(x) ? " · not sent" : ""}</span></li>;
          })}
        </ul>
        <p className="mt-2 text-[12px] text-dim">Click a source to read its cited records. The dependency map above highlights a service when you pick it.</p>
      </section>
      <section className="card p-4" data-testid="aside-decision">
        <h3 className="text-[13px] font-semibold uppercase tracking-wide text-dim">Engineer decision</h3>
        <p className="mt-2 text-[13.5px]">{!inc?.engineer_decision ? "Diagnosis not reviewed yet." : `Diagnosis ${inc.engineer_decision === "confirm" ? "confirmed" : inc.engineer_decision === "correct" ? "corrected" : "rejected"} by an engineer.`}</p>
        <p className="mt-1 text-[13.5px] text-muted">{openRec ? `Recommendation waiting: ${openRec.action}` : proposals.some((p) => p.status === "approved") ? "A recommendation is approved and not yet applied." : "No recommendation is waiting for a decision."}</p>
        <a href="#engineer-review" className="btn btn-primary mt-3 w-full justify-center" data-testid="goto-decision">Go to the decision</a>
      </section>
    </aside>
    )}
    </div>
  );
}
