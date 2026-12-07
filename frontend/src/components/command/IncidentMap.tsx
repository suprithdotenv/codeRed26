"use client";
import Link from "next/link";
import { TriangleAlert } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { orderLayers } from "@/lib/graph";
import type { ServiceNode, Topology } from "@/lib/types";
import { cn } from "@/lib/utils";
import { LAYER_INFO, layerOf, type Layer } from "./serviceMeta";
import { ServiceIcon } from "./ServiceIcon";

export type Role = "origin" | "affected";
const CARD_H = 68, BAND_H = 118, GAP = 44, TOP = 8;
const LAYERS: Layer[] = ["entry", "application", "supporting"];
const ROW_H = 76;

const HEALTH_WORD: Record<string, string> = { healthy: "Healthy", degraded: "Degraded", failing: "Failing", unknown: "No data" };
const HEALTH_TEXT: Record<string, string> = { healthy: "text-ok", degraded: "text-warn", failing: "text-crit", unknown: "text-dim" };
const HEALTH_DOT: Record<string, string> = { healthy: "bg-[#22b573]", degraded: "bg-[#f59e0b]", failing: "bg-crit", unknown: "bg-line-strong" };

export const shortName = (s: ServiceNode) => (s.id === "loadgenerator" ? "Load generator" : s.label);

/** The system as three layers, using only the dependencies the API declares. Colour comes from the selected incident:
 *  red = where it started (suspected), amber = services with its alerts or listed as affected, red line = a dependency with alerts on both ends. */
export function IncidentMap({ topology, observed, roles, hrefFor }: { topology: Topology; observed?: Record<string, boolean>; roles: Record<string, Role>; hrefFor: (id: string) => string }) {
  const wrap = useRef<HTMLDivElement>(null);
  const [W, setW] = useState(960);
  const [hover, setHover] = useState<string | null>(null);
  useEffect(() => {
    const el = wrap.current; if (!el) return;
    const ro = new ResizeObserver(() => setW(Math.max(320, el.clientWidth))); ro.observe(el); setW(Math.max(320, el.clientWidth));
    return () => ro.disconnect();
  }, []);

  const byId = useMemo(() => Object.fromEntries(topology.nodes.map((n) => [n.id, n])), [topology]);
  const order = useMemo(() => orderLayers(topology, layerOf), [topology]);
  const narrow = W < 900;
  const supRows = narrow && (order.supporting?.length ?? 0) > 4 ? 2 : 1;
  const bandH = (l: Layer) => BAND_H + (l === "supporting" ? (supRows - 1) * ROW_H : 0);
  const bandY = (i: number) => TOP + LAYERS.slice(0, i).reduce((a, l) => a + bandH(l) + GAP, 0);
  const pos = useMemo(() => {
    const perRow = (l: Layer) => (l === "supporting" ? Math.ceil((order[l]?.length ?? 0) / supRows) : order[l]?.length ?? 0);
    const widest = Math.max(...LAYERS.map(perRow), 1);
    const pad = 16; const step = (W - pad * 2) / widest;
    const cw = Math.max(112, Math.min(176, step - 10));
    const p: Record<string, { x: number; y: number }> = {};
    LAYERS.forEach((l, li) => {
      const ids = order[l] ?? [];
      const rows = l === "supporting" ? supRows : 1; const n = perRow(l);
      const st = Math.min(l === "supporting" ? step : Math.min(step * 1.5, 230), n > 1 ? (W - pad * 2 - cw) / (n - 1) : 9999);
      ids.forEach((id, i) => { const r = Math.floor(i / n), c = i % n; const inRow = Math.min(n, ids.length - r * n);
        p[id] = { x: W / 2 + (c - (inRow - 1) / 2) * st, y: bandY(li) + BAND_H / 2 + 12 + r * ROW_H - ((rows - 1) * 0) }; });
    });
    for (const id of order.entry ?? []) { const cs = topology.edges.filter((e) => e.source === id).map((e) => p[e.target]?.x).filter((x) => x !== undefined); if (cs.length) p[id].x = cs.reduce((a, b) => a + b, 0) / cs.length; }
    return { p, cw };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [order, W, topology, supRows]);

  const H = bandY(2) + bandH("supporting") + 8;
  const near = hover ? new Set([hover, ...topology.edges.filter((e) => e.source === hover || e.target === hover).flatMap((e) => [e.source, e.target])]) : null;

  const edges = topology.edges.map((e) => {
    const a = pos.p[e.source], b = pos.p[e.target]; if (!a || !b) return null;
    const alerted = !!roles[e.source] && !!roles[e.target];
    const seen = observed?.[`${e.source}->${e.target}`];
    const sameRow = Math.abs(a.y - b.y) < 4;
    let d: string; let tip: { x: number; y: number; ang: number };
    if (sameRow) { const y0 = a.y - CARD_H / 2; const lift = 34 + Math.min(40, Math.abs(a.x - b.x) / 6); d = `M${a.x},${y0} C${a.x},${y0 - lift} ${b.x},${y0 - lift} ${b.x},${y0 - 2}`; tip = { x: b.x, y: y0, ang: 90 }; }
    else { const down = b.y > a.y; const y1 = a.y + (down ? CARD_H / 2 : -CARD_H / 2), y2 = b.y + (down ? -CARD_H / 2 : CARD_H / 2) - (down ? 3 : -3); const m = (y1 + y2) / 2; d = `M${a.x},${y1} C${a.x},${m} ${b.x},${m} ${b.x},${y2}`; tip = { x: b.x, y: y2 + (down ? 3 : -3), ang: down ? 90 : -90 }; }
    const touch = !!hover && (e.source === hover || e.target === hover);
    return { key: `${e.source}>${e.target}`, d, tip, alerted, dotted: seen === false, dim: !!hover && !touch };
  });

  const card = (id: string) => {
    const n = byId[id]; const p = pos.p[id]; if (!n || !p) return null;
    const role = roles[id];
    const word = role === "origin" ? "Failing" : role === "affected" ? "Affected" : HEALTH_WORD[n.health];
    const tone = role === "origin" ? "text-crit" : role === "affected" ? "text-warn" : HEALTH_TEXT[n.health];
    const dot = role === "origin" ? "bg-crit" : role === "affected" ? "bg-[#f59e0b]" : HEALTH_DOT[n.health];
    return (
      <Link key={id} href={hrefFor(id)} aria-label={`${shortName(n)}: ${word}. Open service details`} onMouseEnter={() => setHover(id)} onMouseLeave={() => setHover(null)} onFocus={() => setHover(id)} onBlur={() => setHover(null)}
        data-role={role ?? "none"} data-health={n.health}
        style={{ left: p.x - pos.cw / 2, top: p.y - CARD_H / 2, width: pos.cw, height: CARD_H }}
        className={cn("absolute flex items-center gap-2 rounded-2xl border px-2.5 transition-[opacity,box-shadow,transform] duration-150 hover:-translate-y-0.5 hover:shadow-lift",
          role === "origin" ? "border-[#f1a0a0] bg-[#fff3f3] shadow-[0_0_0_5px_rgba(239,68,68,0.10),0_10px_24px_-10px_rgba(239,68,68,0.5)]" : role === "affected" ? "border-[#efcb86] bg-[#fffaf0]" : "border-[#e3dff5] bg-white shadow-card",
          near && !near.has(id) && "opacity-40")}>
        <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-white/80 text-accent ring-1 ring-black/5"><ServiceIcon node={n} className={cn("size-[17px]", role === "origin" && "text-crit")} strokeWidth={1.9} /></span>
        <span className="min-w-0 flex-1 leading-tight">
          <span className="block text-[13.5px] font-semibold leading-[1.15] text-fg">{shortName(n)}</span>
          <span className={cn("mt-0.5 flex items-center gap-1.5 text-[12px] font-medium", tone)}><span className={cn("size-2 rounded-full", dot)} />{word}</span>
        </span>
        {(role || n.health === "failing") && <TriangleAlert className={cn("size-4 shrink-0", role === "affected" ? "text-[#f59e0b]" : "text-crit")} strokeWidth={2.3} aria-hidden />}
      </Link>
    );
  };

  return (
    <div ref={wrap} className="relative w-full" style={{ height: H }}>
      {LAYERS.map((l, i) => (
        <div key={l} className="absolute inset-x-0 rounded-2xl bg-[#f6f4fd]" style={{ top: bandY(i), height: bandH(l) }}>
          <div className="absolute left-4 top-2.5 text-[12px] font-semibold text-muted">{LAYER_INFO[l].title}<span className="ml-2 hidden font-normal text-dim lg:inline">{LAYER_INFO[l].hint}</span></div>
        </div>
      ))}
      <svg className="pointer-events-none absolute inset-0" width={W} height={H} aria-hidden>
        <defs>
          {[["n", "#a39ecf"], ["r", "#ef4444"]].map(([k, c]) => <marker key={k} id={`ah-${k}`} viewBox="0 0 10 10" refX="8" refY="5" markerWidth="8" markerHeight="8" orient="auto"><path d="M0,1 L9,5 L0,9z" fill={c} /></marker>)}
        </defs>
        {edges.filter((e) => e && !e.alerted).map((e) => e && <path key={e.key} d={e.d} fill="none" stroke="#a39ecf" strokeWidth={1.5} strokeDasharray={e.dotted ? "2 5" : undefined} markerEnd="url(#ah-n)" opacity={e.dim ? 0.15 : e.dotted ? 0.55 : 0.9} data-edge="neutral" />)}
        {edges.filter((e) => e && e.alerted).map((e) => e && <path key={e.key} d={e.d} fill="none" stroke="#ef4444" strokeWidth={2.6} markerEnd="url(#ah-r)" opacity={e.dim ? 0.3 : 1} data-edge="incident" />)}
      </svg>
      {Object.keys(pos.p).map(card)}
    </div>
  );
}
