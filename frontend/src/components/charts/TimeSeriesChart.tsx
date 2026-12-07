"use client";
import { Area, AreaChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import type { TimeSeries } from "@/lib/types";
import { fmtNum } from "@/lib/utils";

const INK = "#1a1840", AXIS = "#656471", ACCENT = "#6d5ff0", CRIT = "#d12b2b";

/** Renders ONLY what the backend returned. A source that returned nothing is explained, never drawn as a flat line. */
export function TimeSeriesChart({ series, height = 120, tone = "accent", axes = false }: { series?: TimeSeries; height?: number; tone?: "accent" | "crit"; axes?: boolean }) {
  if (!series) return <div className="skeleton w-full" style={{ height }} />;
  if (series.points.length === 0) {
    return (
      <div className="flex items-center rounded-lg border border-dashed border-line-strong px-4 text-[13px] text-muted" style={{ height }}>
        {series.reason ?? "No samples in this window. That does not mean the service is healthy."}
      </div>
    );
  }
  const color = tone === "crit" ? CRIT : ACCENT;
  const data = series.points.map((p) => ({ t: new Date(p.t).getTime(), v: p.v }));
  const id = `g-${series.metric}-${tone}`;
  return (
    <div style={{ height }} role="img" aria-label={`${series.label}: ${series.current != null ? fmtNum(series.current, 2) + " " + series.unit : "no current value"}`}>
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart data={data} margin={{ top: 6, right: 2, bottom: 0, left: axes ? -14 : 0 }}>
          <defs><linearGradient id={id} x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor={color} stopOpacity={0.16} /><stop offset="100%" stopColor={color} stopOpacity={0} /></linearGradient></defs>
          <XAxis dataKey="t" type="number" domain={["dataMin", "dataMax"]} hide={!axes} tickLine={false} axisLine={false} minTickGap={56} tick={{ fill: AXIS, fontSize: 11 }} tickFormatter={(t) => new Date(t).toISOString().slice(11, 16)} />
          <YAxis hide={!axes} tickLine={false} axisLine={false} width={44} tick={{ fill: AXIS, fontSize: 11 }} tickFormatter={(v) => fmtNum(v, 1)} domain={[0, "auto"]} />
          {series.baseline !== null && <ReferenceLine y={series.baseline} stroke={AXIS} strokeDasharray="3 4" strokeOpacity={0.6} />}
          <Tooltip cursor={{ stroke: "#cdcabd" }} contentStyle={{ background: "#fff", border: "1px solid #e3e1d9", borderRadius: 8, fontSize: 12.5, color: INK, boxShadow: "none" }}
            labelFormatter={(t) => new Date(t as number).toISOString().slice(11, 19) + " UTC"} formatter={(v) => [`${fmtNum(v as number, 2)} ${series.unit}`, series.label]} />
          <Area type="monotone" dataKey="v" stroke={color} strokeWidth={1.8} fill={`url(#${id})`} dot={false} isAnimationActive={false} />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}
