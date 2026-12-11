"use client";
import Link from "next/link";
import { AlertTriangle, Check, CircleDashed, Loader2, ShieldCheck, X } from "lucide-react";
import { useMemo, useState } from "react";
import { DependencyMap, type MapRole } from "@/components/command/DependencyMap";
import { Card, Tabs, Tag } from "@/components/ui/primitives";
import { rolesFromInvestigation, SOURCE_LABEL, SOURCES } from "@/lib/graph";
import { useEvidenceSources, useRemediations, useTopology } from "@/lib/hooks";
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

/** The finished investigation as an engineering report. Everything comes from Gemini’s stored answer, the stored evidence, or TRACE’s own checks. */
export function InvestigationReport({ id, inc, inv, evidence }: { id: string; inc?: IncidentDetail; inv: InvestigationView; evidence: EvidenceItem[] }) {
  const top = inv.hypotheses[0];
  const topo = useTopology();
  const rem = useRemediations(id);
  const index = useMemo(() => new Map(evidence.map((e) => [e.evidence_id, e])), [evidence]);
  const ids = useMemo(() => new Set((topo.data?.nodes ?? []).map((n) => n.id)), [topo.data]);
  const mr = useMemo(() => rolesFromInvestigation(inv, ids, id), [inv, ids, id]);
  const roles = useMemo(() => { const r: Record<string, MapRole> = {}; if (mr.origin) r[mr.origin] = "origin"; mr.affected.forEach((a) => (r[a] = "affected")); return r; }, [mr]);
  const cited = useMemo(() => {
    const set = new Set<string>(inv.hypotheses.flatMap((h) => [...h.supporting_evidence, ...h.contradicting_evidence]));
    inv.claims.forEach((c) => c.evidence_ids.forEach((e) => set.add(e)));
    return [...set].map((e) => index.get(e)).filter((r): r is EvidenceItem => !!r).sort((a, b) => a.timestamp.localeCompare(b.timestamp));
  }, [inv, index]);
  const invented = [...new Set(inv.hypotheses.flatMap((h) => [...h.supporting_evidence, ...h.contradicting_evidence]))].filter((e) => !index.has(e));
  const sent: SourceName[] | null = inv.rounds[inv.rounds.length - 1]?.sources ?? null;
  const firstTab = SOURCES.find((s) => cited.some((c) => c.source === s)) ?? "prometheus";
  const [tab, setTab] = useState<SourceName>(firstTab);
  if (!top) return null;
  const nodes = topo.data?.nodes ?? [];
  const degraded = nodes.filter((n) => (n.health === "degraded" || n.health === "failing") && n.id !== mr.origin && !mr.affected.includes(n.id));
  const healthy = nodes.filter((n) => n.health === "healthy" && n.id !== mr.origin && !mr.affected.includes(n.id));
  const label = (sid: string) => nodes.find((n) => n.id === sid)?.label ?? sid;
  const hasAffected = (top.affected_services?.length ?? 0) > 0;
  const confirmed = !!inc?.engineer_decision && inc.engineer_decision !== "reject";
  const causal = inv.claims.find((c) => c.type === "causal" && c.hypothesis_rank === 1);
  const proposals = rem.data ?? [];
  const sum = inv.verification_summary ?? NO_SUM;
  const tabItems = cited.filter((c) => c.source === tab);

  return (
    <div className="space-y-4" data-testid="inv-report">
      {/* A. Root cause assessment */}
      <section className="ai-card p-5" aria-label="Root cause assessment" data-testid="inv-root-cause">
        <div className="flex flex-wrap items-center gap-2"><h2 className="text-[16px] font-semibold">Root cause assessment</h2>
          <Tag tone={confirmed ? "ok" : "warn"}>{confirmed ? "Confirmed by an engineer" : "Hypothesis, not confirmed"}</Tag>
          {sum.fact_claims > 0 && <span className="ml-auto text-[13px] text-muted"><span className="num font-medium text-fg">{sum.verified} of {sum.fact_claims}</span> factual claims verified against stored evidence</span>}</div>
        <p className="gemini-text mt-3 text-[19px] font-semibold leading-snug">{top.cause}</p>
        <dl className="mt-4 grid gap-x-8 gap-y-4 text-[14px] sm:grid-cols-3">
          <div><Label>Likely root-cause service</Label><dd className="mt-1 font-medium" data-testid="rc-service">{top.service ? <Link href={`/services/${top.service}?i=${id}`} className="hover:text-accent">{label(top.service)}</Link> : "Gemini did not name one"}</dd></div>
          <div><Label>Model confidence</Label><dd className="mt-1 font-medium capitalize" data-testid="rc-confidence">{top.confidence}</dd></div>
          <div><Label>Status</Label><dd className="mt-1">{causal?.checks.supports?.causal_status === "supported_hypothesis" ? "Supported by the evidence, not proven" : top.status.replace(/_/g, " ")}</dd></div>
        </dl>
        <div className="mt-4 rounded-lg border-l-2 border-dashed border-ai bg-ai-soft/60 px-4 py-3"><div className="text-[12.5px] font-medium text-ai">Why Gemini believes this</div><p className="mt-1 text-[14px] leading-relaxed">{top.reasoning}</p></div>
        {(top.uncertainty || inv.uncertainties.length > 0) && <div className="mt-3" data-testid="rc-uncertainty"><Label>What is still uncertain</Label><ul className="mt-1 list-disc space-y-0.5 pl-5 text-[13.5px] text-muted">{top.uncertainty && <li>{top.uncertainty}</li>}{inv.uncertainties.map((u, i) => <li key={i}>{u}</li>)}</ul></div>}
        {invented.length > 0 && <p className="mt-3 text-[13.5px] text-crit" role="alert">Gemini cited {invented.join(", ")}, which {invented.length === 1 ? "does" : "do"} not exist in the stored evidence. TRACE ignored {invented.length === 1 ? "it" : "them"}.</p>}
      </section>

      {/* B. Impact analysis */}
      <Card title="Impact analysis" hint="Which services are involved, and how the failure travels through the call chain." label="Impact analysis">
        <div className="grid gap-4 text-[14px] sm:grid-cols-3" data-testid="impact">
          <div><Label>Degraded now</Label><dd className="mt-1.5 flex flex-wrap gap-1.5">{degraded.length ? degraded.map((n) => <Link key={n.id} href={`/services/${n.id}?i=${id}`} className="rounded-md bg-warn-soft px-2 py-0.5 text-warn hover:underline">{n.label}</Link>) : <span className="text-muted">None other than the services below</span>}</dd></div>
          <div><Label>Downstream services Gemini names</Label><dd className="mt-1.5 flex flex-wrap gap-1.5" data-testid="impact-affected">{hasAffected ? top.affected_services!.map((x) => <Link key={x} href={`/services/${x}?i=${id}`} className="rounded-md bg-warn-soft px-2 py-0.5 text-warn hover:underline">{label(x)}</Link>) : <span className="text-muted">None named{top.affected_services ? "" : " (this older investigation did not separate them)"}</span>}</dd></div>
          <div><Label>Healthy</Label><dd className="mt-1.5 text-muted">{healthy.length} of {nodes.length || "—"} services</dd></div>
        </div>
        {top.symptoms && top.symptoms.length > 0 && <div className="mt-4"><Label>Symptoms (consequences, not the cause)</Label><ul className="mt-1 list-disc space-y-0.5 pl-5 text-[13.5px]">{top.symptoms.map((x, i) => <li key={i}>{x}</li>)}</ul></div>}
        {mr.origin && <p className="mt-4 text-[13.5px] text-muted" data-testid="propagation">Propagation: a service that calls {label(mr.origin)} depends on it, so its failures surface in {mr.affected.length ? mr.affected.map(label).join(", ") : "its callers"}. Red arrows on the map join the services Gemini marked; the failure runs against the arrow, from the callee back to its callers.{mr.uncertain && " Gemini is not certain, so treat this as a hypothesis."}</p>}
        {mr.warning && <p className="mt-3 text-[13.5px] text-warn" role="alert" data-testid="impact-warning">Investigation warning: {mr.warning}</p>}
        {topo.data && mr.origin && <div className="mt-4"><DependencyMap topology={topo.data} roles={roles} flowing={false} investigated hrefFor={(s) => `/services/${s}?i=${id}`} /></div>}
      </Card>

      {/* C. Evidence and reasoning */}
      <Card title="Evidence and reasoning" hint={`Records Gemini cited, as stored. ${sent ? `Sent to Gemini: ${sent.map((s) => SOURCE_LABEL[s].short).join(", ")}.` : "All sources were sent."}`} label="Evidence Gemini used">
        <Tabs label="Evidence source" value={tab} onChange={setTab} tabs={SOURCES.map((s) => ({ id: s, label: SOURCE_LABEL[s].short === "Cluster events" ? "Kubernetes events" : SOURCE_LABEL[s].short, count: cited.filter((c) => c.source === s).length }))} />
        <ul className="mt-4 space-y-3" data-testid="inv-evidence-list" data-source={tab}>
          {tabItems.map((r) => (
            <li key={r.evidence_id} className="border-l-2 border-line-strong pl-3.5" data-testid="inv-evidence">
              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[12.5px] text-dim">
                <Link href={`/evidence?incident=${id}&ev=${r.evidence_id}`} className="id rounded bg-evid-soft px-1.5 py-0.5 text-evid hover:underline" title="Open this record in Evidence">{r.evidence_id}</Link>
                <span>{SOURCE_LABEL[r.source].short}</span>{r.service && <span>{r.service}</span>}<span className="num">{fmtTime(r.timestamp)} UTC</span></div>
              <p className="mt-0.5 line-clamp-3 text-[13.5px]">{r.content}</p>
            </li>))}
        </ul>
        {!tabItems.length && <p className="mt-4 text-[13.5px] text-muted" data-testid="inv-evidence-empty">Gemini cited no {SOURCE_LABEL[tab].short.toLowerCase()} record{sent && !sent.includes(tab) ? `. This source was not sent, because you did not select it` : ""}.</p>}
      </Card>

      {/* D. Recommended remediation */}
      <Card title="Recommended remediation" hint="TRACE never runs a fix. An engineer approves it, applies it, and TRACE then verifies recovery from live telemetry." label="Recommended remediation">
        {!proposals.length ? <p className="text-[14px] text-muted" data-testid="no-remediation">No action has been proposed yet. After you review the diagnosis you can plan one on the Response tab.</p> : (
          <ul className="space-y-4">{proposals.slice(0, 3).map((r) => (
            <li key={r.id} className="rounded-xl border border-line p-4" data-testid="remediation">
              <div className="flex flex-wrap items-center gap-2"><b className="text-[14.5px]">{r.action}</b><Tag tone={r.status === "approved" ? "ok" : r.status === "blocked" ? "crit" : "warn"}>{r.status}</Tag><span className="t-meta">safety check: {r.safety_verdict}</span></div>
              <dl className="mt-3 grid gap-x-8 gap-y-3 text-[13.5px] sm:grid-cols-2">
                <div><Label>Why</Label><dd className="mt-1">{r.rationale || "—"}</dd></div>
                <div><Label>Expected result</Label><dd className="mt-1">{r.expected_outcome || "—"}</dd></div>
                <div><Label>Potential risks</Label><dd className="mt-1">{r.risks.length ? <ul className="list-disc pl-5">{r.risks.map((x, i) => <li key={i}>{x}</li>)}</ul> : "None stated"}</dd></div>
                <div><Label>Human approval</Label><dd className="mt-1 inline-flex items-center gap-1.5"><ShieldCheck className="size-4 text-ok" />Required. {r.status === "approved" ? "Approved." : "Not yet approved."}</dd></div>
              </dl>
            </li>))}</ul>
        )}
        <p className="mt-3 text-[13.5px]"><Link href={`/incidents/${id}?tab=response`} className="font-semibold text-accent hover:underline">Open the response workflow</Link></p>
      </Card>

      {/* E. Conclusion */}
      <Card title="Investigation conclusion" label="Investigation conclusion">
        <dl className="grid gap-x-8 gap-y-4 text-[14px] sm:grid-cols-2" data-testid="conclusion">
          <div><Label>What failed</Label><dd className="mt-1">{top.cause}</dd></div>
          <div><Label>Why it failed</Label><dd className="mt-1 text-muted">{top.reasoning}</dd></div>
          <div><Label>Services affected</Label><dd className="mt-1">{[top.service, ...(top.affected_services ?? [])].filter(Boolean).map((x) => label(x!)).join(", ") || "Not stated"}</dd></div>
          <div><Label>Evidence behind it</Label><dd className="mt-1">{cited.length} cited record{cited.length === 1 ? "" : "s"}{sum.fact_claims > 0 ? `; ${sum.verified} of ${sum.fact_claims} factual claims verified` : ""}{sum.contradicted > 0 ? `; ${sum.contradicted} contradicted` : ""}</dd></div>
          <div className="sm:col-span-2"><Label>What to do next</Label><dd className="mt-1">{proposals[0] ? `Review the proposed action “${proposals[0].action}”, then approve or block it.` : confirmed ? "Plan a fix on the Response tab." : "Review this diagnosis, then confirm or correct it on the Response tab."}</dd></div>
        </dl>
      </Card>
    </div>
  );
}
