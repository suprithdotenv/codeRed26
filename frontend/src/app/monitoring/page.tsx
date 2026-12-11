"use client";
import { useSearchParams } from "next/navigation";
import { useState } from "react";
import { SeriesChart } from "@/components/charts/SeriesChart";
import { Notice, PageHead, Problem, Section, Skeleton, Status, type Tone } from "@/components/ui/primitives";
import { useIncidents, useMonitoring, useOverview, useSeries } from "@/lib/hooks";
import { ActivityFeed, RecoveryCard } from "@/components/command/feeds";
import { KeyMetrics } from "@/components/graph/widgets";
import type { MetricStatus } from "@/lib/types";
import { ago, cn, fmtNum } from "@/lib/utils";

const STATUS: Record<MetricStatus, { tone: Tone; label: string }> = {
  normal: { tone: "ok", label: "Normal" }, anomalous: { tone: "crit", label: "Unusual" }, rule: { tone: "crit", label: "Rule fired" },
  learning: { tone: "accent", label: "Still learning" }, no_data: { tone: "neutral", label: "No data" }, unknown: { tone: "neutral", label: "Unknown" },
};
const COLS = ["error_rate", "latency_p95", "throughput", "cpu", "memory_pct"];
const RULES: [string, string][] = [
  ["Error rate", "20% or more, with real traffic"], ["Memory", "95% or more of the limit"], ["Traffic", "near zero for a service that is normally busy"],
  ["Service health", "3 or more restarts in 5 minutes, or no replica available"],
];

export default function MonitoringPage() {
  const incidents = useIncidents();
  const sp = useSearchParams();
  const mon = useMonitoring();
  const ov = useOverview();
  const [service, setService] = useState(sp.get("service") ?? "frontend");
  const [metric, setMetric] = useState("latency_p95");
  const series = useSeries(service, metric, 60);
  const sg = series.data?.signal;
  const unit = (m: string) => mon.data?.metrics[m]?.unit ?? "";
  const label = (m: string) => mon.data?.metrics[m]?.label ?? m;
  const w = ov.data?.worker;

  return (
    <>
      <PageHead title="Monitoring"
        lede="Live metrics from Prometheus for every service. TRACE flags a value when it is unusual compared with the past hour, or when it crosses a hard limit."
        meta={w && <span>{w.state === "running" ? `Checked ${ago(w.last_success_at)}, every ${w.interval_seconds} seconds` : w.state === "stale" ? "The worker has stopped reporting" : "The worker has not started"}</span>} />
      {mon.error && <div className="mb-6"><Problem title="Monitoring data unavailable" error={mon.error} /></div>}
      {mon.data?.problems.length ? <div className="mb-6"><Notice>Prometheus reported problems: {mon.data.problems.join("; ")}</Notice></div> : null}

      <Section plain={false} title="All services" hint="Select a cell to see its history below.">
        {!mon.data ? <Skeleton className="h-72" /> : (
          <div className="overflow-x-auto">
            <table className="tbl min-w-[760px]">
              <thead><tr><th>Service</th>{COLS.map((c) => <th key={c} className="text-right">{label(c)}</th>)}</tr></thead>
              <tbody className="[&>tr>td]:align-middle">{mon.data.services.map((s) => (
                <tr key={s.service} className={cn(s.service === service && "bg-mint")}>
                  <td className="whitespace-nowrap font-medium"><button className="hover:text-accent" onClick={() => setService(s.service)}>{s.label}</button>{!s.traced && <span className="t-meta ml-2" title="No spans from this service, so error rate, latency and traffic are not available">not traced</span>}</td>
                  {COLS.map((c) => {
                    const cell = s.metrics[c];
                    const st = STATUS[cell.status];
                    const on = s.service === service && c === metric;
                    return (
                      <td key={c} className="p-0 text-right">
                        <button onClick={() => { setService(s.service); setMetric(c); }} aria-pressed={on} className={cn("w-full px-3 py-[11px] text-right hover:bg-tint", on && "bg-accent-soft")}>
                          {cell.state !== "OK" || cell.value == null ? <span className="text-dim" title={cell.state === "EMPTY" ? "No samples. That does not mean healthy." : "Source error"}>{cell.state === "EMPTY" ? "No data" : "Error"}</span> : (
                            <span className="inline-flex items-baseline gap-1.5"><span className={cn("num", cell.status === "anomalous" || cell.status === "rule" ? "font-semibold text-crit" : "")}>{fmtNum(cell.value, 2)}</span><span className="text-[12px] text-dim">{unit(c)}</span>
                              {cell.status !== "normal" && cell.status !== "no_data" && <span className={cn("text-[12px]", st.tone === "crit" ? "text-crit" : "text-accent")}>{st.label}</span>}</span>)}
                        </button>
                      </td>);
                  })}
                </tr>))}</tbody>
            </table>
          </div>
        )}
      </Section>

      <Section plain={false} title={`${service}, ${label(metric).toLowerCase()}`} className="mt-4"
        action={<div className="flex flex-wrap gap-2">
          <select aria-label="Service" className="input w-auto" value={service} onChange={(e) => setService(e.target.value)}>{(mon.data?.services ?? []).map((s) => <option key={s.service} value={s.service}>{s.service}</option>)}</select>
          <select aria-label="Metric" className="input w-auto" value={metric} onChange={(e) => setMetric(e.target.value)}>{Object.entries(mon.data?.metrics ?? {}).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}</select></div>}>
        <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_280px]">
          <div>
            <div className="mb-2 flex items-baseline gap-3">
              <span className="num font-display text-[28px] font-semibold">{series.data?.points.length ? fmtNum(series.data.points[series.data.points.length - 1].v, 2) : "—"}</span>
              <span className="text-[13.5px] text-dim">{series.data?.unit}</span>
              {sg && <Status tone={STATUS[sg.status]?.tone ?? "neutral"}>{STATUS[sg.status]?.label ?? sg.status}</Status>}
            </div>
            <SeriesChart series={series.data} />
            <p className="t-meta mt-2 flex flex-wrap gap-x-5"><span className="inline-flex items-center gap-1.5"><span className="h-0.5 w-4 bg-accent" />Measured</span><span className="inline-flex items-center gap-1.5"><span className="h-0.5 w-4 border-t-2 border-dashed border-ai" />Smoothed</span><span className="inline-flex items-center gap-1.5"><span className="h-3 w-4 rounded-sm bg-ok/15" />Normal range for this hour</span></p>
          </div>
          <div>
            <h3 className="t-h2 mb-2.5">Why it looks this way</h3>
            {!sg ? <p className="text-[14px] text-muted">{series.data?.reason ?? "Loading"}</p> : (
              <dl className="divide-y divide-line text-[14px]">
                {[["Distance from normal", sg.z != null ? `${fmtNum(Math.abs(sg.z), 1)} (flagged above 3.5)` : "not enough data"], ["Trend confirmed", sg.ewma_confirmed == null ? "not applicable" : sg.ewma_confirmed ? "Yes" : "No"],
                  ["Unusual checks in a row", `${sg.consecutive} of 3`], ["Enough traffic to judge", sg.traffic_ok == null ? "not applicable" : sg.traffic_ok ? "Yes" : "No, below 0.2 requests a second"],
                  ["Normal range", series.data?.band ? `${fmtNum(Math.max(0, series.data.band.low), 2)} to ${fmtNum(series.data.band.high, 2)} ${series.data.unit}` : "still learning"]].map(([k, v]) => (
                  <div key={k} className="flex justify-between gap-4 py-2.5"><dt className="text-muted">{k}</dt><dd className="num text-right">{v}</dd></div>))}
              </dl>
            )}
            {sg?.status === "learning" && <p className="t-meta mt-2">&ldquo;Still learning&rdquo; means too little history to define normal. It is never shown as healthy.</p>}
          </div>
        </div>
        {series.data && <details className="mt-4 text-[13px]"><summary className="cursor-pointer text-accent">The query behind this chart</summary><code className="id mt-2 block break-all rounded-lg bg-tint p-3">{series.data.query}</code></details>}
      </Section>

      <details className="card mt-4 px-5 py-4 text-[14px]">
        <summary className="cursor-pointer font-medium">How detection works</summary>
        <div className="mt-5 grid gap-10 lg:grid-cols-2">
          <div className="space-y-3 text-muted">
            <h3 className="t-h2 text-fg">Unusual compared with the last hour</h3>
            <p>Each value is compared with the median of the past hour, scaled by how much it normally varies (the MAD score). Above 3.5 is unusual.</p>
            <p>A smoothed line (EWMA) must also be rising to confirm a lasting change, and three checks in a row, about 90 seconds, must agree. That filters out short spikes.</p>
            <p>Rate-based metrics also need at least 0.2 requests a second, so a quiet service cannot raise a false alarm.</p>
          </div>
          <div>
            <h3 className="t-h2">Hard limits, which fire immediately</h3>
            <table className="tbl mt-2"><tbody>{RULES.map(([c, r]) => <tr key={c}><td className="font-medium">{c}</td><td className="text-muted">{r}</td></tr>)}</tbody></table>
            <p className="t-meta mt-3">These are example limits tuned for the test environment, not universal values. A rule alert is labelled as a rule, never as a statistical finding.</p>
          </div>
        </div>
      </details>

      <h2 className="t-h2 mb-3 mt-8">Detection and recovery</h2>
      <div className="grid grid-cols-1 items-start gap-4 md:grid-cols-2"><ActivityFeed /><RecoveryCard incidents={incidents.data?.items ?? []} loading={incidents.isLoading} /></div>
      <div className="mt-4"><KeyMetrics minutes={60} /></div>
    </>
  );
}
