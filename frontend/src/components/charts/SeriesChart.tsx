"use client";
import { Area, CartesianGrid, ComposedChart, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { AlertTriangle, DatabaseZap } from "lucide-react";
import type { SeriesView } from "@/lib/types";
import { SourceStateBadge } from "@/components/ui/primitives";
import { fmtNum } from "@/lib/utils";

/** Learned normal range (green band), raw metric and EWMA trend. Draws only what the backend returned. */
export function SeriesChart({ series, height = 260 }: { series?: SeriesView; height?: number }) {
  if (!series) return <div className="skeleton w-full" style={{ height }} />;
  if (series.state !== "OK" || !series.points.length) {
    const Icon = series.state === "ERROR" ? AlertTriangle : DatabaseZap;
    return (
      <div className="flex flex-col items-start justify-center gap-1.5 rounded-md border border-dashed border-line-strong px-4" style={{ height: Math.min(height, 120) }}>
        <div className="flex items-center gap-2"><Icon className="size-3.5 text-dim" /><SourceStateBadge state={series.state} /></div>
        <p className="max-w-lg text-[12px] text-muted">{series.reason}</p>
      </div>
    );
  }
  const ew = new Map(series.ewma.map((e) => [e.t, e.v]));
  const data = series.points.map((p) => ({ t: new Date(p.t).getTime(), v: p.v, e: ew.get(p.t), band: series.band ? [series.band.low, series.band.high] : undefined }));
  return (
    <div style={{ height }} role="img" aria-label={`${series.label} for ${series.service}`}>
      <ResponsiveContainer width="100%" height="100%">
        <ComposedChart data={data} margin={{ top: 6, right: 6, bottom: 0, left: -10 }}>
          <CartesianGrid stroke="#1e293d" strokeDasharray="2 4" vertical={false} />
          <XAxis dataKey="t" type="number" domain={["dataMin", "dataMax"]} tickLine={false} axisLine={false} minTickGap={50} tick={{ fill: "#5b6a83", fontSize: 10 }}
            tickFormatter={(t) => new Date(t).toISOString().slice(11, 16)} />
          <YAxis tickLine={false} axisLine={false} width={52} tick={{ fill: "#5b6a83", fontSize: 10 }} tickFormatter={(v) => fmtNum(v, 2)} />
          {series.band && <Area dataKey="band" stroke="none" fill="#34b98a" fillOpacity={0.12} isAnimationActive={false} />}
          <Line dataKey="e" stroke="#9b7cf0" strokeWidth={1.4} strokeDasharray="4 3" dot={false} isAnimationActive={false} />
          <Line dataKey="v" stroke="#4b9bf5" strokeWidth={1.7} dot={false} isAnimationActive={false} />
          <Tooltip cursor={{ stroke: "#2b3955" }} contentStyle={{ background: "#131b2b", border: "1px solid #2b3955", borderRadius: 6, fontSize: 11.5 }}
            labelFormatter={(t) => new Date(t as number).toISOString().slice(11, 19) + "Z"}
            formatter={(v, name) => (name === "band" ? [`${fmtNum((v as number[])[0], 2)} – ${fmtNum((v as number[])[1], 2)} ${series.unit}`, "learned normal range"] : [`${fmtNum(v as number, 3)} ${series.unit}`, name === "e" ? "EWMA trend" : series.label])} />
        </ComposedChart>
      </ResponsiveContainer>
    </div>
  );
}
