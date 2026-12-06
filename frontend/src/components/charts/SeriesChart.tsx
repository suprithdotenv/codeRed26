"use client";
import { Area, ComposedChart, Line, ReferenceArea, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import type { SeriesView } from "@/lib/types";
import { fmtNum } from "@/lib/utils";

const AXIS = "#656471";

/** Raw series, the smoothed (EWMA) line and the learned normal range, exactly as the backend computed them. */
export function SeriesChart({ series, height = 260 }: { series?: SeriesView; height?: number }) {
  if (!series) return <div className="skeleton w-full" style={{ height }} />;
  if (!series.points.length) return <div className="flex items-center rounded-lg border border-dashed border-line-strong px-4 text-[13.5px] text-muted" style={{ height }}>{series.reason ?? "No samples in this window. That does not mean the service is healthy."}</div>;
  const ew = new Map(series.ewma.map((p) => [p.t, p.v]));
  const data = series.points.map((p) => ({ t: new Date(p.t).getTime(), v: p.v, e: ew.get(p.t) ?? null }));
  return (
    <div style={{ height }} role="img" aria-label={`${series.label} over time`}>
      <ResponsiveContainer width="100%" height="100%">
        <ComposedChart data={data} margin={{ top: 8, right: 4, bottom: 0, left: 0 }}>
          <XAxis dataKey="t" type="number" domain={["dataMin", "dataMax"]} tickLine={false} axisLine={false} minTickGap={56} tick={{ fill: AXIS, fontSize: 11 }} tickFormatter={(t) => new Date(t).toISOString().slice(11, 16)} />
          <YAxis tickLine={false} axisLine={false} width={54} tick={{ fill: AXIS, fontSize: 11 }} tickFormatter={(v) => fmtNum(v, 1)} domain={["auto", "auto"]} />
          {series.band && <ReferenceArea y1={Math.max(0, series.band.low)} y2={series.band.high} fill="#2a7655" fillOpacity={0.09} stroke="none" />}
          <Tooltip cursor={{ stroke: "#cdcabd" }} contentStyle={{ background: "#fff", border: "1px solid #e3e1d9", borderRadius: 8, fontSize: 12.5, boxShadow: "none" }}
            labelFormatter={(t) => new Date(t as number).toISOString().slice(11, 19) + " UTC"} formatter={(v, n) => [`${fmtNum(v as number, 3)} ${series.unit}`, n === "e" ? "Smoothed" : "Measured"]} />
          <Area type="monotone" dataKey="v" stroke="none" fill="#4a3fd1" fillOpacity={0.05} isAnimationActive={false} />
          <Line type="monotone" dataKey="v" stroke="#4a3fd1" strokeWidth={1.8} dot={false} isAnimationActive={false} />
          <Line type="monotone" dataKey="e" stroke="#7b4fd8" strokeWidth={1.4} strokeDasharray="4 3" dot={false} isAnimationActive={false} connectNulls />
        </ComposedChart>
      </ResponsiveContainer>
    </div>
  );
}
