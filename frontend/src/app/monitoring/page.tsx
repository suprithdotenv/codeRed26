"use client";
import { useState } from "react";
import { Gauge, Sigma, Zap } from "lucide-react";
import { SeriesChart } from "@/components/charts/SeriesChart";
import { WorkerPanel } from "@/components/domain/shared";
import { Badge, ErrorState, Mono, PageHeader, Panel, Skeleton, type Tone } from "@/components/ui/primitives";
import { useMonitoring, useOverview, useSeries } from "@/lib/hooks";
import type { MetricStatus } from "@/lib/types";
import { cn, fmtNum } from "@/lib/utils";

const RULES: [string, string, string][] = [
  ["Error rate", "≥ 20 % (with real traffic)", "active"],
  ["Memory", "≥ 95 % of limit", "active"],
  ["Traffic", "near zero while normally busy", "active"],
  ["Service health", "≥ 3 container restarts in 5 min, or no available replica", "active"],
  ["Database connections", "≥ 90 % utilization", "not applicable: Online Boutique has no database connection pool"],
];
const STATUS: Record<MetricStatus, { tone: Tone; label: string }> = {
  normal: { tone: "ok", label: "normal" }, anomalous: { tone: "crit", label: "anomalous" }, rule: { tone: "crit", label: "rule fired" },
  learning: { tone: "info", label: "learning" }, no_data: { tone: "neutral", label: "no data" }, unknown: { tone: "neutral", label: "unknown" },
};
const COLS = ["error_rate", "latency_p95", "throughput", "cpu", "memory_pct"];

export default function MonitoringPage() {
  const mon = useMonitoring();
  const ov = useOverview();
  const [service, setService] = useState("frontend");
  const [metric, setMetric] = useState("latency_p95");
  const series = useSeries(service, metric, 60);
  const sg = series.data?.signal;
  const unit = (m: string) => mon.data?.metrics[m]?.unit ?? "";

  return (
    <>
      <PageHeader title="Live monitoring" subtitle="Aggregated metrics from Prometheus. Statistical anomalies and critical-rule alerts are shown as different things." />
      {mon.error && <div className="mb-3"><ErrorState title="Monitoring data unavailable" error={mon.error} /></div>}
      {mon.data?.problems.length ? <div className="mb-3 rounded-card border border-crit/25 bg-crit/[0.06] p-3 text-[12px] text-muted"><b className="font-medium text-crit">Prometheus problems:</b> {mon.data.problems.join("; ")}</div> : null}

      <div className="grid gap-3 xl:grid-cols-[1fr_320px]">
        <Panel title="Metric detail" actions={
          <div className="flex items-center gap-2">
            <select aria-label="service" value={service} onChange={(e) => setService(e.target.value)} className="h-7 rounded-md border border-line bg-raised px-2 text-[12px] outline-none">
              {(mon.data?.services ?? []).map((s) => <option key={s.service} value={s.service}>{s.service}</option>)}</select>
            <select aria-label="metric" value={metric} onChange={(e) => setMetric(e.target.value)} className="h-7 rounded-md border border-line bg-raised px-2 text-[12px] outline-none">
              {Object.entries(mon.data?.metrics ?? {}).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}</select>
          </div>}>
          <div className="mb-2 flex items-baseline gap-2">
            <span className="num text-[24px] font-semibold">{series.data?.points.length ? fmtNum(series.data.points[series.data.points.length - 1].v, 3) : "—"}</span>
            <span className="text-[12px] text-dim">{series.data?.unit}</span>
            {sg && <Badge tone={STATUS[sg.status]?.tone ?? "neutral"} dot>{STATUS[sg.status]?.label ?? sg.status}</Badge>}
            <span className="ml-auto flex items-center gap-3 text-[11px] text-dim"><span className="flex items-center gap-1"><span className="h-0.5 w-4 bg-info" />raw</span><span className="flex items-center gap-1"><span className="h-0.5 w-4 border-t border-dashed border-ai" />EWMA</span><span className="flex items-center gap-1"><span className="size-2.5 rounded-sm bg-ok/25" />learned normal range</span></span>
          </div>
          <SeriesChart series={series.data} />
          {series.data && <p className="mt-2 break-all font-mono text-[10.5px] text-dim">{series.data.query}</p>}
        </Panel>
        <div className="space-y-3">
          <Panel title="Statistical signal" icon={Sigma} tone="info" actions={<Badge tone="info">MAD + EWMA</Badge>}>
            {!sg ? <p className="text-[12px] text-muted">{series.data?.reason ?? "Loading…"}</p> : (
              <dl className="space-y-1.5 text-[12px]">
                {[["Robust z (MAD)", sg.z != null ? fmtNum(sg.z, 2) : "—"], ["EWMA confirms trend", sg.ewma_confirmed == null ? "—" : sg.ewma_confirmed ? "yes" : "no"],
                  ["Consecutive abnormal checks", `${sg.consecutive} / 3`], ["Traffic gate (≥ 0.2 req/s)", sg.traffic_ok == null ? "n/a" : sg.traffic_ok ? "pass" : "below gate"],
                  ["Learned range", series.data?.band ? `${fmtNum(series.data.band.low, 2)} – ${fmtNum(series.data.band.high, 2)} ${series.data.unit}` : "not enough history"]].map(([k, v]) => (
                  <div key={k} className="flex justify-between"><dt className="text-muted">{k}</dt><dd className="num">{v}</dd></div>))}
              </dl>
            )}
            {sg?.detail && <p className="mt-2 text-[11.5px] text-dim">{sg.detail}</p>}
            {series.data?.signal?.status === "learning" && <p className="mt-2 text-[11.5px] text-dim">“Learning” means too little history to define a normal range. It is never displayed as healthy.</p>}
          </Panel>
          <WorkerPanel worker={ov.data?.worker} />
        </div>
      </div>

      <Panel className="mt-3" title="All services" bodyClassName="p-0" actions={<Badge>{mon.data?.services.length ?? 0} services</Badge>}>
        {!mon.data ? <div className="p-3.5"><Skeleton className="h-48" /></div> : (
          <div className="overflow-x-auto">
            <table className="w-full text-[12px]">
              <thead><tr className="border-b border-line text-left"><th className="eyebrow px-3.5 py-2">Service</th>{COLS.map((c) => <th key={c} className="eyebrow px-3.5 py-2 text-right">{mon.data!.metrics[c]?.label}</th>)}<th className="eyebrow px-3.5 py-2 text-right">Tracing</th></tr></thead>
              <tbody className="divide-y divide-line">{mon.data.services.map((s) => (
                <tr key={s.service} className={cn("cursor-pointer hover:bg-raised/60", s.service === service && "bg-raised/50")} onClick={() => setService(s.service)}>
                  <td className="px-3.5 py-2"><span className="font-medium">{s.label}</span> <Mono className="text-dim">{s.service}</Mono></td>
                  {COLS.map((c) => {
                    const cell = s.metrics[c];
                    return (
                      <td key={c} className="px-3.5 py-2 text-right" onClick={() => setMetric(c)}>
                        {cell.state !== "OK" || cell.value == null ? <span className="text-dim" title={cell.state === "EMPTY" ? "No samples: this does not mean healthy" : "Source error"}>{cell.state === "EMPTY" ? "no data" : "error"}</span> : (
                          <span className="inline-flex items-center gap-1.5"><span className="num">{fmtNum(cell.value, 2)}<span className="text-dim"> {unit(c)}</span></span>
                            {cell.status !== "normal" && <Badge tone={STATUS[cell.status].tone}>{STATUS[cell.status].label}</Badge>}</span>)}
                      </td>);
                  })}
                  <td className="px-3.5 py-2 text-right">{s.traced ? <Badge tone="ok">spans</Badge> : <span title="No spans from this service: span-derived metrics (error rate, latency, throughput) are unavailable, not zero"><Badge>not traced</Badge></span>}</td>
                </tr>))}</tbody>
            </table>
          </div>
        )}
      </Panel>

      <div className="mt-3 grid gap-3 lg:grid-cols-2">
        <Panel title="Statistical detection" icon={Sigma} tone="info">
          <ol className="space-y-2 text-[12.5px] text-muted">
            <li><b className="font-medium text-fg">MAD score</b> over the last ~60 min: <code className="font-mono text-[11.5px] text-fg">z = 0.6745 × (x − median) / MAD</code>; abnormal when |z| &gt; 3.5. A zero MAD falls back to the mean absolute deviation, then a per-metric noise floor.</li>
            <li><b className="font-medium text-fg">EWMA</b> <code className="font-mono text-[11.5px] text-fg">λ·xₜ + (1−λ)·EWMAₜ₋₁</code> (λ = 0.3) must sit beyond 2 robust σ and be rising to confirm a sustained trend.</li>
            <li><b className="font-medium text-fg">3 consecutive</b> abnormal checks (≈ 90 s) and ≥ 0.2 req/s traffic are required for rate-based metrics, which filters short spikes.</li>
          </ol>
        </Panel>
        <Panel title="Critical predefined rules" icon={Zap} tone="crit" actions={<Badge tone="crit">fire immediately</Badge>}>
          <table className="w-full text-[12.5px]"><tbody className="divide-y divide-line">
            {RULES.map(([c, r, st]) => <tr key={c}><td className="py-1.5 text-muted">{c}</td><td className="py-1.5 text-right font-mono text-[11.5px]">{r}{st !== "active" && <div className="font-sans text-[11px] text-dim">{st}</div>}</td></tr>)}</tbody></table>
          <p className="mt-2 flex items-start gap-1.5 text-[11.5px] text-dim"><Gauge className="mt-0.5 size-3 shrink-0" />Configurable examples tuned for the test environment, not universal values. A rule alert skips the 3-check confirmation.</p>
        </Panel>
      </div>
    </>
  );
}
