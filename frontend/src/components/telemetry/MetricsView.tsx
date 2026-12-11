"use client";
import { Area, AreaChart, CartesianGrid, ReferenceArea, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { FlaskConical } from "lucide-react";
import { Empty, Notice, Problem, Skeleton } from "@/components/ui/primitives";
import { useExplorerCompare, useExplorerMetrics, useAdminExperiments } from "@/lib/hooks";
import type { Experiment, MetricPanel } from "@/lib/types";
import { ago, cn } from "@/lib/utils";
import { Explainer, QueryDetails, pretty, serviceColor, utc } from "./shared";

const AXIS = "#8b9097", GRID = "#2c2e32";
const COLOR: Record<string, string> = { request_rate: "#2dd4bf", error_rate: "#f87171", latency_p50: "#60a5fa", latency_p95: "#a78bfa", cpu: "#f59e0b", memory: "#f472b6", restarts: "#fb923c", replicas_available: "#4ade80", replicas_unavailable: "#f87171" };
const COMPARE: { id: string; label: string }[] = [
  { id: "request_rate", label: "Request rate" }, { id: "error_rate", label: "Error rate" }, { id: "latency_p50", label: "Latency p50" }, { id: "latency_p95", label: "Latency p95" },
  { id: "cpu", label: "CPU" }, { id: "memory", label: "Memory" }, { id: "restarts", label: "Restarts" }, { id: "replicas_available", label: "Replicas up" }, { id: "replicas_unavailable", label: "Replicas down" },
];

export const fmtVal = (v: number | null) => (v == null ? "—" : Math.abs(v) >= 1000 ? v.toLocaleString("en", { maximumFractionDigits: 0 }) : Math.abs(v) >= 100 ? v.toFixed(0) : Math.abs(v) >= 10 ? v.toFixed(1) : v.toFixed(2));

export function MetricsView({ service, minutes, live, metric, onMetric, onService, services }: {
  service: string; minutes: number; live: boolean; metric: string; onMetric: (m: string) => void; onService: (s: string) => void; services: string[];
}) {
  const panels = useExplorerMetrics(service, minutes, live);
  const exps = useAdminExperiments();
  const mine = (exps.data?.items ?? []).filter((e) => e.target === service);
  return (
    <div className="space-y-5">
      <Explainer question="How is this service performing?">
        Metrics are numbers sampled over time: how many requests arrive, how many fail, how long they take, and how much CPU and memory the service uses. Prometheus collects them
        from OpenTelemetry span metrics, the kubelet (cAdvisor) and Kubernetes itself (kube-state-metrics). Each chart below is one live query; open &quot;Show the query&quot; to see it.
      </Explainer>

      <section aria-label={`Metrics for ${service}`}>
        <div className="mb-3 flex flex-wrap items-end justify-between gap-2">
          <div>
            <h2 className="text-[17px] font-semibold">{pretty(service)} <span className="id ml-1 text-[13px] font-normal text-dim">{service}</span></h2>
            <p className="text-[13px] text-muted">
              {panels.data ? `Last ${panels.data.window_minutes} min, one sample every ${panels.data.step_s}s, up to ${utc(panels.data.end)} UTC` : "Loading real samples…"}
            </p>
          </div>
          {mine.some((e) => e.status === "running" || e.status === "injecting") && (
            <span className="inline-flex items-center gap-1.5 rounded-full bg-warn-soft px-3 py-1 text-[12.5px] font-medium text-warn"><FlaskConical className="size-3.5" />A fault experiment is running on this service</span>
          )}
        </div>
        {panels.data?.clamped && <div className="mb-3"><Notice tone="warn">Prometheus keeps {panels.data.retention}, so the window was shortened to {panels.data.window_minutes} minutes.</Notice></div>}
        {panels.error ? <Problem title="Could not load metrics" error={panels.error} /> : !panels.data ? (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">{Array.from({ length: 9 }).map((_, i) => <Skeleton key={i} className="h-56 rounded-card" />)}</div>
        ) : (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3" data-testid="metric-panels">
            {panels.data.panels.map((p) => <PanelCard key={p.id} p={p} start={panels.data!.start} end={panels.data!.end} service={service} experiments={mine} />)}
          </div>
        )}
        <p className="mt-3 text-[12.5px] text-dim">Other services: {services.filter((s) => s !== service).map((s) => <button key={s} onClick={() => onService(s)} className="mr-2.5 hover:text-fg hover:underline">{s}</button>)}</p>
      </section>

      <section aria-label="Service comparison" className="card p-5">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 className="text-[17px] font-semibold">Compare services</h2>
            <p className="mt-0.5 text-[13.5px] text-muted">The current value of one metric for all 12 services. Click a row to open that service&apos;s charts.</p>
          </div>
          <div role="radiogroup" aria-label="Metric to compare" className="flex flex-wrap gap-1.5">
            {COMPARE.map((c) => (
              <button key={c.id} role="radio" aria-checked={metric === c.id} onClick={() => onMetric(c.id)}
                className={cn("h-8 rounded-full border px-3 text-[13px] font-medium transition-colors", metric === c.id ? "border-transparent bg-accent text-[#0b1a33]" : "border-line text-muted hover:border-line-strong hover:text-fg")}>{c.label}</button>
            ))}
          </div>
        </div>
        <CompareBars metric={metric} live={live} selected={service} onService={onService} />
      </section>
    </div>
  );
}

function PanelCard({ p, start, end, service, experiments }: { p: MetricPanel; start: string; end: string; service: string; experiments: Experiment[] }) {
  const color = COLOR[p.id] ?? "#2dd4bf";
  const t0 = new Date(start).getTime(), t1 = new Date(end).getTime();
  const data = p.points.map(([t, v]) => ({ t: t * 1000, v }));
  const bands = experiments.filter((e) => e.started_at && new Date(e.ended_at ?? end).getTime() >= t0 && new Date(e.started_at).getTime() <= t1)
    .map((e) => ({ id: e.id, label: e.scenario.replace(/_/g, " "), x1: Math.max(t0, new Date(e.started_at!).getTime()), x2: Math.min(t1, new Date(e.ended_at ?? end).getTime()) }));
  const gid = `g-${p.id}-${service}`;
  return (
    <article className="card flex min-w-0 flex-col p-4" data-testid={`panel-${p.id}`} data-state={p.state}>
      <header>
        <div className="flex items-start justify-between gap-2">
          <h3 className="text-[14.5px] font-semibold">{p.label}</h3>
          <span className="shrink-0 rounded-full bg-tint px-2 py-0.5 text-[11px] text-dim">{p.source}</span>
        </div>
        <p className="mt-0.5 text-[12.5px] text-muted">{p.question}</p>
      </header>
      {p.state === "ok" ? (
        <>
          <div className="mt-3 flex items-baseline gap-1.5">
            <span className="num text-[28px] font-bold leading-none tracking-tight" data-testid="current-value">{fmtVal(p.current)}</span>
            <span className="text-[13px] text-muted">{p.unit}</span>
            <span className="ml-auto text-[11.5px] text-dim" title={p.current_at ?? ""}>now · {utc(p.current_at)} UTC</span>
          </div>
          <div className="mt-2 h-28" role="img" aria-label={`${p.label} over time, now ${fmtVal(p.current)} ${p.unit}`}>
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={data} margin={{ top: 6, right: 6, bottom: 0, left: 0 }}>
                <defs><linearGradient id={gid} x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor={color} stopOpacity={0.35} /><stop offset="100%" stopColor={color} stopOpacity={0} /></linearGradient></defs>
                <CartesianGrid stroke={GRID} vertical={false} />
                <XAxis dataKey="t" type="number" domain={[t0, t1]} tickLine={false} axisLine={false} minTickGap={48} tick={{ fill: AXIS, fontSize: 10.5 }} tickFormatter={(t) => new Date(t).toISOString().slice(11, 16)} />
                <YAxis tickLine={false} axisLine={false} width={46} tick={{ fill: AXIS, fontSize: 10.5 }} tickFormatter={(v) => fmtVal(v as number)} domain={[0, (m: number) => (m === 0 ? 1 : m * 1.1)]} />
                {bands.map((b) => <ReferenceArea key={b.id} x1={b.x1} x2={b.x2} fill="#f59e0b" fillOpacity={0.14} stroke="#f59e0b" strokeOpacity={0.5} strokeDasharray="3 3" label={{ value: `${b.id} ${b.label}`, position: "insideTopLeft", fill: "#f59e0b", fontSize: 10.5 }} />)}
                <Tooltip cursor={{ stroke: "#555a62" }} contentStyle={{ background: "#1e1f20", border: "1px solid #3a3c40", borderRadius: 8, fontSize: 12.5, color: "#e8eaed" }}
                  labelFormatter={(t) => `${new Date(t as number).toISOString().slice(11, 19)} UTC`} formatter={(v) => [`${fmtVal(v as number)} ${p.unit}`, p.label]} />
                <Area type="monotone" dataKey="v" stroke={color} strokeWidth={1.8} fill={`url(#${gid})`} dot={false} isAnimationActive={false} />
              </AreaChart>
            </ResponsiveContainer>
          </div>
          <div className="mt-1 flex justify-between text-[11.5px] text-dim"><span>min {fmtVal(p.min)}</span><span>max {fmtVal(p.max)} {p.unit}</span></div>
        </>
      ) : (
        <div className={cn("mt-3 flex min-h-28 flex-1 items-center rounded-lg border border-dashed px-3 py-3 text-[13px]", p.state === "error" ? "border-crit/40 text-crit" : "border-line-strong text-muted")} role={p.state === "error" ? "alert" : undefined}>
          <div>
            <div className="mb-0.5 font-medium text-fg">{p.state === "not_instrumented" ? "Not instrumented" : p.state === "empty" ? "No samples in this window" : "Query failed"}</div>
            {p.detail}
          </div>
        </div>
      )}
      <div className="mt-3"><QueryDetails language="PromQL" query={p.promql} /></div>
    </article>
  );
}

function CompareBars({ metric, live, selected, onService }: { metric: string; live: boolean; selected: string; onService: (s: string) => void }) {
  const q = useExplorerCompare(metric, live);
  if (q.error) return <div className="mt-4"><Problem title="Could not load the comparison" error={q.error} /></div>;
  if (!q.data) return <Skeleton className="mt-4 h-64" />;
  const d = q.data;
  if (d.state === "error") return <div className="mt-4"><Problem title="Prometheus did not answer" error={d.detail} /></div>;
  const have = d.rows.filter((r) => r.value != null).sort((a, b) => (b.value ?? 0) - (a.value ?? 0));
  const none = d.rows.filter((r) => r.value == null);
  const max = Math.max(...have.map((r) => r.value ?? 0), 0);
  return (
    <div className="mt-4" data-testid="compare">
      {have.length === 0 ? <Empty title="No service returned a value">{d.detail}</Empty> : (
        <ul className="space-y-1.5">
          {have.map((r) => (
            <li key={r.service}>
              <button onClick={() => onService(r.service)} aria-pressed={selected === r.service} aria-label={`${r.service}: ${fmtVal(r.value)} ${d.unit}`}
                className={cn("grid w-full grid-cols-[minmax(110px,170px)_1fr_auto] items-center gap-3 rounded-lg px-2 py-1.5 text-left hover:bg-hover", selected === r.service && "bg-tint")}>
                <span className="flex min-w-0 items-center gap-2 text-[13.5px]"><span className="size-2.5 shrink-0 rounded-full" style={{ background: serviceColor(r.service) }} /><span className="truncate">{pretty(r.service)}</span></span>
                <span className="h-3 overflow-hidden rounded-full bg-tint"><span className="block h-full rounded-full" style={{ width: `${max > 0 ? Math.max(1.5, ((r.value ?? 0) / max) * 100) : 0}%`, background: serviceColor(r.service) }} /></span>
                <span className="num min-w-[84px] text-right text-[13.5px] font-semibold">{fmtVal(r.value)} <span className="text-[12px] font-normal text-muted">{d.unit}</span></span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {none.length > 0 && (
        <div className="mt-3 border-t border-line pt-3 text-[12.5px] text-muted">
          <span className="font-medium text-fg">No value: </span>
          {none.map((r) => <span key={r.service} className="mr-3" title={r.detail ?? ""}>{r.service} <span className="text-dim">({r.state === "not_instrumented" ? "not instrumented" : "no sample"})</span></span>)}
        </div>
      )}
      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-[12px] text-dim">
        <span>{d.source} · as of {utc(d.as_of)} UTC ({ago(d.as_of)})</span>
        <QueryDetails title="Show the query for all services" language="PromQL" query={d.promql} />
      </div>
    </div>
  );
}
