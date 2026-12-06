"use client";
import { ChevronRight, ExternalLink, Search } from "lucide-react";
import { useMemo, useState } from "react";
import { Empty, Problem, Skeleton, Status, type Tone } from "@/components/ui/primitives";
import { useEvidence, useTimeline } from "@/lib/hooks";
import type { EvidenceBundle, EvidenceItem, SourceName, SourceState, TimelineItem } from "@/lib/types";
import { cn, fmtNum, fmtTime } from "@/lib/utils";

export const SOURCE_LABEL: Record<string, string> = { prometheus: "Metrics", loki: "Logs", jaeger: "Traces", kubernetes: "Cluster events", trace: "TRACE", engineer: "Engineer" };
const STATE_TONE: Record<SourceState, Tone> = { OK: "ok", EMPTY: "accent", ERROR: "crit", SAMPLED: "warn" };
const STATE_WORD: Record<SourceState, string> = { OK: "retrieved", EMPTY: "no matching records", ERROR: "failed", SAMPLED: "partial" };
const ORDER: SourceName[] = ["prometheus", "loki", "jaeger", "kubernetes"];

function EvidenceRow({ item, full, cited, open, toggle }: { item: TimelineItem; full?: EvidenceItem; cited: boolean; open: boolean; toggle: () => void }) {
  return (
    <li className="border-b border-line last:border-0">
      <button onClick={toggle} aria-expanded={open} className="group flex w-full items-start gap-3 py-3 text-left">
        <ChevronRight className={cn("mt-1 size-3.5 shrink-0 text-dim transition-transform", open && "rotate-90")} />
        <span className="num w-[68px] shrink-0 pt-px text-[13px] text-dim">{fmtTime(item.at)}</span>
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-center gap-x-2 text-[12.5px] text-dim">
            <span className="font-medium text-muted">{SOURCE_LABEL[item.source] ?? item.source}</span>
            {item.service && <span>{item.service}</span>}
            {cited && <span className="text-ai">Cited by the model</span>}
          </span>
          <span className={cn("mt-0.5 block text-[14px] leading-snug", !open && "line-clamp-2")}>{item.content || item.title}</span>
        </span>
      </button>
      {open && (
        <div className="mb-3 ml-[96px] space-y-2.5 rounded-lg bg-tint px-4 py-3 text-[13px]">
          <dl className="grid grid-cols-[110px_1fr] gap-y-1.5">
            {item.evidence_id && <><dt className="text-dim">Evidence ID</dt><dd className="id">{item.evidence_id}</dd></>}
            <dt className="text-dim">Time (UTC)</dt><dd className="num">{fmtTime(item.at, true)}</dd>
            <dt className="text-dim">Relevance</dt><dd className="num">{item.relevance.toFixed(2)} of 1</dd>
            {full?.value != null && <><dt className="text-dim">Value</dt><dd className="num">{fmtNum(full.value, 3)} {full.unit}</dd></>}
            {full?.trace_id && <><dt className="text-dim">Trace</dt><dd className="id break-all">{full.trace_id}</dd></>}
          </dl>
          {full?.query && <div><div className="mb-1 text-dim">Query used</div><code className="id block break-all rounded bg-surface px-2 py-1.5">{full.query}</code></div>}
          {item.source_ref && <a className="inline-flex items-center gap-1.5 text-accent hover:underline" href={item.source_ref} target="_blank" rel="noreferrer"><ExternalLink className="size-3.5" />Open the original record</a>}
          {full && Object.keys(full.meta ?? {}).length > 0 && (
            <details><summary className="cursor-pointer text-dim hover:text-fg">Raw record</summary>
              <pre className="id mt-1.5 max-h-56 overflow-auto rounded bg-surface p-2.5 leading-relaxed">{JSON.stringify(full.meta, null, 2)}</pre></details>
          )}
        </div>
      )}
    </li>
  );
}

/** Evidence for one incident: filter by source, search, expand a record for its detail. Nothing is shown as raw JSON until asked. */
export function EvidenceExplorer({ incidentId, cited }: { incidentId: string | null; cited?: Set<string> }) {
  const tl = useTimeline(incidentId);
  const ev = useEvidence(incidentId);
  const [src, setSrc] = useState<string>("all");
  const [svc, setSvc] = useState("all");
  const [text, setText] = useState("");
  const [strong, setStrong] = useState(false);
  const [open, setOpen] = useState<string | null>(null);

  const items = useMemo(() => tl.data?.items ?? [], [tl.data]);
  const full = useMemo(() => new Map((ev.data?.evidence ?? []).map((e) => [e.evidence_id, e])), [ev.data]);
  const counts = useMemo(() => items.reduce<Record<string, number>>((m, i) => ((m[i.source] = (m[i.source] ?? 0) + 1), m), {}), [items]);
  const services = useMemo(() => Array.from(new Set(items.map((i) => i.service).filter(Boolean) as string[])).sort(), [items]);
  const shown = items.filter((i) => (src === "all" || i.source === src) && (svc === "all" || i.service === svc) && (!strong || i.relevance >= 0.6)
    && (!text || `${i.content} ${i.title} ${i.service ?? ""}`.toLowerCase().includes(text.toLowerCase())));

  if (!incidentId) return <Empty title="Choose an incident">Evidence is gathered per incident, so there is nothing to show until one is selected.</Empty>;
  if (tl.error) return <Problem error={tl.error} />;
  if (tl.isLoading) return <Skeleton className="h-64" />;
  if (!items.length) return <Empty title="No evidence gathered yet">Evidence is read from metrics, logs, traces and cluster events when an investigation starts, or when you ask for it on the incident page.</Empty>;

  const chip = (id: string, label: string, n: number) => (
    <button key={id} onClick={() => setSrc(id)} aria-pressed={src === id}
      className={cn("h-8 rounded-full border px-3.5 text-[13px] transition-colors", src === id ? "border-accent bg-accent-soft font-medium text-accent" : "border-line-strong bg-surface text-muted hover:text-fg")}>
      {label} <span className="num ml-1 text-dim">{n}</span></button>
  );
  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-2">{chip("all", "All", items.length)}{Object.keys(counts).map((s) => chip(s, SOURCE_LABEL[s] ?? s, counts[s]))}</div>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <div className="relative w-full max-w-[280px]"><Search className="pointer-events-none absolute left-3 top-[10px] size-4 text-dim" />
          <input className="input pl-9" aria-label="Search evidence" placeholder="Search this evidence" value={text} onChange={(e) => setText(e.target.value)} /></div>
        <select aria-label="Service" className="input w-auto" value={svc} onChange={(e) => setSvc(e.target.value)}><option value="all">All services</option>{services.map((s) => <option key={s}>{s}</option>)}</select>
        <label className="flex items-center gap-2 text-[13.5px] text-muted"><input type="checkbox" checked={strong} onChange={(e) => setStrong(e.target.checked)} />Most relevant only</label>
        <span className="t-meta ml-auto">{shown.length} of {items.length}, oldest first, UTC</span>
      </div>
      {!shown.length ? <Empty title="Nothing matches those filters" /> : (
        <ul className="border-t border-line">{shown.map((i, idx) => {
          const k = `${i.at}-${idx}`;
          return <EvidenceRow key={k} item={i} full={i.evidence_id ? full.get(i.evidence_id) : undefined} cited={!!(i.evidence_id && cited?.has(i.evidence_id))} open={open === k} toggle={() => setOpen(open === k ? null : k)} />;
        })}</ul>
      )}
      <Provenance bundle={ev.data} />
    </div>
  );
}

/** How the evidence was gathered, and where it could not be. Closed by default. */
function Provenance({ bundle }: { bundle?: EvidenceBundle }) {
  if (!bundle) return null;
  return (
    <details className="mt-8 text-[13.5px]">
      <summary className="cursor-pointer text-accent">How this evidence was gathered{bundle.gaps.length ? `, with ${bundle.gaps.length} ${bundle.gaps.length === 1 ? "gap" : "gaps"}` : ""}</summary>
      <div className="mt-4 flex flex-wrap gap-x-6 gap-y-2">
        {ORDER.map((s) => <span key={s} className="inline-flex items-center gap-2 text-muted">{SOURCE_LABEL[s]}{bundle.quality[s] ? <Status tone={STATE_TONE[bundle.quality[s]!]}>{STATE_WORD[bundle.quality[s]!]}</Status> : <span className="text-dim">not queried</span>}</span>)}
      </div>
      {bundle.gaps.length > 0 && <p className="mt-3 max-w-2xl text-muted">Missing data is not proof that something did not happen. {bundle.gaps.map((g) => `${g.label}: ${g.detail}`).join(" ")}</p>}
      <table className="tbl mt-4">
        <thead><tr><th>Round</th><th>Source</th><th>Query</th><th>Result</th><th className="text-right">Records</th></tr></thead>
        <tbody>{bundle.retrievals.map((r, i) => (
          <tr key={i}><td className="num">{r.round}</td><td>{SOURCE_LABEL[r.source]}</td><td className="text-muted">{r.label}</td><td><Status tone={STATE_TONE[r.state]}>{STATE_WORD[r.state]}</Status></td><td className="num text-right">{r.records}</td></tr>))}</tbody>
      </table>
    </details>
  );
}
