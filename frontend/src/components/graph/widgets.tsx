"use client";
import Link from "next/link";
import { ArrowRight, ArrowDown, ArrowUp, Box, BarChart3, CheckCircle2, ShieldAlert, TriangleAlert, Waves, type LucideIcon } from "lucide-react";
import { useMemo } from "react";
import { Area, AreaChart, ResponsiveContainer, YAxis } from "recharts";
import { useOverview, useTimeseries } from "@/lib/hooks";
import type { IncidentDetail, IncidentSummary, ServiceNode, Severity } from "@/lib/types";
import { ago, cn, fmtNum, fmtTime } from "@/lib/utils";
import { Skeleton } from "@/components/ui/primitives";

export function MiniArea({ points, color, height = 44, label }: { points: { v: number }[]; color: string; height?: number; label?: string }) {
  if (points.length < 2) return <div style={{ height }} />;
  const id = `g${color.replace("#", "")}`;
  return (
    <div style={{ height }} role={label ? "img" : undefined} aria-label={label} aria-hidden={label ? undefined : true}>
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart data={points} margin={{ top: 3, right: 1, bottom: 0, left: 1 }}>
          <defs><linearGradient id={id} x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor={color} stopOpacity={0.28} /><stop offset="100%" stopColor={color} stopOpacity={0.02} /></linearGradient></defs>
          <YAxis hide domain={["dataMin", "dataMax"]} />
          <Area type="monotone" dataKey="v" stroke={color} strokeWidth={1.8} fill={`url(#${id})`} isAnimationActive={false} />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}

/** Change against the metric's own usual level, as reported by the API's baseline. */
export function Delta({ now, base, goodWhen, digits = 0 }: { now: number | null; base: number | null; goodWhen: "down" | "up" | "neutral"; digits?: number }) {
  if (now === null || base === null || !Number.isFinite(now) || !Number.isFinite(base) || base === 0) return null;
  const pct = ((now - base) / Math.abs(base)) * 100;
  if (Math.abs(pct) < 1) return <span className="text-[12px] font-medium text-dim">steady</span>;
  const up = pct > 0; const good = goodWhen === "neutral" ? null : goodWhen === (up ? "up" : "down");
  return <span className={cn("inline-flex items-center gap-0.5 text-[12px] font-semibold", good === null ? "text-muted" : good ? "text-ok" : "text-crit")}>{up ? <ArrowUp className="size-3" strokeWidth={2.8} /> : <ArrowDown className="size-3" strokeWidth={2.8} />}{Math.abs(pct).toFixed(digits)}%</span>;
}

function Tile({ icon: Icon, tint, children }: { icon: LucideIcon; tint: string; children: React.ReactNode }) {
  return <div className="card flex items-center gap-3 px-3.5 py-2"><span className={cn("grid size-9 shrink-0 place-items-center rounded-xl", tint)}><Icon className="size-5" strokeWidth={1.9} /></span><div className="min-w-0 leading-tight">{children}</div></div>;
}

export function StatTiles({ nodes, active, loading }: { nodes: ServiceNode[]; active: number; loading: boolean }) {
  const n = (h: string) => nodes.filter((x) => x.health === h).length;
  const bad = n("degraded") + n("failing");
  if (loading) return <>{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-[76px] rounded-2xl" />)}</>;
  return (
    <>
      <Tile icon={Box} tint="bg-accent-soft text-accent"><div className="num text-[20px] font-bold text-fg">{nodes.length}</div><div className="text-[13px] text-muted">Services</div></Tile>
      <Tile icon={CheckCircle2} tint="bg-ok-soft text-[#22b573]"><div className="num text-[20px] font-bold text-fg">{n("healthy")}</div><div className="text-[13px] text-muted">Healthy</div></Tile>
      <Tile icon={TriangleAlert} tint={n("failing") ? "bg-crit-soft text-crit" : "bg-warn-soft text-[#f59e0b]"}><div className="num text-[20px] font-bold text-fg">{bad}</div><div className="text-[13px] text-muted">{n("failing") ? <>Unhealthy <span className="font-semibold text-crit">· {n("failing")} failing</span></> : "Degraded"}</div></Tile>
      <Tile icon={ShieldAlert} tint="bg-warn-soft text-[#f59e0b]"><div className="num text-[20px] font-bold text-fg">{active}</div><div className="text-[13px] text-muted">{active === 1 ? "Incident" : "Incidents"}</div></Tile>
    </>
  );
}

export function RateTile({ minutes }: { minutes: number }) {
  const ts = useTimeseries("throughput", minutes);
  const d = ts.data; const pts = d?.points ?? [];
  return (
    <div className="card flex items-center gap-4 px-4 py-1.5" title="Server spans per second across every service, from Prometheus span metrics">
      <div className="h-10 min-w-0 flex-1"><MiniArea points={pts} color="#8250e6" height={40} /></div>
      <div className="shrink-0 text-right leading-tight">
        {!d ? <Skeleton className="h-6 w-24" /> : d.current === null ? <div className="text-[14px] text-muted">No data</div> : <div className="num text-[17px] font-bold text-fg">{fmtNum(d.current, 1)} <span className="text-[13px] font-semibold text-muted">spans/sec</span></div>}
        <Delta now={d?.current ?? null} base={d?.baseline ?? null} goodWhen="neutral" />
      </div>
    </div>
  );
}

const SEV_DOT: Record<Severity, string> = { critical: "bg-crit", high: "bg-[#f59e0b]", medium: "bg-accent", low: "bg-line-strong" };

/** What happened, newest first. With an incident open it is that incident's alerts; otherwise the latest activity the API reports. */
export function IncidentTimeline({ inc, incidents, labels, onPick }: { inc?: IncidentDetail; incidents: IncidentSummary[]; labels: Record<string, string>; onPick: (id: string) => void }) {
  const ov = useOverview();
  const rows = useMemo(() => {
    const human = (t: string) => t.replace(/^(\S+) · (\w+)$/, (_, svc: string, m: string) => `${labels[svc] ?? svc} ${m.replace(/_/g, " ")} alert`);
    if (inc) {
      const seen = new Set<string>();
      const alerts = [...inc.alerts].sort((a, b) => b.detected_at.localeCompare(a.detected_at)).filter((a) => { const k = `${a.service}|${a.metric}|${a.detected_at.slice(0, 16)}`; if (seen.has(k)) return false; seen.add(k); return true; })
        .map((a) => ({ key: `a${a.id}`, at: a.detected_at, text: a.description ?? `${labels[a.service] ?? a.service} ${a.metric.replace(/_/g, " ")} alert`, sev: a.severity as Severity, go: null as (() => void) | null }));
      return [...alerts.slice(0, 4), { key: "first", at: inc.first_detected_at, text: `${inc.id} opened: ${inc.title}`, sev: "low" as Severity, go: null }].sort((a, b) => b.at.localeCompare(a.at)).slice(0, 4);
    }
    return (ov.data?.recent_activity ?? []).slice(0, 5).map((a, i) => ({ key: `r${i}`, at: a.at, text: human(a.title), sev: a.severity, go: () => onPick(a.incident_id) }));
  }, [inc, ov.data, onPick, labels]);
  void incidents;
  return (
    <section className="card flex min-h-0 flex-col px-4 py-3" aria-label="Incident timeline">
      <div className="mb-2.5 flex items-center justify-between"><h2 className="flex items-center gap-2 text-[15px] font-bold"><Waves className="size-[18px] text-accent" />Incident Timeline{inc && <span className="font-medium text-dim">· {inc.id}</span>}<span className="text-[11.5px] font-medium text-dim">UTC</span></h2>
        <Link href={inc ? `/incidents/${inc.id}` : "/incidents"} className="flex items-center gap-1 text-[13px] font-semibold text-accent hover:underline">View all<ArrowRight className="size-3.5" /></Link></div>
      {!inc && !ov.data ? <Skeleton className="h-28" /> : rows.length === 0 ? <p className="py-4 text-[13.5px] text-muted">Nothing has alerted recently.</p> : (
        <ol className="relative min-h-0 space-y-1 overflow-y-auto pr-1 before:absolute before:bottom-2 before:left-[3.5px] before:top-2 before:w-px before:bg-line">
          {rows.map((r) => (
            <li key={r.key} className="relative flex items-center gap-3 pl-5 text-[13.5px]">
              <span className={cn("absolute left-0 size-[8px] rounded-full ring-4 ring-white", SEV_DOT[r.sev])} />
              <span className="num w-[42px] shrink-0 text-[13px] font-medium text-muted" title={`${fmtTime(r.at, true)} (${ago(r.at)})`}>{fmtTime(r.at).slice(0, 5)}</span>
              {r.go ? <button type="button" onClick={r.go} className="min-w-0 flex-1 truncate text-left font-medium hover:text-accent" title={r.text}>{r.text}</button> : <span className="min-w-0 flex-1 truncate font-medium" title={r.text}>{r.text}</span>}
            </li>))}
        </ol>
      )}
          </section>
  );
}

function KeyCard({ label, hint, value, unit, delta, points, color }: { label: string; hint?: string; value: string; unit?: string; delta: React.ReactNode; points: { v: number }[]; color: string }) {
  return (
    <div className="flex min-w-0 flex-col rounded-2xl border border-line bg-white px-3.5 py-2" title={hint}>
      <div className="num text-[20px] font-bold leading-none text-fg">{value}<span className="ml-0.5 text-[14px] font-semibold text-fg">{unit}</span></div>
      <div className="mt-1.5 flex items-center gap-2 text-[12.5px] text-muted"><span className="truncate">{label}</span>{delta}</div>
      <div className="mt-1 flex-1"><MiniArea points={points} color={color} height={34} label={`${label}, trend`} /></div>
    </div>
  );
}

export function KeyMetrics({ minutes }: { minutes: number }) {
  const rate = useTimeseries("throughput", minutes), lat = useTimeseries("latency_p95", minutes), err = useTimeseries("error_rate", minutes);
  const avail = useMemo(() => (err.data?.points ?? []).map((p) => ({ v: 100 - p.v })), [err.data]);
  const cur = (v: number | null | undefined) => (v === null || v === undefined ? null : v);
  const none = (d?: { current: number | null }) => d && d.current === null;
  return (
    <section className="card px-4 py-3" aria-label="Key metrics">
      <div className="mb-2.5 flex items-center justify-between"><h2 className="flex items-center gap-2 text-[15px] font-bold"><BarChart3 className="size-[18px] text-accent" />Key Metrics</h2>
        <span className="text-[12px] text-dim">All services · live from Prometheus</span></div>
      <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-4">
        <KeyCard label="Span rate" value={none(rate.data) ? "—" : fmtNum(cur(rate.data?.current), 1)} unit="/sec" delta={<Delta now={cur(rate.data?.current)} base={cur(rate.data?.baseline)} goodWhen="neutral" />} points={rate.data?.points ?? []} color="#8250e6" />
        <KeyCard label="P95 latency" value={none(lat.data) ? "—" : fmtNum(cur(lat.data?.current), 0)} unit="ms" delta={<Delta now={cur(lat.data?.current)} base={cur(lat.data?.baseline)} goodWhen="down" />} points={lat.data?.points ?? []} color="#3b82f6" />
        <KeyCard label="Availability" hint="100 minus the error rate" value={none(err.data) || err.data?.current == null ? "—" : fmtNum(100 - err.data.current, 2)} unit="%" delta={null} points={avail} color="#22b573" />
        <KeyCard label="Error rate" value={none(err.data) ? "—" : fmtNum(cur(err.data?.current), 2)} unit="%" delta={<Delta now={cur(err.data?.current)} base={cur(err.data?.baseline) ?? 0} goodWhen="down" />} points={err.data?.points ?? []} color="#ef4444" />
      </div>
    </section>
  );
}
