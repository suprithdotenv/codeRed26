"use client";
import Link from "next/link";
import { use } from "react";
import { ArrowLeft } from "lucide-react";
import { Badge, ErrorState, PageHeader, Panel } from "@/components/ui/primitives";
import { ClaimList, DecisionPanel, Hypotheses, OutcomeBadge, RemediationPanel } from "@/components/domain/incident";
import { useDecisions, useEvidence, useIncident, useInvestigation, useRemediations } from "@/lib/hooks";

export default function ReviewPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const inc = useIncident(id);
  const inv = useInvestigation(id);
  const ev = useEvidence(id);
  const rem = useRemediations(id);
  const dec = useDecisions(id);
  if (inc.error) return <ErrorState title={`Incident ${id}`} error={inc.error} />;
  const evIndex = new Map(ev.data?.evidence.map((e) => [e.evidence_id, e.content]) ?? []);
  const s = inv.data?.verification_summary;
  return (
    <>
      <Link href={`/incidents/${id}`} className="mb-3 inline-flex items-center gap-1.5 text-[12px] text-muted hover:text-fg"><ArrowLeft className="size-3.5" />{id}</Link>
      <PageHeader title={`Verification & engineer review — ${id}`} subtitle="Each AI claim next to the original record it cites. A genuine record does not automatically prove causation." />
      <div className="grid gap-3 lg:grid-cols-[1.6fr_1fr]">
        <div className="space-y-3">
          <Panel title="Diagnosis (model output)" tone="ai"><Hypotheses inv={inv.data} /></Panel>
          <Panel title="Claims checked against original records" tone="ai"
            actions={s ? <span className="flex items-center gap-1.5 text-[11.5px] text-muted"><OutcomeBadge o="VERIFIED" />{s.verified}<OutcomeBadge o="CONTRADICTED" />{s.contradicted}<OutcomeBadge o="NEEDS_MORE_EVIDENCE" />{s.needs_more_evidence}<OutcomeBadge o="UNVERIFIABLE" />{s.unverifiable}</span> : undefined}>
            <ClaimList claims={inv.data?.claims} evidenceIndex={evIndex} />
            {inv.data?.status === "completed" && <p className="mt-2 text-[11.5px] text-dim">Click a claim to see the five checks and the cited record text. Gaps: {ev.data?.gaps.length ?? 0} source retrieval(s) were EMPTY, ERROR or SAMPLED.</p>}
          </Panel>
          <Panel title="Proposed remediation"><RemediationPanel id={id} items={rem.data} decided={inc.data?.engineer_decision === "confirm" || inc.data?.engineer_decision === "correct"} /></Panel>
        </div>
        <Panel title="Engineer decision" actions={<Badge>{inc.data?.engineer_decision ?? "undecided"}</Badge>}>
          <DecisionPanel id={id} current={inc.data?.engineer_decision ?? null} decisions={dec.data} hasDiagnosis={inv.data?.status === "completed"} />
          <p className="mt-3 border-t border-line pt-2 text-[11.5px] text-dim">No infrastructure change happens without explicit approval, and TRACE never executes a remediation itself.</p>
        </Panel>
      </div>
    </>
  );
}
