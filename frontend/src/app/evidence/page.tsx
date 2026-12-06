"use client";
import { useState } from "react";
import { FileSearch } from "lucide-react";
import { SourcesPanel } from "@/components/domain/shared";
import { EvidenceTimeline, QualityStrip } from "@/components/domain/incident";
import { Badge, EmptyState, ErrorState, Mono, PageHeader, Panel, SourceStateBadge } from "@/components/ui/primitives";
import { useEvidence, useIncidents, useSources, useTimeline } from "@/lib/hooks";
import { fmtTime } from "@/lib/utils";
import type { SourceState } from "@/lib/types";

const STATES: [SourceState, string, string][] = [
  ["OK", "Data retrieved successfully.", "—"],
  ["EMPTY", "Query completed, no matching records.", "Not that the service worked correctly."],
  ["ERROR", "Query failed or source unavailable.", "Not that the service failed."],
  ["SAMPLED", "Only partial telemetry was collected.", "Not that a missing trace never existed."],
];

export default function EvidencePage() {
  const { data: sources } = useSources();
  const incs = useIncidents();
  const [picked, setPicked] = useState<string | null>(null);
  const id = picked ?? incs.data?.items[0]?.id ?? null;
  const ev = useEvidence(id);
  const tl = useTimeline(id);
  return (
    <>
      <PageHeader title="Evidence explorer" subtitle="Logs, metrics, traces and Kubernetes events on one UTC timeline, each linked to its original source record."
        actions={incs.data?.items.length ? <select aria-label="incident" value={id ?? ""} onChange={(e) => setPicked(e.target.value)} className="h-8 rounded-md border border-line bg-raised px-2 text-[12.5px] outline-none">
          {incs.data.items.map((i) => <option key={i.id} value={i.id}>{i.id} — {i.title}</option>)}</select> : undefined} />
      <div className="grid gap-3 lg:grid-cols-2">
        <SourcesPanel sources={sources} />
        <Panel title="How to read source states">
          <ul className="space-y-2">{STATES.map(([s, m, n]) => (
            <li key={s} className="flex items-start gap-3 text-[12px]"><span className="w-20 shrink-0 pt-px"><SourceStateBadge state={s} /></span><span className="text-muted">{m}{n !== "—" && <span className="text-dim"> Does not mean: {n}</span>}</span></li>))}</ul>
        </Panel>
      </div>
      <Panel className="mt-3" title={id ? `Evidence timeline — ${id}` : "Evidence timeline"} icon={FileSearch} actions={ev.data && <Badge>{ev.data.evidence.length} records</Badge>}>
        {incs.error ? <ErrorState error={incs.error} /> : !id ? <EmptyState title="No incident selected">Evidence is retrieved per incident. Create or detect an incident first.</EmptyState> : (
          <>
            <div className="mb-3 border-b border-line pb-2.5"><QualityStrip bundle={ev.data} /></div>
            <EvidenceTimeline items={tl.data?.items} loading={tl.isLoading} />
          </>
        )}
      </Panel>
      {ev.data && (
        <Panel className="mt-3" title="Retrieval log" bodyClassName="p-0" actions={<Badge>{ev.data.retrievals.length} queries</Badge>}>
          <table className="w-full text-[12px]"><thead><tr className="border-b border-line text-left"><th className="eyebrow px-3.5 py-2">Round</th><th className="eyebrow px-3.5 py-2">Source</th><th className="eyebrow px-3.5 py-2">Query</th><th className="eyebrow px-3.5 py-2">State</th><th className="eyebrow px-3.5 py-2">Records</th><th className="eyebrow px-3.5 py-2">Window (UTC)</th><th className="eyebrow px-3.5 py-2">Detail</th></tr></thead>
            <tbody className="divide-y divide-line">{ev.data.retrievals.map((r, i) => (
              <tr key={i} className="align-top"><td className="num px-3.5 py-2">{r.round}</td><td className="px-3.5 py-2 capitalize">{r.source}</td><td className="px-3.5 py-2"><Mono>{r.label}</Mono></td>
                <td className="px-3.5 py-2"><SourceStateBadge state={r.state} /></td><td className="num px-3.5 py-2">{r.records}</td>
                <td className="px-3.5 py-2"><Mono className="text-dim">{fmtTime(r.window_start)}–{fmtTime(r.window_end)}</Mono></td><td className="max-w-md px-3.5 py-2 text-muted">{r.detail}</td></tr>))}</tbody></table>
        </Panel>
      )}
    </>
  );
}
