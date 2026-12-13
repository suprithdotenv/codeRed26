"use client";
import Link from "next/link";
import { useDeferredValue, useState } from "react";
import { Bar, BarChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { ChevronRight, Search } from "lucide-react";
import { Empty, Notice, Problem, Skeleton } from "@/components/ui/primitives";
import { useExplorerLogs } from "@/lib/hooks";
import type { LogRecord } from "@/lib/types";
import { cn } from "@/lib/utils";
import { CopyButton, Explainer, QueryDetails, pretty, serviceColor, ist } from "./shared";

export const LEVEL_STYLE: Record<string, { label: string; badge: string; bar: string }> = {
  error: { label: "ERROR", badge: "bg-crit-soft text-crit", bar: "#f87171" },
  warn: { label: "WARN", badge: "bg-warn-soft text-warn", bar: "#f59e0b" },
  info: { label: "INFO", badge: "bg-evid-soft text-evid", bar: "#60a5fa" },
  debug: { label: "DEBUG", badge: "bg-tint text-muted", bar: "#9aa0a6" },
  unknown: { label: "NO LEVEL", badge: "bg-transparent text-dim ring-1 ring-inset ring-line-strong", bar: "#4b4f55" },
};
const ORDER = ["error", "warn", "info", "debug", "unknown"] as const;

export function LogsView({ service, level, q, minutes, start, end, live, onChange, hrefFor }: {
  service: string; level: string; q: string; minutes: number; start?: string; end?: string; live: boolean;
  onChange: (next: Record<string, string | null>) => void; hrefFor: (tab: string, extra?: Record<string, string>) => string;
}) {
  const [text, setText] = useState(q);
  const deferred = useDeferredValue(text.trim());
  const params: Record<string, string> = { minutes: String(minutes), limit: "200" };
  if (service) params.service = service;
  if (level) params.level = level;
  if (deferred) params.q = deferred;
  if (start) { params.start = start; if (end) params.end = end; }
  const logs = useExplorerLogs(params, live);
  const d = logs.data;
  const [open, setOpen] = useState<string | null>(null);
  const lv = d?.stats.levels ?? {};
  const histo = (d?.stats.histogram ?? []).map((h) => ({ ...h, label: ist(h.t).slice(0, 5) }));

  return (
    <div className="space-y-5">
      <Explainer question="What events and errors did this service report?">
        Logs are the text lines each program writes as it runs: &quot;payment went through&quot;, &quot;request error&quot;. Loki stores every line with labels telling you which service, pod and namespace wrote it.
        Severity is whatever the line itself declares; a line that declares none is shown as &quot;no level&quot; and is never guessed.
      </Explainer>

      <section className="card p-5" aria-label="Log filters">
        <div className="flex flex-wrap items-center gap-3">
          <div className="relative min-w-[240px] flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-dim" />
            <input aria-label="Search log messages" className="input h-10 pl-9" placeholder="Search log messages, for example PlaceOrder or error…" value={text}
              onChange={(e) => { setText(e.target.value); onChange({ q: e.target.value.trim() || null }); }} maxLength={100} />
          </div>
          <div role="radiogroup" aria-label="Severity" className="flex flex-wrap gap-1.5">
            <LevelChip id="" label="All" n={d?.stats.total ?? null} active={level === ""} onClick={() => onChange({ level: null })} />
            {ORDER.map((l) => <LevelChip key={l} id={l} label={LEVEL_STYLE[l].label} n={d ? (lv[l] ?? 0) : null} active={level === l} color={LEVEL_STYLE[l].bar} onClick={() => onChange({ level: l })} />)}
          </div>
        </div>
        {d && Object.keys(d.stats.services).length > 0 && (
          <div className="mt-3 flex flex-wrap items-center gap-1.5 text-[12.5px]" aria-label="Log volume by service">
            <span className="text-dim">Busiest services:</span>
            {Object.entries(d.stats.services).sort((a, b) => b[1] - a[1]).map(([s, n]) => (
              <button key={s} onClick={() => onChange({ service: service === s ? null : s })} aria-pressed={service === s}
                className={cn("inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 hover:border-line-strong", service === s ? "border-accent text-fg" : "border-line text-muted")}>
                <span className="size-2 rounded-full" style={{ background: serviceColor(s) }} />{s}<span className="num text-dim">{n.toLocaleString("en")}</span></button>
            ))}
          </div>
        )}
      </section>

      {d?.clamped && <Notice tone="warn">Loki keeps {d.retention}, so the window was shortened to what exists.</Notice>}
      {d && d.stats.histogram.length > 0 && (
        <section className="card p-5" aria-label="Log volume over time">
          <div className="mb-1 flex items-baseline justify-between"><h2 className="text-[15px] font-semibold">Log volume by severity</h2><span className="text-[12px] text-dim">lines per {d.stats.step_s}s · whole window, not only the lines listed below</span></div>
          <div className="h-32" role="img" aria-label="Stacked bars of log lines over time, coloured by severity">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={histo} margin={{ top: 4, right: 4, bottom: 0, left: 0 }} barCategoryGap={1}>
                <XAxis dataKey="label" tickLine={false} axisLine={false} minTickGap={40} tick={{ fill: "#8b9097", fontSize: 10.5 }} />
                <YAxis tickLine={false} axisLine={false} width={44} tick={{ fill: "#8b9097", fontSize: 10.5 }} />
                <Tooltip cursor={{ fill: "#ffffff10" }} contentStyle={{ background: "#1e1f20", border: "1px solid #3a3c40", borderRadius: 8, fontSize: 12.5, color: "#e8eaed" }} labelFormatter={(l) => `${l} IST`} />
                {[...ORDER].reverse().map((l) => <Bar key={l} dataKey={l} stackId="a" fill={LEVEL_STYLE[l].bar} name={LEVEL_STYLE[l].label.toLowerCase()} isAnimationActive={false} />)}
              </BarChart>
            </ResponsiveContainer>
          </div>
        </section>
      )}

      <section className={cn("card overflow-hidden transition-opacity", logs.isPlaceholderData && "opacity-60")} aria-label="Log records" aria-busy={logs.isPlaceholderData}>
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-5 py-3">
          <h2 className="text-[15px] font-semibold">Log records</h2>
          <span className="text-[12.5px] text-muted" data-testid="log-count">
            {d ? `${d.records.length} shown${d.stats.total != null ? ` of ${d.stats.total.toLocaleString("en")} in the window` : ""} · newest first · ${ist(d.start)}–${ist(d.end)} IST` : "Loading…"}
          </span>
        </div>
        {logs.error ? <div className="p-5"><Problem title="Could not load logs" error={logs.error} /></div>
          : !d ? <div className="space-y-2 p-5">{Array.from({ length: 6 }).map((_, i) => <Skeleton key={i} className="h-8" />)}</div>
          : d.state === "error" ? <div className="p-5"><Problem title="Loki did not answer">{d.detail}</Problem></div>
          : d.state === "empty" ? <div className="px-5"><Empty title="No log lines match">{d.detail} Try a longer time range, clear the search, or choose &quot;All&quot; severities.</Empty></div>
          : (
            <ul className="divide-y divide-line" data-testid="log-list">
              {d.records.map((r) => <LogRow key={r.id} r={r} open={open === r.id} onToggle={() => setOpen(open === r.id ? null : r.id)} hrefFor={hrefFor} />)}
            </ul>
          )}
        {d?.capped && <div className="border-t border-line px-5 py-2.5 text-[12.5px] text-muted">Showing the newest {d.limit} lines. Narrow the filters or the time range to see others.</div>}
        {d && <div className="border-t border-line px-5 py-3"><QueryDetails language="LogQL" query={d.query}><p className="mt-2 text-[12px] text-dim">{d.level_note}</p></QueryDetails></div>}
      </section>
    </div>
  );
}

function LevelChip({ id, label, n, active, onClick, color }: { id: string; label: string; n: number | null; active: boolean; onClick: () => void; color?: string }) {
  return (
    <button role="radio" aria-checked={active} data-level={id || "all"} onClick={onClick}
      className={cn("inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-[12.5px] font-semibold transition-colors", active ? "border-transparent bg-accent text-[#0b1a33]" : "border-line text-muted hover:border-line-strong hover:text-fg")}>
      {color && <span className="size-2 rounded-full" style={{ background: color }} />}{label}
      <span className={cn("num text-[12px] font-medium", active ? "text-[#0b1a33]/70" : "text-dim")}>{n == null ? "…" : n.toLocaleString("en")}</span>
    </button>
  );
}

function LogRow({ r, open, onToggle, hrefFor }: { r: LogRecord; open: boolean; onToggle: () => void; hrefFor: (tab: string, extra?: Record<string, string>) => string }) {
  const st = LEVEL_STYLE[r.level ?? "unknown"];
  const around = (ms: number) => new Date(new Date(r.ts).getTime() + ms).toISOString();
  return (
    <li data-testid="log-row" data-level={r.level ?? "unknown"} className={cn(open && "bg-tint/60")}>
      <button onClick={onToggle} aria-expanded={open} className="grid w-full grid-cols-[auto_auto_minmax(0,1fr)] items-start gap-x-3 gap-y-1 px-5 py-2 text-left hover:bg-hover sm:grid-cols-[96px_74px_150px_minmax(0,1fr)_auto]">
        <time dateTime={r.ts} className="id pt-0.5 text-[12px] text-muted" title={r.ts}>{ist(r.ts, true)}</time>
        <span className={cn("mt-0.5 inline-flex h-5 items-center justify-center rounded px-1.5 text-[10.5px] font-bold tracking-wide", st.badge)} data-testid="level-badge">{st.label}</span>
        <span className="hidden items-center gap-1.5 pt-0.5 text-[12.5px] sm:flex"><span className="size-2 shrink-0 rounded-full" style={{ background: serviceColor(r.service ?? "") }} /><span className="truncate">{r.service ?? "unknown"}</span></span>
        <span className="col-span-3 min-w-0 break-words text-[13px] leading-snug sm:col-span-1">{r.message.length > 260 && !open ? `${r.message.slice(0, 260)}…` : r.message}</span>
        <ChevronRight className={cn("hidden size-4 text-dim transition-transform sm:block", open && "rotate-90")} />
      </button>
      {open && (
        <div className="grid gap-4 px-5 pb-4 pt-1 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]" data-testid="log-detail">
          <div>
            <h3 className="mb-1.5 text-[12px] font-semibold uppercase tracking-wide text-dim">Labels (from Loki)</h3>
            <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5 rounded-lg bg-tint p-3 text-[12.5px]">
              <dt className="text-dim">level</dt><dd className="id">{r.level_raw ?? "—"}{r.level == null && <span className="ml-1.5 text-dim">(the line declares no level)</span>}</dd>
              {Object.entries(r.labels).filter(([k]) => k !== "detected_level").sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => <div key={k} className="contents"><dt className="text-dim">{k}</dt><dd className="id break-all">{v}</dd></div>)}
            </dl>
          </div>
          <div>
            <div className="mb-1.5 flex items-center justify-between"><h3 className="text-[12px] font-semibold uppercase tracking-wide text-dim">Original line</h3><CopyButton text={r.raw} label="log line" /></div>
            <pre className="id max-h-52 overflow-auto whitespace-pre-wrap break-all rounded-lg bg-tint p-3 text-[12px] leading-relaxed">{r.raw}</pre>
            <div className="mt-2.5 flex flex-wrap gap-x-4 gap-y-1 text-[13px]">
              {r.service && r.service !== "k8s-events" && <>
                <Link className="text-accent hover:underline" href={hrefFor("traces", { service: r.service, start: around(-60_000), end: around(60_000), minutes: "" })}>Traces from {r.service} around this time</Link>
                <Link className="text-accent hover:underline" href={hrefFor("metrics", { service: r.service })}>Metrics for {r.service}</Link>
              </>}
            </div>
            <p className="mt-1 text-[12px] text-dim">{pretty(r.service)} · pod {r.pod} · {ist(r.ts, true)} IST</p>
          </div>
        </div>
      )}
    </li>
  );
}
