"use client";
import Link from "next/link";
import { ArrowRight, PanelRightOpen } from "lucide-react";
import { useSeries } from "@/lib/hooks";
import { C } from "@/lib/palette";
import { fmtNum } from "@/lib/utils";
import { ServiceIcon } from "@/components/command/ServiceIcon";
import { KIND_WORD, type PieDatum, type SliceKind } from "./ServicesPie";

const CHIP: Record<SliceKind, string> = {
  failing: "border-crit/30 bg-crit-soft text-crit", degraded: "border-warn/25 bg-warn-soft text-warn",
  healthy: "border-ok/20 bg-ok-soft text-ok", unknown: "border-line bg-tint text-muted",
};
const DOT: Record<SliceKind, string> = { failing: "bg-crit", degraded: "bg-warn-bright", healthy: "bg-ok-bright", unknown: "bg-line-strong" };
export function KindChip({ kind }: { kind: SliceKind }) {
  return <span className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border px-2.5 py-0.5 text-[12.5px] font-semibold ${CHIP[kind]}`}><span className={`size-1.5 rounded-full ${DOT[kind]}`} />{KIND_WORD[kind]}</span>;
}

function Spark({ service, color }: { service: string; color: string }) {
  const s = useSeries(service, "latency_p95", 60);
  const pts = s.data?.points ?? [];
  if (pts.length < 2) return <span className="text-[12.5px] text-dim">{s.isLoading ? "…" : "no history"}</span>;
  const vs = pts.map((p) => p.v); const lo = Math.min(...vs), hi = Math.max(...vs); const r = hi - lo || 1;
  const d = pts.map((p, i) => `${((i / (pts.length - 1)) * 96).toFixed(1)},${(22 - ((p.v - lo) / r) * 20).toFixed(1)}`).join(" ");
  return <svg viewBox="0 0 96 24" className="h-6 w-24" role="img" aria-label={`p95 latency, last hour, ${fmtNum(vs[0], 0)} to ${fmtNum(vs[vs.length - 1], 0)} ms`}><polyline points={d} fill="none" stroke={color} strokeWidth="1.8" strokeLinejoin="round" strokeLinecap="round" /></svg>;
}

/** The "selected service line" under the pie: one row with everything needed to decide whether to open the service. */
export function SelectedLine({ d, onOpen }: { d?: PieDatum; onOpen: (id: string) => void }) {
  return (
    <section aria-label="Selected service" className="overflow-hidden rounded-xl border border-line">
      <div className="flex items-center justify-between gap-3 bg-mint/60 px-4 py-2.5"><span className="text-[13px] font-semibold text-muted">Selected service line</span>{d && <span className="id text-dim">{d.node.id}</span>}</div>
      {!d ? <p className="px-4 py-4 text-[13.5px] text-muted">Hover or select a slice to inspect its service line.</p> : (
        <div className="grid items-center gap-x-6 gap-y-3 px-4 py-4 md:grid-cols-[minmax(0,180px)_auto_minmax(0,1fr)_auto]">
          <div className="flex min-w-0 items-center gap-2.5"><span className="grid size-9 shrink-0 place-items-center rounded-xl bg-accent-soft text-accent"><ServiceIcon node={d.node} className="size-[18px]" /></span><span className="truncate text-[16px] font-bold">{d.label}</span></div>
          <KindChip kind={d.kind} />
          <p className="min-w-0 text-[13.5px] text-muted">{d.node.is_alerting && d.node.is_suspected_origin ? "Alerting, and the deepest alerting service in the call graph (a structural guess, not a finding). " : d.node.is_downstream_affected && !d.node.is_alerting ? "Calls a service that is alerting; nothing is measured on it. " : ""}{d.node.health_reason}</p>
          <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
            <Spark service={d.node.id} color={d.kind === "failing" ? C.crit : d.kind === "degraded" ? C.warn : d.kind === "healthy" ? C.ok : C.axis} />
            <span className="num text-[14px] font-semibold">{d.latency != null ? `${fmtNum(d.latency, d.latency < 10 ? 1 : 0)} ms` : <span className="font-normal text-dim">no data</span>}</span>
            <span className="text-[13px] text-dim">{d.node.callees.length} {d.node.callees.length === 1 ? "dependency" : "dependencies"}</span>
            <span className="flex gap-2">
              <button type="button" onClick={() => onOpen(d.node.id)} className="btn btn-secondary btn-sm"><PanelRightOpen className="size-3.5" />Details</button>
              <Link href={`/services/${d.node.id}`} className="btn btn-primary btn-sm">Service page<ArrowRight className="size-3.5" /></Link>
            </span>
          </div>
        </div>
      )}
    </section>
  );
}
