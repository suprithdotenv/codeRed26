"use client";
import Link from "next/link";
import { Sparkles } from "lucide-react";
import { Badge, EmptyState, ErrorState, Mono, PageHeader, Panel, SeverityBadge, Skeleton } from "@/components/ui/primitives";
import { useAiStatus, useIncidents } from "@/lib/hooks";

export default function InvestigationsPage() {
  const { data, error, isLoading } = useIncidents();
  const ai = useAiStatus();
  return (
    <>
      <PageHeader title="Gemini investigation studio" subtitle="Iterative, evidence-grounded investigation: Gemini proposes evidence requests, the backend validates and executes them, up to 3 rounds." />
      <Panel className="mb-3" title="Gemini status" icon={Sparkles} tone="ai" actions={ai.data && <Badge tone={ai.data.available ? "ok" : "warn"} dot>{ai.data.available ? "configured" : "not configured"}</Badge>}>
        {ai.error ? <ErrorState error={ai.error} /> : !ai.data ? <Skeleton className="h-10" /> : (
          <div className="text-[12.5px] text-muted">
            {ai.data.available ? <>Model <Mono className="text-fg">{ai.data.model}</Mono> · max {ai.data.max_rounds} rounds · token budget {ai.data.token_budget.toLocaleString()} per investigation.</>
              : <><b className="font-medium text-warn">AI investigation unavailable:</b> {ai.data.detail}. {ai.data.note}</>}
          </div>
        )}
        <ol className="mt-3 grid gap-2 text-[12px] text-muted md:grid-cols-5">
          {["Bounded, redacted evidence package → Gemini", "Ranked hypotheses + cited evidence IDs", "Gemini requests specific extra evidence", "Backend validates scope & runs read-only query", "Updated hypotheses (max 3 rounds), then verification"].map((s, i) => (
            <li key={s} className="rounded-md border border-line bg-raised/40 p-2.5"><div className="num mb-1 text-[10.5px] text-ai">STEP {i + 1}</div>{s}</li>))}
        </ol>
      </Panel>
      <Panel title="Incidents" bodyClassName="p-0">
        {error ? <div className="p-3.5"><ErrorState error={error} /></div> : isLoading ? <div className="p-3.5"><Skeleton className="h-16" /></div> : !data?.items.length ? <EmptyState title="No incidents">Nothing to investigate. Incidents appear when the monitoring worker detects an anomaly or an engineer submits an alert.</EmptyState> : (
          <ul className="divide-y divide-line">{data.items.map((i) => (
            <li key={i.id}><Link href={`/incidents/${i.id}`} className="flex items-center gap-3 px-3.5 py-2.5 hover:bg-raised/60">
              <span className="font-mono text-[11.5px] text-info">{i.id}</span><span className="flex-1">{i.title}</span><Mono className="text-dim">{i.service}</Mono><SeverityBadge severity={i.severity} />
              <Badge tone="neutral">{i.status.replace("_", " ")}</Badge><Badge tone={i.engineer_decision ? "ok" : "neutral"}>decision: {i.engineer_decision ?? "none"}</Badge></Link></li>))}</ul>
        )}
      </Panel>
    </>
  );
}
