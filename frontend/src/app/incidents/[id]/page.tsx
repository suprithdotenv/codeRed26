"use client";
import Link from "next/link";
import { use } from "react";
import { ArrowLeft, Clock, FileSearch, GitBranch, ListChecks, Network, Sparkles, UserCheck, Wrench } from "lucide-react";
import { Badge, ErrorState, Mono, PageHeader, Panel, SeverityBadge, Skeleton, StatusBadge } from "@/components/ui/primitives";
import { ClaimList, DecisionPanel, EvidenceTimeline, Hypotheses, InvestigateControls, OutcomeBadge, QualityStrip, RecoveryPanel, RemediationPanel, Rounds } from "@/components/domain/incident";
import { useDecisions, useEvidence, useIncident, useInvestigation, useRecovery, useRemediations, useTimeline } from "@/lib/hooks";
import { fmtNum, fmtTime } from "@/lib/utils";
import type { Alert } from "@/lib/types";

const ROLE = { origin: ["crit", "Suspected origin"], downstream_symptom: ["warn", "Downstream symptom"], independent: ["neutral", "Independent"] } as const;

function AlertRow({ a }: { a: Alert }) {
  const [tone, label] = ROLE[a.role];
  return (
    <li className="rounded-md border border-line bg-raised/40 p-2.5">
      <div className="flex items-center gap-2"><Mono className="text-dim">{fmtTime(a.detected_at)}</Mono><span className="font-medium">{a.service}</span><Badge tone={tone}>{label}</Badge>
        {a.duplicate_count > 1 && <Badge>×{a.duplicate_count} deduplicated</Badge>}</div>
      <div className="mt-1 text-[12px] text-muted">
        <span className="font-mono">{a.metric}</span>
        {a.current_value !== null && <> = <span className="num text-fg">{fmtNum(a.current_value, 2)}{a.unit}</span></>}
        {a.baseline !== null && <> (baseline <span className="num">{fmtNum(a.baseline, 2)}</span>)</>}
      </div>
      <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px]">
        <Badge tone={a.trigger === "critical_rule" ? "crit" : a.trigger === "statistical" ? "info" : "neutral"}>
          {a.trigger === "critical_rule" ? `Rule${a.rule ? `: ${a.rule}` : ""}` : a.trigger === "statistical" ? "Statistical (MAD + EWMA)" : "Manual"}</Badge>
        {a.mad_score !== null && <Badge>MAD z={fmtNum(a.mad_score, 2)}</Badge>}
        {a.description && <span className="text-muted">{a.description}</span>}
      </div>
    </li>
  );
}

export default function IncidentDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const { data: inc, error, isLoading } = useIncident(id);
  const inv = useInvestigation(id);
  const ev = useEvidence(id);
  const tl = useTimeline(id);
  const rem = useRemediations(id);
  const dec = useDecisions(id);
  const rec = useRecovery(id);
  if (error) return <ErrorState title={`Incident ${id}`} error={error} />;
  if (isLoading || !inc) return <Skeleton className="h-96" />;
  const cited = new Set(inv.data?.hypotheses.flatMap((h) => [...h.supporting_evidence, ...h.contradicting_evidence]) ?? []);
  const evIndex = new Map(ev.data?.evidence.map((e) => [e.evidence_id, e.content]) ?? []);
  const sum = inv.data?.verification_summary;

  return (
    <>
      <Link href="/incidents" className="mb-3 inline-flex items-center gap-1.5 text-[12px] text-muted hover:text-fg"><ArrowLeft className="size-3.5" />Incidents</Link>
      <PageHeader
        title={`${inc.id} — ${inc.title}`}
        subtitle={<span className="flex flex-wrap items-center gap-2"><SeverityBadge severity={inc.severity} /><StatusBadge status={inc.status} /><Badge>{inc.source === "manual" ? "Manually submitted" : "Detected automatically"}</Badge>
          <span className="flex items-center gap-1 text-dim"><Clock className="size-3" />first detected <Mono>{fmtTime(inc.first_detected_at, true)}</Mono></span></span>}
        actions={<><Link href={`/investigations/${inc.id}/review`} className="flex h-8 items-center gap-1.5 rounded-md border border-line px-3 text-[12.5px] text-muted hover:text-fg"><UserCheck className="size-3.5" />Review</Link>
          <Link href={`/incidents/${inc.id}/recovery`} className="flex h-8 items-center gap-1.5 rounded-md border border-line px-3 text-[12.5px] text-muted hover:text-fg"><Wrench className="size-3.5" />Recovery</Link></>} />

      <div className="grid gap-3 xl:grid-cols-[1.1fr_1.2fr_1fr]">
        <div className="space-y-3">
          <Panel title="Incident summary" icon={ListChecks}>
            <p className="text-[12.5px] text-fg">{inc.basic_summary}</p>
            <p className="mt-2 text-[11.5px] text-dim">Deterministic summary from stored alerts and the declared dependency map — available even when AI is not.</p>
            <dl className="mt-3 grid grid-cols-2 gap-3 border-t border-line pt-3 text-[12px]">
              <div><dt className="eyebrow">Suspected origin</dt><dd className="mt-0.5 font-mono">{inc.service}</dd></div>
              <div><dt className="eyebrow">Environment</dt><dd className="mt-0.5 font-mono">{inc.environment}</dd></div>
              <div className="col-span-2"><dt className="eyebrow">Downstream symptoms</dt><dd className="mt-1 flex flex-wrap gap-1">{inc.downstream_affected.length ? inc.downstream_affected.map((s) => <Badge key={s} tone="warn">{s}</Badge>) : <span className="text-dim">none observed</span>}</dd></div>
            </dl>
          </Panel>
          <Panel title="Related alerts" icon={Network} actions={<Badge>{inc.alerts.length}</Badge>}>
            <ul className="space-y-2">{inc.alerts.map((a) => <AlertRow key={a.id} a={a} />)}</ul>
          </Panel>
          <Panel title="Ranked hypotheses" icon={Sparkles} tone="ai" actions={<InvestigateControls id={id} inv={inv.data} hasEvidence={!!ev.data?.evidence.length} />}>
            <Hypotheses inv={inv.data} />
          </Panel>
        </div>

        <div className="space-y-3">
          <Panel title="Evidence timeline" icon={FileSearch} actions={<Badge>{ev.data?.evidence.length ?? 0} records</Badge>}>
            <div className="mb-3 border-b border-line pb-2.5"><QualityStrip bundle={ev.data} /></div>
            <EvidenceTimeline items={tl.data?.items} loading={tl.isLoading} cited={cited} />
            {!!ev.data?.gaps.length && (
              <details className="mt-3 rounded-md border border-line p-2.5 text-[11.5px]"><summary className="cursor-pointer text-muted">Evidence gaps ({ev.data.gaps.length}) — missing data is not proof of absence</summary>
                <ul className="mt-2 space-y-1.5">{ev.data.gaps.map((g, i) => <li key={i} className="flex gap-2"><span className="w-16 shrink-0"><span className={g.state === "ERROR" ? "text-crit" : g.state === "SAMPLED" ? "text-warn" : "text-info"}>{g.state}</span></span><span className="text-muted"><b className="font-medium text-fg">{g.label}</b> — {g.detail}</span></li>)}</ul></details>
            )}
          </Panel>
          <Panel title="Claim verification" icon={ListChecks} actions={sum ? <span className="flex gap-1.5">
            <OutcomeBadge o="VERIFIED" /><span className="num text-[11.5px]">{sum.verified}</span><OutcomeBadge o="CONTRADICTED" /><span className="num text-[11.5px]">{sum.contradicted}</span></span> : undefined}>
            {sum && <p className="mb-2 text-[11.5px] text-muted">Factual claims verified: <b className="num font-medium text-fg">{sum.verified}/{sum.fact_claims}</b>{sum.invented_references > 0 && <span className="text-crit"> · {sum.invented_references} invented reference(s)</span>}. Causal claims are never marked VERIFIED from records alone.</p>}
            <ClaimList claims={inv.data?.claims} evidenceIndex={evIndex} />
          </Panel>
        </div>

        <div className="space-y-3">
          <Panel title="Gemini investigation" icon={Sparkles} tone="ai" actions={inv.data && <Badge tone={inv.data.ai.available ? "ai" : "neutral"}>{inv.data.ai.available ? "configured" : "not configured"}</Badge>}>
            <Rounds inv={inv.data} />
            {!inv.data?.rounds.length && <div className="rounded-md border border-ai/20 bg-ai/[0.05] p-3 text-[12px] text-muted">AI investigation: <b className="font-medium text-fg">{inv.data?.status.replace("_", " ") ?? "…"}</b>. Rounds (max 3), evidence requests and backend retrieval results appear here exactly as they happened.</div>}
          </Panel>
          <Panel title="Engineer decision" icon={UserCheck}>
            <DecisionPanel id={id} current={inc.engineer_decision} decisions={dec.data} hasDiagnosis={inv.data?.status === "completed"} />
          </Panel>
        </div>
      </div>

      <Panel className="mt-3" title="Remediation & recovery" icon={GitBranch}>
        <div className="grid gap-5 lg:grid-cols-2">
          <RemediationPanel id={id} items={rem.data} decided={inc.engineer_decision === "confirm" || inc.engineer_decision === "correct"} />
          <RecoveryPanel id={id} rec={rec.data} />
        </div>
      </Panel>
    </>
  );
}
