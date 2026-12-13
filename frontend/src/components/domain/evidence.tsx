"use client";
import { Activity, BarChart3, Box, Check, ChevronRight, Clock, Copy, ExternalLink, FileText, Hash, ListTree, RefreshCw, Search, ShieldAlert, TriangleAlert, UserRound } from "lucide-react";
import { useSearchParams } from "next/navigation";
import { useEffect, useMemo, useRef, useState, type ComponentType } from "react";
import { Empty, Notice, Problem, Skeleton, Status, type Tone } from "@/components/ui/primitives";
import { api } from "@/lib/api";
import { useEvidence, useIncidentMutation, useTimeline } from "@/lib/hooks";
import type { EvidenceBundle, EvidenceItem, SourceName, SourceState, TimelineItem } from "@/lib/types";
import { cn, fmtNum, fmtTime, istText } from "@/lib/utils";

export const SOURCE_LABEL: Record<string, string> = { prometheus: "Metrics", loki: "Logs", jaeger: "Traces", kubernetes: "Cluster events", trace: "ORBIT", engineer: "Engineer" };
/** What kind of record it is, in plain words. */
const KIND_LABEL: Record<string, string> = { metric: "Metric summary", log: "Log line", trace: "Trace", k8s_event: "Cluster event", k8s_rollout: "Rollout", k8s_state: "Pod state" };
const STATE_TONE: Record<SourceState, Tone> = { OK: "ok", EMPTY: "accent", ERROR: "crit", SAMPLED: "warn" };
const STATE_WORD: Record<SourceState, string> = { OK: "retrieved", EMPTY: "no matching records", ERROR: "failed", SAMPLED: "partial" };
const ORDER: SourceName[] = ["prometheus", "loki", "jaeger", "kubernetes"];
const RANK: Record<SourceState, number> = { EMPTY: 0, OK: 1, SAMPLED: 2, ERROR: 3 };

/* ------------------------------------------------------------------ categories (derived only from fields the API returns) */
type Cat = "cluster" | "podkill" | "metrics" | "logs" | "traces" | "engineer";
const CAT_LABEL: Record<Cat, string> = { cluster: "Cluster", podkill: "Podkills", metrics: "Metrics", logs: "Logs", traces: "Traces", engineer: "Engineer" };
const FILTER_LABEL: Record<Cat, string> = { cluster: "Cluster Events", podkill: "Podkills", metrics: "Metrics", logs: "Logs", traces: "Traces", engineer: "Engineer" };
const CATS: Cat[] = ["cluster", "podkill", "metrics", "logs", "traces", "engineer"];
/** The three categories drawn on the timeline, with their fixed legend colours. */
const BAR: Partial<Record<Cat, string>> = { cluster: "#1fa37a", podkill: "#e04848", metrics: "#f2a33a" };
/** Kubernetes reasons that mean a pod was killed or evicted. */
const KILL = new Set(["Killing", "OOMKilling", "Evicted", "Preempting", "FailedKillPod", "Kill", "NodeNotReady"]);

const meta = (r: EvidenceItem) => (r.meta ?? {}) as Record<string, unknown>;
function catOf(r: EvidenceItem): Cat {
  if (r.source === "prometheus") return "metrics";
  if (r.source === "loki") return "logs";
  if (r.source === "jaeger") return "traces";
  const m = meta(r);
  if (r.kind === "k8s_event" && KILL.has(String(m.reason ?? ""))) return "podkill";
  if (r.kind === "k8s_state" && (m.last_reason || m.waiting === "CrashLoopBackOff")) return "podkill";
  return "cluster";
}

const REASON_TITLE: Record<string, string> = {
  Killing: "Pod Killing", OOMKilling: "Pod OOM killed", Evicted: "Pod Evicted", Preempting: "Pod Preempted", SuccessfulCreate: "Pod Created", Created: "Container Created",
  Scheduled: "Pod Scheduled", Started: "Container Started", Pulled: "Image Pulled", Pulling: "Pulling Image", BackOff: "Back-off Restarting", Unhealthy: "Probe Failed",
  ScalingReplicaSet: "Scaling ReplicaSet", SuccessfulDelete: "Pod Deleted", FailedScheduling: "Scheduling Failed", Failed: "Container Failed",
};
const METRIC_TITLE: Record<string, string> = {
  latency_p95: "P95 request latency", latency_p99: "P99 request latency", error_rate: "Error rate", throughput: "Request throughput", request_rate: "Request rate",
  cpu: "CPU usage", memory_pct: "Memory usage", memory: "Memory usage", restart_count: "Container restarts", availability: "Availability",
};
const words = (s: string) => s.replace(/_/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2").replace(/^\w/, (c) => c.toUpperCase());
function titleOf(r: EvidenceItem): string {
  const m = meta(r);
  if (r.kind === "k8s_event") { const why = String(m.reason ?? ""); return REASON_TITLE[why] ?? (why ? words(why) : "Cluster event"); }
  if (r.kind === "k8s_state") return m.last_reason ? `Pod terminated: ${String(m.last_reason)}` : m.waiting ? `Pod waiting: ${String(m.waiting)}` : "Pod state";
  if (r.kind === "k8s_rollout") return m.rollout_in_window ? "Rollout in window" : "No rollout in window";
  if (r.source === "prometheus") return r.metric ? METRIC_TITLE[r.metric] ?? words(r.metric) : "Metric";
  if (r.source === "jaeger") return "Request trace";
  return "Log";
}

const ICON: Record<Cat, { icon: ComponentType<{ className?: string; strokeWidth?: number }>; box: string }> = {
  cluster: { icon: Box, box: "bg-[#e3f6ef] text-[#138a66]" },
  podkill: { icon: TriangleAlert, box: "bg-[#fde9e9] text-[#d23c3c]" },
  metrics: { icon: BarChart3, box: "bg-[#fff1dd] text-[#d9861a]" },
  logs: { icon: FileText, box: "bg-[#e9eef3] text-[#4b6478]" },
  traces: { icon: Activity, box: "bg-[#e5f0fb] text-[#2f6fb0]" },
  engineer: { icon: UserRound, box: "bg-ai-soft text-ai" },
};
const CHIP: Record<Cat, string> = {
  cluster: "bg-[#ddf4ec] text-[#11795a]", podkill: "bg-[#fde4e4] text-[#c12f2f]", metrics: "bg-[#ffefd9] text-[#a86410]",
  logs: "bg-[#e6edf3] text-[#3f586b]", traces: "bg-[#e1ecf8] text-[#2a62a0]", engineer: "bg-ai-soft text-ai",
};
const DOT: Record<Cat, string> = { cluster: "bg-[#1fa37a]", podkill: "bg-[#3b6fd6]", metrics: "bg-[#f2a33a]", logs: "bg-[#3b6fd6]", traces: "bg-[#25a5c7]", engineer: "bg-ai" };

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

/** One entry in the stream: a piece of evidence (with an ID), or timeline context (an engineer decision or an alert), which has none. */
type Entry = { key: string; at: string; cat: Cat; title: string; service: string | null; text: string; rec: EvidenceItem | null; item: TimelineItem | null };
const hhmmss = (iso: string) => fmtTime(iso).slice(0, 8);

/* ------------------------------------------------------------------ explorer */
/** Evidence for one incident as a forensic explorer: category filters, search, a timeline, the stream and an inspector. */
export function EvidenceExplorer({ incidentId, cited }: { incidentId: string | null; cited?: Set<string> }) {
  const ev = useEvidence(incidentId);
  const tl = useTimeline(incidentId);
  const refresh = useIncidentMutation(incidentId ?? "", () => api.collectEvidence(incidentId!));
  const want = useSearchParams().get("ev");
  const [cat, setCat] = useState<Cat | "all">("all");
  const [svc, setSvc] = useState("all");
  const [text, setText] = useState("");
  const [strong, setStrong] = useState(false);
  const [alerts, setAlerts] = useState(false);
  const [selKey, setSelKey] = useState<string | null>(want ? `ev:${want}` : null);
  const scrolled = useRef<string | null>(null);
  const listRef = useRef<HTMLUListElement>(null);

  const records = useMemo(() => ev.data?.evidence ?? [], [ev.data]);
  const entries = useMemo<Entry[]>(() => {
    const evs: Entry[] = records.map((r) => ({ key: `ev:${r.evidence_id}`, at: r.timestamp, cat: catOf(r), title: titleOf(r), service: r.service, text: istText(r.content), rec: r, item: null }));
    const ctx: Entry[] = (tl.data?.items ?? []).filter((i) => !i.evidence_id && (i.source === "engineer" || (alerts && i.kind === "anomaly")))
      .map((i, n) => ({ key: `ctx:${i.at}:${n}`, at: i.at, cat: i.source === "engineer" ? "engineer" : "cluster", title: i.source === "engineer" ? "Engineer decision" : "Alert", service: i.service, text: `${i.title}${i.content ? `: ${i.content}` : ""}`, rec: null, item: i }));
    // newest first, as an incident is read backwards from the latest signal
    return [...evs, ...ctx].sort((a, b) => b.at.localeCompare(a.at) || b.key.localeCompare(a.key));
  }, [records, tl.data, alerts]);

  const services = useMemo(() => Array.from(new Set(records.map((r) => r.service).filter(Boolean) as string[])).sort(), [records]);
  const q = text.trim().toLowerCase();
  // every filter except the category one; the category chips count what the other filters leave
  const base = useMemo(() => entries.filter((e) => (svc === "all" || e.service === svc) && (!strong || (e.rec ? e.rec.relevance >= 0.6 : true))
    && (!q || `${e.rec?.evidence_id ?? ""} ${e.title} ${e.text} ${e.rec?.kind ?? ""} ${e.service ?? ""} ${e.rec ? SOURCE_LABEL[e.rec.source] : "engineer"}`.toLowerCase().includes(q))), [entries, svc, strong, q]);
  const counts = useMemo(() => CATS.reduce<Record<string, number>>((m, c) => ((m[c] = base.filter((e) => e.cat === c && (c !== "cluster" || e.rec)).length), m), {}), [base]);
  const shown = useMemo(() => base.filter((e) => cat === "all" || (e.cat === cat && (cat !== "cluster" || e.rec))), [base, cat]);
  const sel = shown.find((e) => e.key === selKey) ?? shown[0] ?? null;

  // Opening a specific record from a link (?ev=EV-007): select it once the data has loaded, clearing filters that would hide it.
  useEffect(() => {
    if (!want || scrolled.current === want || !records.some((r) => r.evidence_id === want)) return;
    scrolled.current = want; setSelKey(`ev:${want}`); setCat("all"); setSvc("all"); setText(""); setStrong(false);
    window.setTimeout(() => document.getElementById(`ev-${want}`)?.scrollIntoView({ block: "center", behavior: "smooth" }), 80);
  }, [want, records]);

  if (!incidentId) return <Empty title="Choose an incident">Evidence is gathered per incident, so there is nothing to show until one is selected.</Empty>;
  if (ev.error) return <Problem error={ev.error} />;
  if (ev.isLoading) return <Skeleton className="h-64" />;
  const refreshBtn = (label: string) => (
    <button type="button" onClick={() => refresh.mutate(undefined)} disabled={refresh.isPending} data-testid="refresh-evidence" className="btn btn-secondary h-10 gap-2 rounded-xl px-3.5 text-[13.5px]">
      <RefreshCw className={cn("size-3.5", refresh.isPending && "animate-spin")} />{refresh.isPending ? "Collecting…" : label}</button>
  );
  if (!records.length) return (
    <Empty title="No evidence gathered yet" action={refreshBtn("Collect evidence")}>
      ORBIT reads metrics, logs, traces and cluster events for an incident when it opens or grows, and when an investigation starts.{refresh.error ? " The last attempt failed, so try again in a moment." : ""}</Empty>
  );

  const pick = (key: string) => { setSelKey(key); window.setTimeout(() => document.querySelector(`[data-entry="${CSS.escape(key)}"]`)?.scrollIntoView({ block: "nearest", behavior: "smooth" }), 30); };
  const chip = (id: Cat | "all", label: string, n: number) => (
    <button key={id} type="button" onClick={() => setCat(id)} aria-pressed={cat === id}
      className={cn("inline-flex h-10 items-center gap-2 rounded-full border px-4 text-[14px] font-medium transition-colors",
        cat === id ? "border-transparent bg-accent text-white shadow-[0_4px_14px_-6px_rgba(14,117,112,0.7)]" : "border-line bg-surface text-fg hover:border-aqua")}>
      {label}<span className={cn("num rounded-full px-1.5 text-[12.5px]", cat === id ? "bg-white/20 text-white" : "bg-tint text-muted")}>{n}</span></button>
  );

  return (
    <div className="space-y-4" data-testid="evidence-explorer">
      {ev.data?.stale && (
        <Notice tone="warn"><span className="flex flex-wrap items-center justify-between gap-3">
          <span>This incident has newer alerts than the evidence{ev.data.collected_at ? `, which was last collected at ${fmtTime(ev.data.collected_at)}` : ""}. Refresh to add what is new; existing IDs do not change.</span>
          {refreshBtn("Refresh evidence")}</span></Notice>
      )}

      <div role="group" aria-label="Evidence categories" className="flex flex-wrap items-center gap-2.5">
        {chip("all", "All", base.filter((e) => e.rec || e.cat === "engineer").length)}
        {CATS.map((c) => chip(c, FILTER_LABEL[c], counts[c] ?? 0))}
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <div className="relative w-full sm:w-[min(480px,100%)]"><Search className="pointer-events-none absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-dim" />
          <input className="input h-10 rounded-xl pl-10" aria-label="Search evidence" placeholder="Search evidence, service, message or source…" value={text} onChange={(e) => setText(e.target.value)} /></div>
        <select aria-label="Service" className="input h-10 w-auto rounded-xl" value={svc} onChange={(e) => setSvc(e.target.value)}><option value="all">All services</option>{services.map((s) => <option key={s}>{s}</option>)}</select>
        <label className="flex items-center gap-2 text-[14px] text-fg"><input type="checkbox" className="size-4 accent-[#0e7570]" checked={strong} onChange={(e) => setStrong(e.target.checked)} />Most relevant only</label>
        <label className="flex items-center gap-2 text-[13.5px] text-muted"><input type="checkbox" className="size-4 accent-[#0e7570]" data-testid="show-context" checked={alerts} onChange={(e) => setAlerts(e.target.checked)} />Also show alerts</label>
        <span className="ml-auto flex items-center gap-3">{!ev.data?.stale && refreshBtn("Refresh evidence")}</span>
      </div>

      <TimelineChart entries={base} active={cat} onPick={(k) => { setCat("all"); pick(k); }} />

      <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-4 xl:grid-cols-[minmax(0,1.65fr)_minmax(0,1fr)]">
        <section className="card overflow-hidden" aria-label="Evidence stream">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-5 py-3.5">
            <h2 className="flex items-center gap-3 text-[17px] font-semibold"><span className="grid size-8 place-items-center rounded-lg bg-accent-soft text-accent"><ListTree className="size-[18px]" /></span>Evidence stream</h2>
            <span className="t-meta" data-testid="evidence-count">{shown.filter((e) => e.rec).length} of {records.length} records, newest first, IST</span>
          </div>
          {!shown.length ? <div className="px-5"><Empty title="Nothing matches those filters">Clear the search or choose another category.</Empty></div> : (
            <ul ref={listRef} className="relative max-h-[720px] overflow-y-auto py-2">
              <span aria-hidden className="absolute bottom-4 left-[29px] top-4 w-px bg-line-strong" />
              {shown.map((e) => <StreamRow key={e.key} e={e} on={sel?.key === e.key} cited={!!e.rec && !!cited?.has(e.rec.evidence_id)} onPick={() => setSelKey(e.key)} />)}
            </ul>
          )}
        </section>
        <div className="xl:sticky xl:top-6"><Inspector e={sel} bundle={ev.data} cited={!!sel?.rec && !!cited?.has(sel.rec.evidence_id)} /></div>
      </div>

      {ev.data?.collected_at && <p className="t-meta">Last collected {fmtTime(ev.data.collected_at)}. Refreshing adds new records with new IDs and never renumbers existing ones.</p>}
      <Provenance bundle={ev.data} />
    </div>
  );
}

/* ------------------------------------------------------------------ stream */
function StreamRow({ e, on, cited, onPick }: { e: Entry; on: boolean; cited: boolean; onPick: () => void }) {
  const I = ICON[e.cat]; const Icon = I.icon;
  const isEv = !!e.rec;
  return (
    <li id={isEv ? `ev-${e.rec!.evidence_id}` : undefined} data-entry={e.key} data-testid={isEv ? "evidence-row" : "context-row"} data-evidence-id={e.rec?.evidence_id} className="relative scroll-mt-24 px-2">
      {on && <span aria-hidden className="absolute inset-y-1 left-0 w-1 rounded-r-full bg-accent" />}
      <button type="button" onClick={onPick} aria-pressed={on} aria-label={`${e.title}${e.service ? `, ${e.service}` : ""}${isEv ? `, ${e.rec!.evidence_id}` : ""}`}
        className={cn("group relative grid w-full grid-cols-[24px_auto_minmax(0,1fr)] items-center gap-x-3 rounded-xl py-3 pl-3 pr-3 text-left transition-colors sm:grid-cols-[24px_88px_44px_minmax(0,1fr)_auto]",
          on ? "bg-[#e6f5f2] shadow-[inset_0_0_0_1px_rgba(14,117,112,0.12)]" : "hover:bg-tint/70")}>
        <span className="relative z-10 grid place-items-center"><span className={cn("size-2.5 rounded-full ring-4 ring-surface", DOT[e.cat], on && "ring-[#e6f5f2]")} /></span>
        <span className="flex flex-col leading-tight max-sm:hidden"><span className="num text-[13.5px] text-muted">{hhmmss(e.at)} <span className="text-[11.5px]">IST</span></span>
          {isEv ? <span data-testid="evidence-id" className="id mt-0.5 text-[11.5px] text-dim">{e.rec!.evidence_id}</span> : <span className="mt-0.5 text-[11px] text-dim">no evidence ID</span>}</span>
        <span className={cn("grid size-11 place-items-center rounded-xl shadow-[inset_0_0_0_1px_rgba(16,40,46,0.06)]", I.box)}><Icon className="size-[22px]" strokeWidth={1.9} /></span>
        <span className="col-span-2 min-w-0 sm:col-span-1">
          <span className="flex flex-wrap items-baseline gap-x-2 text-[15px]"><b className="font-semibold">{e.title}</b>{e.service && <><span className="text-line-strong">|</span><span className="font-medium text-muted">{e.service}</span></>}</span>
          <span className="mt-0.5 block truncate text-[13.5px] text-muted" title={e.text}>{e.text}</span>
          <span className="mt-0.5 flex gap-2 text-[11.5px] text-dim sm:hidden"><span className="num">{hhmmss(e.at)} IST</span>{isEv && <span className="id">{e.rec!.evidence_id}</span>}</span>
          {cited && <span className="mt-1 inline-block text-[12px] font-medium text-ai">Cited by the model</span>}
        </span>
        <span className="hidden items-center gap-2 sm:flex"><span className={cn("rounded-full px-3 py-1 text-[12.5px] font-semibold", CHIP[e.cat])}>{CAT_LABEL[e.cat]}</span>
          <ChevronRight className={cn("size-[18px] text-dim transition-transform group-hover:translate-x-0.5", on && "text-accent")} /></span>
      </button>
    </li>
  );
}

/* ------------------------------------------------------------------ timeline */
/** Evidence over time, bucketed; each bucket shows a bar per category (Cluster, Podkills, Metrics) in its legend colour.
 *  Selecting a bucket selects its latest record in the stream. */
function TimelineChart({ entries, active, onPick }: { entries: Entry[]; active: Cat | "all"; onPick: (key: string) => void }) {
  const drawn = entries.filter((e) => e.rec && BAR[e.cat]);
  const model = useMemo(() => {
    if (!drawn.length) return null;
    const ts = drawn.map((e) => Date.parse(e.at));
    let lo = Math.min(...ts), hi = Math.max(...ts);
    if (hi - lo < 60_000) { lo -= 30_000; hi += 30_000; }
    const N = 56; const step = (hi - lo) / N;
    const buckets = Array.from({ length: N }, (_, i) => ({ i, from: lo + i * step, n: { cluster: 0, podkill: 0, metrics: 0 } as Record<"cluster" | "podkill" | "metrics", number>, latest: null as Entry | null }));
    for (const e of drawn) {
      const b = buckets[Math.min(N - 1, Math.floor((Date.parse(e.at) - lo) / step))];
      b.n[e.cat as "cluster" | "podkill" | "metrics"]++;
      if (!b.latest || e.at > b.latest.at) b.latest = e;
    }
    const max = Math.max(1, ...buckets.flatMap((b) => Object.values(b.n)));
    const ticks = Array.from({ length: 6 }, (_, k) => lo + ((hi - lo) * k) / 5);
    return { buckets, max, ticks, lo, hi };
  }, [drawn]);

  return (
    <section className="card px-5 pb-3 pt-4" aria-label="Evidence timeline">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-3">
        <h2 className="flex items-center gap-3 text-[17px] font-semibold"><span className="grid size-8 place-items-center rounded-lg bg-accent-soft text-accent"><BarChart3 className="size-[18px]" /></span>Evidence timeline</h2>
        <ul className="flex items-center gap-5 text-[14px]" aria-label="Legend">
          {(["cluster", "podkill", "metrics"] as const).map((c) => <li key={c} className="flex items-center gap-2"><span className="size-3 rounded-full" style={{ background: BAR[c] }} />{CAT_LABEL[c]}</li>)}
        </ul>
      </div>
      {!model ? <p className="py-6 text-[13.5px] text-muted">No cluster, pod-kill or metric records match the current filters. Logs, traces and engineer notes are listed in the stream.</p> : (
        <>
          <div className="relative flex h-[88px] items-end gap-[3px] border-b border-line" role="list">
            {[0.33, 0.66].map((y) => <span key={y} aria-hidden className="absolute inset-x-0 border-t border-dashed border-line" style={{ bottom: `${y * 100}%` }} />)}
            {model.buckets.map((b) => {
              const total = b.n.cluster + b.n.podkill + b.n.metrics;
              return (
                <button key={b.i} type="button" role="listitem" disabled={!total} onClick={() => b.latest && onPick(b.latest.key)}
                  aria-label={total ? `${fmtTime(new Date(b.from).toISOString()).slice(0, 5)} IST: ${b.n.cluster} cluster, ${b.n.podkill} pod kills, ${b.n.metrics} metrics` : undefined}
                  title={total ? `${fmtTime(new Date(b.from).toISOString()).slice(0, 8)} IST · Cluster ${b.n.cluster} · Podkills ${b.n.podkill} · Metrics ${b.n.metrics}` : undefined}
                  className={cn("relative z-10 flex h-full min-w-0 flex-1 items-end justify-center gap-px rounded-t-sm", total ? "cursor-pointer hover:bg-tint" : "cursor-default")}>
                  {(["cluster", "podkill", "metrics"] as const).map((c) => b.n[c] > 0 && (
                    <span key={c} className="w-full max-w-[9px] rounded-t-[3px] transition-opacity" style={{ height: `${Math.max(10, (b.n[c] / model.max) * 92)}%`, background: BAR[c], opacity: active === "all" || active === c ? 0.92 : 0.25 }} />
                  ))}
                </button>
              );
            })}
          </div>
          <div className="mt-1.5 flex justify-between text-[12.5px] text-muted"><span className="sr-only">Time axis, IST:</span>{model.ticks.map((t) => <span key={t} className="num">{fmtTime(new Date(t).toISOString()).slice(0, 5)}</span>)}</div>
        </>
      )}
    </section>
  );
}

/* ------------------------------------------------------------------ inspector */
function Inspector({ e, bundle, cited }: { e: Entry | null; bundle?: EvidenceBundle; cited: boolean }) {
  if (!e) return <section className="card p-5" aria-label="Evidence inspector"><p className="text-[14px] text-muted">Select a record to inspect it.</p></section>;
  const I = ICON[e.cat]; const Icon = I.icon; const r = e.rec; const m = r ? meta(r) : {};
  const status = r ? collectionOf(r, bundle) : null;
  const k8sType = r?.kind === "k8s_event" ? String(m.type ?? "") : "";
  const baseline = typeof m.baseline_median === "number" ? m.baseline_median : null;
  const observed = r?.value != null ? `${fmtNum(r.value, 3)}${r.unit ? ` ${r.unit}` : ""}` : typeof m.last_value === "number" ? `${fmtNum(m.last_value, 3)}${r?.unit ? ` ${r.unit}` : ""}` : typeof m.count === "number" ? `${m.count} ${Number(m.count) === 1 ? "occurrence" : "occurrences"}` : "Not a measured value";
  const record: [string, string][] = r ? [
    ["Kind", KIND_LABEL[r.kind] ?? r.kind], ["Source", `${SOURCE_LABEL[r.source] ?? r.source} (${r.source})`], ["Record", r.source_record_id], ["Time", fmtTime(r.timestamp, true)],
    ...(r.metric ? [["Metric", r.metric] as [string, string]] : []), ...(r.trace_id ? [["Trace", r.trace_id] as [string, string]] : []),
    ...Object.entries(m).filter(([, v]) => v != null && typeof v !== "object").map(([k, v]) => [words(k), String(v)] as [string, string]),
    ["Round", String(r.round)],
  ] : e.item ? [["Kind", e.item.kind], ["Source", e.item.source], ["Time", fmtTime(e.item.at, true)], ["Title", e.item.title]] : [];

  return (
    <section className="card overflow-hidden" aria-label="Evidence inspector" data-testid="evidence-inspector">
      <div className="px-5 pb-4 pt-4">
        <div className="t-kicker text-accent">Selected evidence · {CAT_LABEL[e.cat]}</div>
        <h2 className="mt-2 flex items-start gap-3 text-[19px] font-semibold leading-snug"><span className={cn("mt-0.5 grid size-9 shrink-0 place-items-center rounded-lg", I.box)}><Icon className="size-5" strokeWidth={1.9} /></span>
          <span className="min-w-0">{e.title}{e.service && <><span className="mx-2 text-line-strong">|</span><span className="font-medium">{e.service}</span></>}</span></h2>
        <p className="mt-2 break-words text-[14px] text-muted">{e.text}</p>
        <p className="mt-1.5 text-[12.5px] text-dim">Source: {r ? `${SOURCE_LABEL[r.source] ?? r.source}, ${KIND_LABEL[r.kind] ?? r.kind}` : e.cat === "engineer" ? "Engineer decision on the incident timeline" : "Alert on the incident timeline"}</p>
      </div>
      <dl className="grid grid-cols-2 border-y border-line">
        <Meta icon={Clock} label="Timestamp"><span className="num">{fmtTime(e.at)}</span></Meta>
        <Meta icon={ShieldAlert} label="Severity" right>{k8sType ? <span className={cn("rounded-full px-2.5 py-0.5 text-[12.5px] font-semibold", k8sType === "Warning" ? "bg-warn-soft text-warn" : CHIP[e.cat])}>{k8sType}</span> : <span className={cn("rounded-full px-2.5 py-0.5 text-[12.5px] font-semibold", CHIP[e.cat])}>{CAT_LABEL[e.cat]}</span>}</Meta>
        <Meta icon={Box} label="Service" top>{e.service ?? <span className="text-dim">Not tied to a service</span>}</Meta>
        <Meta icon={Hash} label="Evidence ID" top right>{r ? <span className="flex items-center gap-1"><span className="id">{r.evidence_id}</span><CopyId id={r.evidence_id} /></span> : <span className="text-[13px] text-dim">None: context, not evidence</span>}</Meta>
      </dl>
      <div className="space-y-3 p-4">
        <div className="rounded-xl bg-tint/70 p-4">
          <h3 className="mb-2 flex items-center gap-2 text-[14.5px] font-semibold"><FileText className="size-4 text-accent" />Full record</h3>
          <dl className="grid grid-cols-[minmax(86px,auto)_minmax(0,1fr)] gap-x-3 gap-y-1 font-mono text-[12.5px]">
            {record.map(([k, v]) => <div key={k} className="contents"><dt className="text-dim">{k}</dt><dd className="break-all text-fg">: {v}</dd></div>)}
          </dl>
          {r && <p className="mt-3 whitespace-pre-wrap break-words [overflow-wrap:anywhere] rounded-lg bg-surface p-2.5 font-mono text-[12.5px] leading-relaxed">{istText(r.content)}</p>}
          {r?.query && <details className="mt-2 text-[12.5px]"><summary className="cursor-pointer text-accent">Query used</summary><code className="id mt-1 block break-all rounded bg-surface px-2 py-1.5">{r.query}</code></details>}
          {r && Object.keys(m).length > 0 && <details className="mt-2 text-[12.5px]"><summary className="cursor-pointer text-accent">Raw record</summary><pre className="id mt-1 max-h-56 overflow-auto rounded bg-surface p-2.5 leading-relaxed">{JSON.stringify(m, null, 2)}</pre></details>}
          {r?.source_ref && <a className="mt-2 inline-flex items-center gap-1.5 text-[13px] text-accent hover:underline" href={r.source_ref} target="_blank" rel="noreferrer"><ExternalLink className="size-3.5" />Open the original record</a>}
        </div>
        {r && (
          <div className="rounded-xl bg-tint/70 p-4">
            <h3 className="mb-2 flex items-center gap-2 text-[14.5px] font-semibold"><BarChart3 className="size-4 text-accent" />Telemetry breakdown</h3>
            <dl className="grid grid-cols-[minmax(110px,auto)_minmax(0,1fr)] gap-x-3 gap-y-1 text-[13px]">
              <dt className="text-muted">Observed value</dt><dd className="font-mono">: {observed}</dd>
              <dt className="text-muted">Baseline</dt><dd className="font-mono">: {baseline != null ? `${fmtNum(baseline, 3)}${r.unit ? ` ${r.unit}` : ""} (median before the incident)` : r.source === "kubernetes" ? "Expected lifecycle event" : "Not recorded for this source"}</dd>
              <dt className="text-muted">Correlation</dt><dd className="font-mono">: {cited ? "Cited by the model" : r.relevance >= 0.6 ? `Strong (relevance ${r.relevance.toFixed(2)})` : `Context (relevance ${r.relevance.toFixed(2)})`}</dd>
              <dt className="text-muted">Source status</dt><dd>: <Status tone={status!.tone}>{status!.word}</Status></dd>
            </dl>
          </div>
        )}
      </div>
    </section>
  );
}

function Meta({ icon: Icon, label, children, right, top }: { icon: ComponentType<{ className?: string }>; label: string; children: React.ReactNode; right?: boolean; top?: boolean }) {
  return (
    <div className={cn("flex gap-3 px-5 py-3.5", right && "border-l border-line", top && "border-t border-line")}>
      <Icon className="mt-0.5 size-[18px] shrink-0 text-accent" />
      <div className="min-w-0"><dt className="text-[12.5px] text-muted">{label}</dt><dd className="mt-0.5 text-[14.5px] font-medium">{children}</dd></div>
    </div>
  );
}

/** How the evidence was gathered, and where it could not be. Closed by default. */
function Provenance({ bundle }: { bundle?: EvidenceBundle }) {
  if (!bundle) return null;
  return (
    <details className="card px-5 py-4 text-[13.5px]">
      <summary className="cursor-pointer font-medium text-accent">How this evidence was gathered{bundle.gaps.length ? `, with ${bundle.gaps.length} ${bundle.gaps.length === 1 ? "gap" : "gaps"}` : ""}</summary>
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
