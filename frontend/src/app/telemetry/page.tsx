"use client";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { Activity, FileText, FlaskConical, GitBranch, Pause, Play } from "lucide-react";
import { LogsView } from "@/components/telemetry/LogsView";
import { MetricsView } from "@/components/telemetry/MetricsView";
import { StateDot, STATE_TONE, pretty, utc } from "@/components/telemetry/shared";
import { TracesView } from "@/components/telemetry/TracesView";
import { Notice, PageHead, Problem, Skeleton } from "@/components/ui/primitives";
import { useAdminExperiments, useExplorerSummary, useTopology } from "@/lib/hooks";
import type { ExplorerSource } from "@/lib/types";
import { ago, cn } from "@/lib/utils";

type Tab = "metrics" | "logs" | "traces";
const RANGES = [{ id: "5m", min: 5 }, { id: "15m", min: 15 }, { id: "30m", min: 30 }, { id: "1h", min: 60 }, { id: "2h", min: 120 }, { id: "6h", min: 360 }];
const TABS: { id: Tab; label: string; tool: string; question: string; icon: typeof Activity; key: "metrics" | "logs" | "traces"; accent: string }[] = [
  { id: "metrics", label: "Metrics", tool: "Prometheus", question: "How is this service performing?", icon: Activity, key: "metrics", accent: "#2dd4bf" },
  { id: "logs", label: "Logs", tool: "Loki", question: "What events and errors did it report?", icon: FileText, key: "logs", accent: "#60a5fa" },
  { id: "traces", label: "Traces", tool: "Jaeger", question: "How did a request travel through the app?", icon: GitBranch, key: "traces", accent: "#a78bfa" },
];

export default function TelemetryPage() {
  const router = useRouter(); const path = usePathname(); const sp = useSearchParams();
  const get = (k: string) => sp.get(k) ?? "";
  const tab = (["metrics", "logs", "traces"].includes(get("tab")) ? get("tab") : "metrics") as Tab;
  const range = RANGES.find((r) => r.id === get("range")) ?? RANGES[1];
  const live = get("live") !== "0";
  const service = get("service");
  const start = get("start") || undefined, end = get("end") || undefined;
  const topo = useTopology();
  const services = (topo.data?.nodes ?? []).map((n) => n.id);
  const effective = service || (tab === "metrics" ? "frontend" : "");

  const set = (next: Record<string, string | null>) => {
    const p = new URLSearchParams(sp.toString());
    Object.entries(next).forEach(([k, v]) => (v ? p.set(k, v) : p.delete(k)));
    router.replace(`${path}${p.size ? `?${p}` : ""}`, { scroll: false });
  };
  /** A link to another tab of this page that carries only what makes sense there; an empty string removes a parameter. */
  const hrefFor = (to: string, extra: Record<string, string> = {}) => {
    const p = new URLSearchParams({ tab: to });
    if (get("range")) p.set("range", get("range"));
    if (!live) p.set("live", "0");
    Object.entries(extra).forEach(([k, v]) => (v ? p.set(k, v) : p.delete(k)));
    return `${path}?${p}`;
  };

  const sum = useExplorerSummary(range.min, live);
  // A re-render once a second keeps "Updated 3s ago" honest without refetching anything.
  const [, tick] = useState(0);
  useEffect(() => { const t = setInterval(() => tick((n) => n + 1), 1000); return () => clearInterval(t); }, []);

  const exps = useAdminExperiments();
  const running = (exps.data?.items ?? []).find((e) => ["injecting", "running", "rolling_back"].includes(e.status));
  const d = sum.data;
  const sources = d ? [d.metrics, d.logs, d.traces] : [];
  const bad = sources.filter((s) => s.state !== "ok");

  return (
    <>
      <PageHead title="Live Telemetry"
        lede="The real measurements, log lines and request traces TRACE collects from the running Online Boutique application. Nothing on this page is sample data: every number comes from a live query to Prometheus, Loki or Jaeger."
        actions={
          <div className="flex flex-wrap items-center gap-2.5">
            <label className="flex items-center gap-2 text-[13px] text-muted">Service
              <select aria-label="Service" className="input h-10 w-auto min-w-[170px]" value={effective} onChange={(e) => set({ service: e.target.value || null })}>
                {tab !== "metrics" && <option value="">All services</option>}
                {services.map((s) => <option key={s} value={s}>{pretty(s)} ({s})</option>)}
              </select></label>
            <label className="flex items-center gap-2 text-[13px] text-muted">Time range
              <select aria-label="Time range" className="input h-10 w-auto" value={start ? "custom" : range.id} onChange={(e) => set({ range: e.target.value === "15m" ? null : e.target.value, start: null, end: null })}>
                {start && <option value="custom">Custom window</option>}
                {RANGES.map((r) => <option key={r.id} value={r.id}>Last {r.id.replace("m", " min").replace("h", " h")}</option>)}</select></label>
            <button type="button" aria-pressed={live} aria-label="Live updates" onClick={() => set({ live: live ? "0" : null })}
              className={cn("btn h-10 gap-2 rounded-xl border px-3.5 text-[13px] font-semibold", live ? "border-ok/40 bg-ok-soft text-ok" : "btn-secondary")}>
              {live ? <><Pause className="size-3.5" />Live</> : <><Play className="size-3.5" />Paused</>}
            </button>
          </div>
        } />

      {start && (
        <div className="mb-4"><Notice tone="accent">Showing a custom window, {utc(start)} to {end ? utc(end) : "now"} UTC, opened from a link.{" "}
          <button className="text-accent underline" onClick={() => set({ start: null, end: null })}>Go back to the last {range.id}</button></Notice></div>
      )}
      {running && (
        <div className="mb-4" data-testid="experiment-banner">
          <Notice tone="warn" icon={FlaskConical}>
            <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <span><b className="text-fg">{running.id}</b> is running: <b className="text-fg">{running.scenario.replace(/_/g, " ")}</b> on <b className="text-fg">{running.target}</b>. Watch how its metrics, logs and traces change.</span>
              <button className="text-accent hover:underline" onClick={() => set({ service: running.target })}>Show {running.target}</button>
              <Link className="text-accent hover:underline" href="/admin">Open the experiment</Link>
            </span>
          </Notice>
        </div>
      )}

      {sum.error ? <Problem title="Could not reach the TRACE backend" error={sum.error} /> : (
        <>
          <div role="tablist" aria-label="Telemetry type" className="grid grid-cols-1 gap-3 md:grid-cols-3">
            {TABS.map((t) => {
              const s: ExplorerSource | undefined = d?.[t.key];
              const on = tab === t.id;
              return (
                <button key={t.id} role="tab" aria-selected={on} id={`tab-${t.id}`} aria-controls="telemetry-panel" onClick={() => set({ tab: t.id === "metrics" ? null : t.id, trace: null })}
                  data-testid={`tab-${t.id}`} data-state={s?.state}
                  className={cn("group relative min-w-0 overflow-hidden rounded-card border p-4 text-left transition-colors", on ? "border-transparent bg-tint shadow-lift" : "border-line bg-surface hover:border-line-strong")}
                  style={on ? { boxShadow: `inset 0 0 0 1.5px ${t.accent}` } : undefined}>
                  <span className="flex items-center justify-between">
                    <span className="flex items-center gap-2.5"><span className="grid size-9 place-items-center rounded-lg" style={{ background: `${t.accent}22`, color: t.accent }}><t.icon className="size-[18px]" /></span>
                      <span><span className="block text-[17px] font-bold leading-tight">{t.label}</span><span className="block text-[12px] text-dim">from {t.tool}</span></span></span>
                    {s ? <span className={cn("inline-flex items-center gap-1.5 text-[12px] font-medium", STATE_TONE[s.state].text)}><StateDot state={s.state} pulse={live} />{STATE_TONE[s.state].word}</span> : <Skeleton className="h-4 w-24" />}
                  </span>
                  <span className="mt-3 block text-[13px] text-muted">{t.question}</span>
                  {s ? (
                    <span className="mt-3 flex flex-wrap items-baseline gap-x-4 gap-y-0.5 text-[12.5px] text-muted">
                      <span><b className="num text-[20px] font-bold text-fg">{s.count == null ? "—" : `${s.count.toLocaleString("en")}${s.count_capped ? "+" : ""}`}</b> {s.count_label}</span>
                      <span><b className="text-fg">{s.services.length}</b> of {d!.services_total} services</span>
                      <span title={s.latest ?? ""}>latest {s.latest ? `${ago(s.latest)}` : "none"}</span>
                    </span>
                  ) : <Skeleton className="mt-3 h-6 w-3/4" />}
                  {s && s.detail && <span className="mt-1.5 block truncate text-[12px] text-dim" title={s.detail}>{s.detail}</span>}
                </button>
              );
            })}
          </div>

          <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-3" aria-label="Telemetry summary" data-testid="summary">
            <Fact label="Services with telemetry" value={d ? `${d.services_with_any} of ${d.services_total}` : null}
              sub={d ? `${d.services_with_all_three} send metrics, logs and traces` : ""} />
            <Fact label="Latest telemetry" value={d?.latest ? `${utc(d.latest)} UTC` : d ? "none" : null} sub={d?.latest ? `${ago(d.latest)} · namespace ${d.namespace}` : ""} />
            <Fact label={`Records in the last ${d?.window_minutes ?? range.min} min`}
              value={d ? `${d.logs.count?.toLocaleString("en") ?? "—"} logs · ${d.traces.count ?? "—"}${d.traces.count_capped ? "+" : ""} traces` : null}
              sub={d ? `${d.metrics.count ?? "—"} metric series · retention: Prometheus 2 h, Loki 6 h, Jaeger newest 2000 traces` : ""} />
          </div>
          {bad.length > 0 && (
            <div className="mt-3" data-testid="source-warning">
              <Notice tone="warn">{bad.map((s) => <div key={s.source}><b className="text-fg">{s.tool} ({s.label.toLowerCase()}):</b> {s.detail}</div>)}</Notice>
            </div>
          )}
          {d && d.traced_unexpectedly_missing.length > 0 && (
            <div className="mt-3"><Notice tone="warn">These services are expected to send traces but none arrived in this window: {d.traced_unexpectedly_missing.join(", ")}.</Notice></div>
          )}
          {d && <p className="mt-3 text-[12.5px] text-dim">
            Only {d.coverage.filter((c) => c.traces_expected).length} of {d.services_total} services are instrumented for tracing. The other {d.coverage.filter((c) => !c.traces_expected).length} ({d.coverage.filter((c) => !c.traces_expected).map((c) => c.service).join(", ")}) have no tracing code in Online Boutique v0.10.7, so they have metrics and logs but no traces. Data as of {utc(d.as_of)} UTC.
          </p>}

          <div id="telemetry-panel" role="tabpanel" aria-labelledby={`tab-${tab}`} className="mt-6">
            {tab === "metrics" && <MetricsView service={effective} minutes={range.min} live={live} metric={get("metric") || "latency_p95"} onMetric={(m) => set({ metric: m })}
              onService={(s) => set({ service: s })} services={services} />}
            {tab === "logs" && <LogsView service={service} level={get("level")} q={get("q")} minutes={range.min} start={start} end={end} live={live} onChange={set} hrefFor={hrefFor} />}
            {tab === "traces" && <TracesView service={service} status={get("status")} minMs={get("minms")} health={get("health") === "1"} minutes={range.min} start={start} end={end} trace={get("trace")}
              live={live} coverage={d?.coverage ?? []} onChange={set} hrefFor={hrefFor} />}
          </div>

          <p className="mt-8 text-[12.5px] text-dim">
            Try it: generate some customer activity in the storefront, watch the numbers move here, then{" "}
            <Link href="/admin" className="text-accent hover:underline">inject a controlled fault</Link> and see the metrics, logs and traces change. TRACE reads these same three signals to detect and investigate incidents.
          </p>
        </>
      )}
    </>
  );
}

function Fact({ label, value, sub }: { label: string; value: string | null; sub: string }) {
  return (
    <div className="min-w-0 rounded-card border border-line bg-surface px-4 py-3">
      <div className="text-[12px] text-dim">{label}</div>
      {value == null ? <Skeleton className="mt-1 h-6 w-32" /> : <div className="num text-[18px] font-bold leading-tight">{value}</div>}
      <div className="mt-0.5 truncate text-[12px] text-muted" title={sub}>{sub}</div>
    </div>
  );
}
