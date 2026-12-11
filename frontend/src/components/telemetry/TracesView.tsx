"use client";
import Link from "next/link";
import { useState } from "react";
import { ArrowRight, X } from "lucide-react";
import { Empty, Notice, Problem, Skeleton } from "@/components/ui/primitives";
import { useExplorerTrace, useExplorerTraces } from "@/lib/hooks";
import type { ExplorerCoverage, TraceDetail, TraceSpan, TraceSummary } from "@/lib/types";
import { cn } from "@/lib/utils";
import { CopyButton, Explainer, QueryDetails, fmtUs, pretty, serviceColor, utc } from "./shared";

const MIN_MS = [{ id: "", label: "Any duration" }, { id: "10", label: "≥ 10 ms" }, { id: "50", label: "≥ 50 ms" }, { id: "100", label: "≥ 100 ms" }, { id: "500", label: "≥ 500 ms" }];

export function TracesView({ service, status, minMs, health, minutes, start, end, trace, live, coverage, onChange, hrefFor }: {
  service: string; status: string; minMs: string; health: boolean; minutes: number; start?: string; end?: string; trace: string; live: boolean; coverage: ExplorerCoverage[];
  onChange: (next: Record<string, string | null>) => void; hrefFor: (tab: string, extra?: Record<string, string>) => string;
}) {
  const params: Record<string, string> = { minutes: String(minutes), limit: "40" };
  if (service) params.service = service;
  if (status) params.status = status;
  if (minMs) params.min_ms = minMs;
  if (start) { params.start = start; if (end) params.end = end; }
  const list = useExplorerTraces(params, live);
  const d = list.data;
  const cov = coverage.find((c) => c.service === service);
  // Kubernetes probes the services constantly; those traces are real but are not customer requests, so they are hidden by default
  // and the page always says how many it hid.
  const isProbe = (t: TraceSummary) => /health/i.test(t.root?.operation ?? "");
  const shownTraces = (d?.traces ?? []).filter((t) => health || !isProbe(t));
  const hidden = (d?.traces.length ?? 0) - shownTraces.length;
  const maxUs = Math.max(1, ...shownTraces.map((t) => t.duration_us));

  return (
    <div className="space-y-5">
      <Explainer question="How did a request travel through the application?">
        A trace follows one customer request from the moment it reaches the storefront until the last service answers. Each step is a &quot;span&quot;: which service did the work, and for how long.
        TRACE shows only the parent-child links Jaeger actually recorded. Where a service does not pass the request context along, its spans appear as separate roots and are labelled that way.
      </Explainer>

      <section className="card flex flex-wrap items-center gap-3 p-4" aria-label="Trace filters">
        <div role="radiogroup" aria-label="Trace status" className="inline-flex rounded-xl border border-line p-0.5">
          {[{ id: "", label: "All" }, { id: "ok", label: "OK" }, { id: "error", label: "Errors" }].map((o) => (
            <button key={o.id} role="radio" aria-checked={status === o.id} onClick={() => onChange({ status: o.id || null })}
              className={cn("h-8 rounded-[9px] px-3.5 text-[13px] font-semibold", status === o.id ? "bg-accent text-[#0b1a33]" : "text-muted hover:text-fg")}>{o.label}</button>
          ))}
        </div>
        <label className="flex items-center gap-2 text-[13px] text-muted">Duration
          <select aria-label="Minimum duration" className="input h-9 w-auto" value={minMs} onChange={(e) => onChange({ minms: e.target.value || null })}>{MIN_MS.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}</select>
        </label>
        <label className="flex items-center gap-2 text-[13px] text-muted"><input type="checkbox" className="size-4 accent-[#a8c7fa]" checked={!health} onChange={(e) => onChange({ health: e.target.checked ? null : "1" })} />Hide health-check traces{hidden > 0 && <span className="num text-dim">({hidden} hidden)</span>}</label>
        <span className="ml-auto text-[12.5px] text-dim">
          {d ? `${shownTraces.length} shown · ${d.searched}${d.capped ? "+" : ""} found by Jaeger for ${d.service} · ${utc(d.start)}–${utc(d.end)} UTC` : "Loading…"}
        </span>
      </section>
      {d?.note && <Notice tone="accent">{d.note}</Notice>}
      {d?.clamped && <Notice tone="warn">Jaeger keeps {d.retention}. The window was shortened to what can exist.</Notice>}
      {d?.capped && <Notice tone="warn">Jaeger returned its maximum of {d.limit} traces for this query, so there may be more. Narrow the time range or add a duration filter.</Notice>}

      <div className={cn("grid grid-cols-1 items-start gap-4", trace && "xl:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]")}>
        <section className={cn("card overflow-hidden transition-opacity", list.isPlaceholderData && "opacity-60")} aria-label="Traces" aria-busy={list.isPlaceholderData}>
          {list.error ? <div className="p-5"><Problem title="Could not load traces" error={list.error} /></div>
            : !d ? <div className="space-y-2 p-5">{Array.from({ length: 6 }).map((_, i) => <Skeleton key={i} className="h-10" />)}</div>
            : d.state === "error" ? <div className="p-5"><Problem title="Jaeger did not answer">{d.detail}</Problem></div>
            : d.state === "ok" && shownTraces.length === 0 ? <div className="px-5"><Empty title="Only health-check traces in this window">{hidden} Kubernetes health probes were found and hidden. Untick &quot;Hide health-check traces&quot; to see them, or generate some storefront activity.</Empty></div>
            : d.state === "empty" ? (
              <div className="px-5"><Empty title="No traces found">
                {cov && !cov.traces_expected ? `${service} does not emit traces: ${cov.traces_note}. That is a known gap, not an outage.` : d.detail}
              </Empty></div>
            ) : (
              <ul className="divide-y divide-line" data-testid="trace-list">
                {shownTraces.map((t) => <TraceRow key={t.trace_id} t={t} maxUs={maxUs} selected={trace === t.trace_id} onOpen={() => onChange({ trace: trace === t.trace_id ? null : t.trace_id })} />)}
              </ul>
            )}
          {d && <div className="border-t border-line px-5 py-3"><QueryDetails title="Show the Jaeger query" language="Jaeger HTTP API" query={d.query} /></div>}
        </section>
        {trace && <TraceDetailCard id={trace} onClose={() => onChange({ trace: null })} hrefFor={hrefFor} />}
      </div>
    </div>
  );
}

function TraceRow({ t, maxUs, selected, onOpen }: { t: TraceSummary; maxUs: number; selected: boolean; onOpen: () => void }) {
  return (
    <li data-testid="trace-row" data-status={t.status}>
      <button onClick={onOpen} aria-pressed={selected} className={cn("grid w-full grid-cols-[1fr_auto] gap-x-3 gap-y-1.5 px-5 py-3 text-left hover:bg-hover", selected && "bg-tint")}>
        <span className="min-w-0">
          <span className="flex items-center gap-2 text-[13.5px] font-medium">
            <span className="size-2.5 shrink-0 rounded-full" style={{ background: serviceColor(t.root?.service ?? "") }} />
            <span className="truncate">{t.root ? `${t.root.service} · ${t.root.operation}` : "unknown root"}</span>
          </span>
          <span className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[12px] text-muted">
            <time dateTime={t.start ?? undefined}>{utc(t.start, true)} UTC</time><span className="id text-dim">{t.trace_id.slice(0, 12)}</span>
            <span>{t.span_count} {t.span_count === 1 ? "span" : "spans"}</span>
            {t.root_count > 1 && <span className="text-warn" title="Spans with no recorded parent">{t.root_count} roots</span>}
          </span>
          <span className="mt-1.5 flex flex-wrap gap-1">{t.services.map((s) => <span key={s} className="inline-flex items-center gap-1 rounded-full bg-tint px-2 py-0.5 text-[11px] text-muted"><span className="size-1.5 rounded-full" style={{ background: serviceColor(s) }} />{s}</span>)}</span>
        </span>
        <span className="flex flex-col items-end gap-1.5">
          <span className="num text-[13px] font-semibold">{fmtUs(t.duration_us)}</span>
          <span className={cn("rounded px-1.5 text-[10.5px] font-bold tracking-wide", t.status === "error" ? "bg-crit-soft text-crit" : "bg-ok-soft text-ok")}>{t.status === "error" ? `ERROR ×${t.error_count}` : "OK"}</span>
          <span className="h-1.5 w-24 overflow-hidden rounded-full bg-tint"><span className="block h-full rounded-full" style={{ width: `${Math.max(2, (t.duration_us / maxUs) * 100)}%`, background: t.status === "error" ? "#f87171" : "#60a5fa" }} /></span>
        </span>
      </button>
    </li>
  );
}

function TraceDetailCard({ id, onClose, hrefFor }: { id: string; onClose: () => void; hrefFor: (tab: string, extra?: Record<string, string>) => string }) {
  const q = useExplorerTrace(id);
  const [raw, setRaw] = useState(false);
  return (
    <section className="card overflow-hidden xl:sticky xl:top-4" aria-label="Trace detail" data-testid="trace-detail">
      <header className="flex items-start justify-between gap-3 border-b border-line px-5 py-3.5">
        <div className="min-w-0">
          <div className="t-kicker text-accent">Trace</div>
          <div className="flex items-center gap-1"><span className="id truncate text-[13px]">{id}</span><CopyButton text={id} label="trace ID" /></div>
        </div>
        <button onClick={onClose} aria-label="Close trace" className="rounded-md p-1.5 text-dim hover:bg-hover hover:text-fg"><X className="size-4" /></button>
      </header>
      {q.isLoading ? <div className="space-y-2 p-5"><Skeleton className="h-8" /><Skeleton className="h-48" /></div>
        : q.error ? <div className="p-5"><Problem title="Could not open this trace" error={q.error}>
            <p className="mt-1 text-muted">Jaeger keeps only recent traces in memory; this one may have been dropped.</p></Problem></div>
        : q.data && <TraceBody t={q.data} raw={raw} onRaw={() => setRaw(!raw)} hrefFor={hrefFor} />}
    </section>
  );
}

function TraceBody({ t, raw, onRaw, hrefFor }: { t: TraceDetail; raw: boolean; onRaw: () => void; hrefFor: (tab: string, extra?: Record<string, string>) => string }) {
  const [sel, setSel] = useState<string | null>(null);
  const total = Math.max(1, t.duration_us);
  const startMs = t.start_us / 1000;
  const linked = new Set(t.edges.flatMap((e) => [e.from, e.to]));
  const unlinked = t.services.filter((s) => !linked.has(s) && s !== t.root?.service);
  const spanOf = t.spans.find((s) => s.span_id === sel) ?? null;
  const ticks = [0, 0.25, 0.5, 0.75, 1];
  return (
    <div>
      <div className="grid grid-cols-2 gap-px border-b border-line bg-line text-[12.5px] sm:grid-cols-4">
        {[["Root", t.root ? `${t.root.service}` : "—"], ["Duration", fmtUs(t.duration_us)], ["Spans", String(t.span_count)], ["Status", t.status === "error" ? `Error (${t.error_count})` : "OK"]].map(([k, v]) => (
          <div key={k} className="bg-surface px-4 py-2.5"><div className="text-dim">{k}</div><div className={cn("num truncate text-[14px] font-semibold", k === "Status" && (t.status === "error" ? "text-crit" : "text-ok"))}>{v}</div></div>
        ))}
      </div>

      <div className="border-b border-line px-5 py-4">
        <h3 className="mb-2 text-[13px] font-semibold">Request journey <span className="font-normal text-dim">· only calls recorded as parent → child</span></h3>
        {t.edges.length === 0 ? <p className="text-[13px] text-muted">No call between two different services is recorded in this trace.</p> : (
          <ul className="flex flex-wrap gap-x-4 gap-y-2" data-testid="journey">
            {t.edges.map((e) => (
              <li key={`${e.from}>${e.to}`} className="inline-flex items-center gap-2 rounded-xl border border-line px-2 py-1 text-[13px]">
                <ServiceChip s={e.from} /><ArrowRight className="size-4 text-dim" aria-label="calls" /><ServiceChip s={e.to} />{e.calls > 1 && <span className="num text-[12px] text-dim">×{e.calls}</span>}
              </li>
            ))}
          </ul>
        )}
        {(unlinked.length > 0 || t.root_count > 1) && (
          <p className="mt-2.5 text-[12.5px] text-warn" data-testid="detached-note">
            {t.root_count > 1 ? `${t.root_count} spans have no recorded parent (shown at the top level of the waterfall). ` : ""}
            {unlinked.length > 0 ? `${unlinked.join(", ")} took part in this trace but ${unlinked.length === 1 ? "has" : "have"} no recorded link to the caller: that service does not pass the request context along, so TRACE does not draw one.` : ""}
          </p>
        )}
      </div>

      <div className="px-5 py-4">
        <div className="mb-2 flex items-center justify-between"><h3 className="text-[13px] font-semibold">Waterfall</h3>
          <button onClick={onRaw} aria-pressed={raw} className="text-[12.5px] text-accent hover:underline">{raw ? "Hide" : "Show"} raw spans</button></div>
        {raw ? <pre className="id max-h-96 overflow-auto rounded-lg bg-tint p-3 text-[11.5px]">{JSON.stringify(t, null, 2)}</pre> : (
          <div role="group" aria-label="Spans" className="text-[12.5px]">
            <div className="grid grid-cols-[minmax(150px,38%)_1fr] gap-3 pb-1 text-[11px] text-dim">
              <div>Service · operation</div>
              <div className="relative h-4">{ticks.map((p) => <span key={p} className={cn("num absolute whitespace-nowrap", p === 0 ? "" : p === 1 ? "-translate-x-full" : "-translate-x-1/2")} style={{ left: `${p * 100}%` }}>{fmtUs(total * p)}</span>)}</div>
            </div>
            <div className="max-h-[480px] overflow-y-auto" data-testid="waterfall">
              {t.spans.slice(0, 400).map((s) => <SpanRow key={s.span_id} s={s} total={total} multi={t.root_count > 1} active={sel === s.span_id} onSel={() => setSel(sel === s.span_id ? null : s.span_id)} />)}
            </div>
            {t.spans.length > 400 && <p className="mt-2 text-[12px] text-dim">Showing the first 400 of {t.spans.length} spans.</p>}
          </div>
        )}
      </div>

      {spanOf && !raw && (
        <div className="border-t border-line px-5 py-4" data-testid="span-detail">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-[13.5px] font-semibold"><span style={{ color: serviceColor(spanOf.service) }}>{spanOf.service}</span> · {spanOf.operation}</h3>
            <span className="num text-[12.5px] text-muted">starts +{fmtUs(spanOf.offset_us)} · lasts {fmtUs(spanOf.duration_us)}</span>
          </div>
          {spanOf.error && <p className="mt-1.5 text-[13px] text-crit">Error: {spanOf.error_reason}</p>}
          {spanOf.missing_parent && <p className="mt-1.5 text-[13px] text-warn">Its parent span is not in this trace (it may have been dropped), so it is shown unattached.</p>}
          {!spanOf.parent_id && !spanOf.missing_parent && <p className="mt-1.5 text-[13px] text-warn">No parent span is recorded for this span.</p>}
          <dl className="mt-2.5 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5 rounded-lg bg-tint p-3 text-[12px]">
            <dt className="text-dim">span id</dt><dd className="id">{spanOf.span_id}</dd>
            <dt className="text-dim">parent</dt><dd className="id">{spanOf.parent_id ?? "none recorded"}</dd>
            {Object.entries(spanOf.tags).map(([k, v]) => <div key={k} className="contents"><dt className="text-dim">{k}</dt><dd className="id break-all">{String(v)}</dd></div>)}
          </dl>
          <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-[13px]">
            <Link className="text-accent hover:underline" href={hrefFor("logs", { service: spanOf.service, start: new Date(startMs + spanOf.offset_us / 1000 - 5000).toISOString(), end: new Date(startMs + (spanOf.offset_us + spanOf.duration_us) / 1000 + 5000).toISOString(), trace: "" })}>Logs from {spanOf.service} at this moment</Link>
            <Link className="text-accent hover:underline" href={hrefFor("metrics", { service: spanOf.service, trace: "" })}>Metrics for {spanOf.service}</Link>
          </div>
        </div>
      )}
    </div>
  );
}

function ServiceChip({ s }: { s: string }) {
  return <span className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-tint px-2.5 py-1 font-medium"><span className="size-2 rounded-full" style={{ background: serviceColor(s) }} />{pretty(s)}</span>;
}

function SpanRow({ s, total, multi, active, onSel }: { s: TraceSpan; total: number; multi: boolean; active: boolean; onSel: () => void }) {
  const left = (s.offset_us / total) * 100;
  const width = Math.max(0.4, (s.duration_us / total) * 100);
  const color = s.error ? "#f87171" : serviceColor(s.service);
  return (
    <button onClick={onSel} aria-expanded={active} data-testid="span-row" data-error={s.error} title={`${s.service} · ${s.operation} · ${fmtUs(s.duration_us)}`}
      className={cn("grid w-full grid-cols-[minmax(150px,38%)_1fr] items-center gap-3 rounded px-1 py-[3px] text-left hover:bg-hover", active && "bg-tint")}>
      <span className="flex min-w-0 items-center gap-1.5" style={{ paddingLeft: Math.min(s.depth, 10) * 12 }}>
        {s.depth > 0 && <span className="text-dim" aria-hidden>└</span>}
        <span className="size-2 shrink-0 rounded-full" style={{ background: serviceColor(s.service) }} />
        <span className="truncate"><span className="font-medium">{s.service}</span> <span className="text-muted">{s.operation}</span></span>
        {(s.missing_parent || (multi && !s.parent_id)) && <span className="shrink-0 rounded bg-warn-soft px-1 text-[10px] font-semibold text-warn" title={s.missing_parent ? "Parent span missing from the trace" : "No parent span recorded"}>{s.missing_parent ? "orphan" : "no parent"}</span>}
        {s.error && <span className="shrink-0 rounded bg-crit-soft px-1 text-[10px] font-semibold text-crit">ERR</span>}
      </span>
      <span className="relative h-4 rounded bg-tint/60">
        <span className="absolute top-0.5 h-3 rounded-sm" style={{ left: `${Math.min(left, 99.6)}%`, width: `${Math.min(width, 100 - Math.min(left, 99.6))}%`, background: color, opacity: s.kind === "client" ? 0.55 : 1 }} />
        <span className="num absolute top-0 text-[10.5px] text-fg/80" style={{ left: `${Math.min(left + width + 0.8, 88)}%` }}>{fmtUs(s.duration_us)}</span>
      </span>
    </button>
  );
}
