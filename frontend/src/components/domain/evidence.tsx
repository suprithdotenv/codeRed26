"use client";
import { Check, ChevronRight, Copy, ExternalLink, RefreshCw, Search } from "lucide-react";
import { useSearchParams } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { Empty, Notice, Problem, Skeleton, Status, type Tone } from "@/components/ui/primitives";
import { api } from "@/lib/api";
import { useEvidence, useIncidentMutation, useTimeline } from "@/lib/hooks";
import type { EvidenceBundle, EvidenceItem, SourceName, SourceState, TimelineItem } from "@/lib/types";
import { cn, fmtNum, fmtTime } from "@/lib/utils";

export const SOURCE_LABEL: Record<string, string> = { prometheus: "Metrics", loki: "Logs", jaeger: "Traces", kubernetes: "Cluster events", trace: "TRACE", engineer: "Engineer" };
/** What kind of record it is, in plain words. */
const KIND_LABEL: Record<string, string> = { metric: "Metric summary", log: "Log line", trace: "Trace", k8s_event: "Cluster event", k8s_rollout: "Rollout", k8s_state: "Pod state" };
const STATE_TONE: Record<SourceState, Tone> = { OK: "ok", EMPTY: "accent", ERROR: "crit", SAMPLED: "warn" };
const STATE_WORD: Record<SourceState, string> = { OK: "retrieved", EMPTY: "no matching records", ERROR: "failed", SAMPLED: "partial" };
const ORDER: SourceName[] = ["prometheus", "loki", "jaeger", "kubernetes"];
const RANK: Record<SourceState, number> = { EMPTY: 0, OK: 1, SAMPLED: 2, ERROR: 3 };

/** Copies an evidence ID exactly as the backend issued it (the same string the investigation and the verifier cite). */
export function CopyId({ id, className }: { id: string; className?: string }) {
  const [done, setDone] = useState(false);
  const copy = async (e: React.MouseEvent) => {
    e.stopPropagation();
    try { await navigator.clipboard.writeText(id); }
    catch {
      const t = document.createElement("textarea"); t.value = id; t.setAttribute("readonly", ""); t.style.position = "fixed"; t.style.opacity = "0";
      document.body.appendChild(t); t.select(); try { document.execCommand("copy"); } finally { document.body.removeChild(t); }
    }
    setDone(true); window.setTimeout(() => setDone(false), 1600);
  };
  return (
    <button type="button" onClick={copy} data-testid="copy-id" aria-label={done ? `Copied ${id}` : `Copy evidence ID ${id}`} title={done ? "Copied" : "Copy ID"}
      className={cn("inline-grid size-7 shrink-0 place-items-center rounded-md text-dim transition-colors hover:bg-accent-soft hover:text-accent focus-visible:outline-2", done && "text-ok", className)}>
      {done ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
    </button>
  );
}

/** How the record was collected: the state of the retrieval (same round and source) that produced it. */
function collectionOf(rec: EvidenceItem, bundle?: EvidenceBundle): { tone: Tone; word: string } {
  const rows = (bundle?.retrievals ?? []).filter((r) => r.round === rec.round && r.source === rec.source && r.records > 0);
  if (!rows.length) return { tone: "neutral", word: "retrieved" };
  const worst = rows.reduce<SourceState>((w, r) => (RANK[r.state] > RANK[w] ? r.state : w), "OK");
  return { tone: STATE_TONE[worst], word: worst === "OK" ? "retrieved" : STATE_WORD[worst] };
}

function EvidenceRow({ rec, bundle, cited, open, toggle }: { rec: EvidenceItem; bundle?: EvidenceBundle; cited: boolean; open: boolean; toggle: () => void }) {
  const status = collectionOf(rec, bundle);
  return (
    <li id={`ev-${rec.evidence_id}`} data-testid="evidence-row" data-evidence-id={rec.evidence_id} className="scroll-mt-24 border-b border-line last:border-0">
      <div className="flex items-start gap-1 py-3">
        <button onClick={toggle} aria-expanded={open} aria-label={`${rec.evidence_id}: ${open ? "hide" : "show"} details`} className="group flex min-w-0 flex-1 items-start gap-3 text-left">
          <ChevronRight className={cn("mt-1 size-3.5 shrink-0 text-dim transition-transform", open && "rotate-90")} />
          <span className="min-w-0 flex-1">
            <span className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[12.5px] text-dim">
              <span data-testid="evidence-id" className="id rounded-md bg-accent-soft px-2 py-0.5 text-[12.5px] font-semibold text-accent">{rec.evidence_id}</span>
              <span className="font-medium text-muted">{SOURCE_LABEL[rec.source] ?? rec.source}</span>
              <span>{KIND_LABEL[rec.kind] ?? rec.kind.replace(/_/g, " ")}</span>
              {rec.service && <span className="text-fg">{rec.service}</span>}
              <span className="num">{fmtTime(rec.timestamp)}</span>
              <Status tone={status.tone}>{status.word}</Status>
              {cited && <span className="text-ai">Cited by the model</span>}
            </span>
            <span className={cn("mt-1 block text-[14px] leading-snug", !open && "line-clamp-2")}>{rec.content}</span>
          </span>
        </button>
        <CopyId id={rec.evidence_id} />
      </div>
      {open && (
        <div className="mb-3 ml-6 space-y-2.5 rounded-lg bg-tint px-4 py-3 text-[13px] sm:ml-[26px]">
          <dl className="grid grid-cols-[110px_1fr] gap-y-1.5">
            <dt className="text-dim">Evidence ID</dt><dd className="id flex items-center gap-1">{rec.evidence_id}<CopyId id={rec.evidence_id} /></dd>
            <dt className="text-dim">Source</dt><dd>{SOURCE_LABEL[rec.source] ?? rec.source}, {KIND_LABEL[rec.kind] ?? rec.kind}</dd>
            {rec.service && <><dt className="text-dim">Service</dt><dd>{rec.service}</dd></>}
            <dt className="text-dim">Time (UTC)</dt><dd className="num">{fmtTime(rec.timestamp, true)}</dd>
            <dt className="text-dim">Collection</dt><dd>{status.word}, in collection round {rec.round}</dd>
            <dt className="text-dim">Relevance</dt><dd className="num">{rec.relevance.toFixed(2)} of 1</dd>
            {rec.value != null && <><dt className="text-dim">Value</dt><dd className="num">{fmtNum(rec.value, 3)} {rec.unit}</dd></>}
            {rec.trace_id && <><dt className="text-dim">Trace</dt><dd className="id break-all">{rec.trace_id}</dd></>}
            <dt className="text-dim">Source record</dt><dd className="id break-all">{rec.source_record_id}</dd>
          </dl>
          {rec.query && <div><div className="mb-1 text-dim">Query used</div><code className="id block break-all rounded bg-surface px-2 py-1.5">{rec.query}</code></div>}
          {rec.source_ref && <a className="inline-flex items-center gap-1.5 text-accent hover:underline" href={rec.source_ref} target="_blank" rel="noreferrer"><ExternalLink className="size-3.5" />Open the original record</a>}
          {Object.keys(rec.meta ?? {}).length > 0 && (
            <details><summary className="cursor-pointer text-dim hover:text-fg">Raw record</summary>
              <pre className="id mt-1.5 max-h-56 overflow-auto rounded bg-surface p-2.5 leading-relaxed">{JSON.stringify(rec.meta, null, 2)}</pre></details>
          )}
        </div>
      )}
    </li>
  );
}

/** An alert, the incident opening or an engineer decision: context on the timeline, but NOT evidence, so it has no evidence ID. */
function ContextRow({ item }: { item: TimelineItem }) {
  return (
    <li data-testid="context-row" className="border-b border-line bg-tint/40 py-2.5 pl-[26px] last:border-0">
      <span className="flex flex-wrap items-center gap-x-2.5 text-[12.5px] text-dim">
        <span className="rounded-md border border-line-strong px-2 py-0.5 text-[12px] text-muted">{item.kind === "anomaly" ? "Alert" : item.kind === "decision" ? "Decision" : "Incident"}, no evidence ID</span>
        {item.service && <span className="text-fg">{item.service}</span>}<span className="num">{fmtTime(item.at)}</span>
      </span>
      <span className="mt-0.5 block text-[13.5px] text-muted">{item.title}{item.content ? `: ${item.content}` : ""}</span>
    </li>
  );
}

/** Evidence for one incident: every record shows its ID, source, type, service, time, content and how it was collected. */
export function EvidenceExplorer({ incidentId, cited }: { incidentId: string | null; cited?: Set<string> }) {
  const ev = useEvidence(incidentId);
  const tl = useTimeline(incidentId);
  const refresh = useIncidentMutation(incidentId ?? "", () => api.collectEvidence(incidentId!));
  const want = useSearchParams().get("ev");
  const [src, setSrc] = useState<string>("all");
  const [svc, setSvc] = useState("all");
  const [text, setText] = useState("");
  const [strong, setStrong] = useState(false);
  const [context, setContext] = useState(false);
  const [openId, setOpenId] = useState<string | null>(want);
  const scrolled = useRef<string | null>(null);

  const records = useMemo(() => [...(ev.data?.evidence ?? [])].sort((a, b) => a.timestamp.localeCompare(b.timestamp) || a.evidence_id.localeCompare(b.evidence_id)), [ev.data]);
  const extra = useMemo(() => (tl.data?.items ?? []).filter((i) => !i.evidence_id), [tl.data]);
  const counts = useMemo(() => records.reduce<Record<string, number>>((m, r) => ((m[r.source] = (m[r.source] ?? 0) + 1), m), {}), [records]);
  const services = useMemo(() => Array.from(new Set(records.map((r) => r.service).filter(Boolean) as string[])).sort(), [records]);
  const q = text.trim().toLowerCase();
  const shown = records.filter((r) => (src === "all" || r.source === src) && (svc === "all" || r.service === svc) && (!strong || r.relevance >= 0.6)
    && (!q || `${r.evidence_id} ${r.content} ${r.kind} ${KIND_LABEL[r.kind] ?? ""} ${r.service ?? ""} ${r.source}`.toLowerCase().includes(q)));
  const rows = useMemo(() => {
    const evRows = shown.map((r) => ({ at: r.timestamp, rec: r as EvidenceItem | null, item: null as TimelineItem | null }));
    const ctxRows = context && src === "all" && svc === "all" && !q ? extra.map((i) => ({ at: i.at, rec: null, item: i })) : [];
    return [...evRows, ...ctxRows].sort((a, b) => a.at.localeCompare(b.at));
  }, [shown, extra, context, src, svc, q]);

  // Opening a specific record from a link (?ev=EV-007): reveal it once the data has loaded, clearing filters that would hide it.
  useEffect(() => {
    if (!want || scrolled.current === want || !records.some((r) => r.evidence_id === want)) return;
    scrolled.current = want; setOpenId(want); setSrc("all"); setSvc("all"); setText(""); setStrong(false);
    window.setTimeout(() => document.getElementById(`ev-${want}`)?.scrollIntoView({ block: "center", behavior: "smooth" }), 80);
  }, [want, records]);

  if (!incidentId) return <Empty title="Choose an incident">Evidence is gathered per incident, so there is nothing to show until one is selected.</Empty>;
  if (ev.error) return <Problem error={ev.error} />;
  if (ev.isLoading) return <Skeleton className="h-64" />;
  const refreshBtn = (label: string) => (
    <button type="button" onClick={() => refresh.mutate(undefined)} disabled={refresh.isPending} data-testid="refresh-evidence" className="btn btn-secondary h-9 gap-2 px-3.5 text-[13.5px]">
      <RefreshCw className={cn("size-3.5", refresh.isPending && "animate-spin")} />{refresh.isPending ? "Collecting…" : label}</button>
  );
  if (!records.length) return (
    <Empty title="No evidence gathered yet" action={refreshBtn("Collect evidence")}>
      TRACE reads metrics, logs, traces and cluster events for an incident when it opens or grows, and when an investigation starts.{refresh.error ? " The last attempt failed, so try again in a moment." : ""}</Empty>
  );

  const chip = (id: string, label: string, n: number) => (
    <button key={id} onClick={() => setSrc(id)} aria-pressed={src === id}
      className={cn("h-8 rounded-full border px-3.5 text-[13px] transition-colors", src === id ? "border-accent bg-accent-soft font-medium text-accent" : "border-line-strong bg-surface text-muted hover:text-fg")}>
      {label} <span className="num ml-1 text-dim">{n}</span></button>
  );
  return (
    <div>
      {ev.data?.stale && (
        <div className="mb-4"><Notice tone="warn"><span className="flex flex-wrap items-center justify-between gap-3">
          <span>This incident has newer alerts than the evidence{ev.data.collected_at ? `, which was last collected at ${fmtTime(ev.data.collected_at)} UTC` : ""}. Refresh to add what is new; existing IDs do not change.</span>
          {refreshBtn("Refresh evidence")}</span></Notice></div>
      )}
      <div className="mb-3 flex flex-wrap items-center gap-2">{chip("all", "All", records.length)}{Object.keys(counts).map((s) => chip(s, SOURCE_LABEL[s] ?? s, counts[s]))}</div>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <div className="relative w-full max-w-[300px]"><Search className="pointer-events-none absolute left-3 top-[10px] size-4 text-dim" />
          <input className="input pl-9" aria-label="Search evidence" placeholder="Search text or an ID such as EV-007" value={text} onChange={(e) => setText(e.target.value)} /></div>
        <select aria-label="Service" className="input w-auto" value={svc} onChange={(e) => setSvc(e.target.value)}><option value="all">All services</option>{services.map((s) => <option key={s}>{s}</option>)}</select>
        <label className="flex items-center gap-2 text-[13.5px] text-muted"><input type="checkbox" checked={strong} onChange={(e) => setStrong(e.target.checked)} />Most relevant only</label>
        <label className="flex items-center gap-2 text-[13.5px] text-muted"><input type="checkbox" data-testid="show-context" checked={context} onChange={(e) => setContext(e.target.checked)} />Also show alerts and decisions</label>
        <span className="t-meta ml-auto" data-testid="evidence-count">{shown.length} of {records.length} records, oldest first, UTC</span>
        {!ev.data?.stale && refreshBtn("Refresh evidence")}
      </div>
      {ev.data?.collected_at && <p className="t-meta mb-2">Last collected {fmtTime(ev.data.collected_at)} UTC. Refreshing adds new records with new IDs and never renumbers existing ones.</p>}
      {!rows.length ? <Empty title="Nothing matches those filters" /> : (
        <ul className="border-t border-line">{rows.map((r, idx) => r.rec
          ? <EvidenceRow key={r.rec.evidence_id} rec={r.rec} bundle={ev.data} cited={!!cited?.has(r.rec.evidence_id)} open={openId === r.rec.evidence_id} toggle={() => setOpenId(openId === r.rec!.evidence_id ? null : r.rec!.evidence_id)} />
          : <ContextRow key={`c-${idx}`} item={r.item!} />)}</ul>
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
      <div className="mt-4 overflow-x-auto">
        <table className="tbl min-w-[560px]">
          <thead><tr><th>Round</th><th>Source</th><th>Query</th><th>Result</th><th className="text-right">Records</th></tr></thead>
          <tbody>{bundle.retrievals.map((r, i) => (
            <tr key={i}><td className="num">{r.round}</td><td>{SOURCE_LABEL[r.source]}</td><td className="text-muted">{r.label}</td><td><Status tone={STATE_TONE[r.state]}>{STATE_WORD[r.state]}</Status></td><td className="num text-right">{r.records}</td></tr>))}</tbody>
        </table>
      </div>
    </details>
  );
}
