"use client";
import { Area, AreaChart, CartesianGrid, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { AlertTriangle, DatabaseZap } from "lucide-react";
import type { TimeSeries } from "@/lib/types";
import { SourceStateBadge } from "@/components/ui/primitives";
import { fmtNum } from "@/lib/utils";

const COLOR: Record<string, string> = { error_rate: "#ee5a5a", latency_p95: "#4b9bf5", throughput: "#34b98a", cpu: "#8794ab", memory: "#8794ab" };

/** Renders ONLY what the backend returned. Non-OK states render an explanation, never a fabricated line. */
export function TimeSeriesChart({ series, height: h = 168 }: { series?: TimeSeries; height?: number }) {
  let height = h;
  if (!series) return <div className="skeleton w-full" style={{ height }} />;
  if (series.state !== "OK" && series.points.length === 0) {
    height = Math.min(height, 88);
    const Icon = series.state === "ERROR" ? AlertTriangle : DatabaseZap;
    return (
      <div className="flex flex-col items-start justify-center gap-1.5 rounded-md border border-dashed border-line-strong px-4" style={{ height }}>
        <div className="flex items-center gap-2"><Icon className="size-3.5 text-dim" /><SourceStateBadge state={series.state} /></div>
        <p className="max-w-sm text-[12px] text-muted">{series.reason}</p>
      </div>
    );
  }
  const color = COLOR[series.metric] ?? "#4b9bf5";
  const data = series.points.map((p) => ({ t: new Date(p.t).getTime(), v: p.v }));
  const id = `g-${series.metric}`;
  return (
    <div style={{ height }}>
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart data={data} margin={{ top: 6, right: 4, bottom: 0, left: -18 }}>
          <defs>
            <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={color} stopOpacity={0.22} />
              <stop offset="100%" stopColor={color} stopOpacity={0} />
            </linearGradient>
          </defs>
          <CartesianGrid stroke="#1e293d" strokeDasharray="2 4" vertical={false} />
          <XAxis dataKey="t" type="number" domain={["dataMin", "dataMax"]} tickLine={false} axisLine={false} minTickGap={48}
            tick={{ fill: "#5b6a83", fontSize: 10 }} tickFormatter={(t) => new Date(t).toISOString().slice(11, 16)} />
          <YAxis tickLine={false} axisLine={false} width={46} tick={{ fill: "#5b6a83", fontSize: 10 }} tickFormatter={(v) => fmtNum(v, 1)} />
          {series.baseline !== null && <ReferenceLine y={series.baseline} stroke="#34b98a" strokeDasharray="4 4" strokeOpacity={0.55} />}
          <Tooltip cursor={{ stroke: "#2b3955" }} contentStyle={{ background: "#131b2b", border: "1px solid #2b3955", borderRadius: 6, fontSize: 11.5 }}
            labelFormatter={(t) => new Date(t as number).toISOString().slice(11, 19) + "Z"}
            formatter={(v) => [`${fmtNum(v as number, 2)} ${series.unit}`, series.label]} />
          <Area dataKey="v" type="monotone" stroke={color} strokeWidth={1.6} fill={`url(#${id})`} isAnimationActive={false} />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}
