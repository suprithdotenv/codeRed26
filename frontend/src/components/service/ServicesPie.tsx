"use client";
import { useMemo, useState, type KeyboardEvent } from "react";
import type { ServiceNode } from "@/lib/types";
import { C } from "@/lib/palette";
import { fmtNum } from "@/lib/utils";

/** How a service is drawn. The suspected origin is its own kind so it can never be mistaken for an ordinary failing slice. */
export type SliceKind = "origin" | "affected" | "degraded" | "healthy" | "unknown";
export function sliceKind(n: ServiceNode): SliceKind {
  if (n.is_suspected_origin) return "origin";
  if (n.health === "failing" || n.is_downstream_affected) return "affected";
  if (n.health === "degraded") return "degraded";
  if (n.health === "healthy") return "healthy";
  return "unknown";
}
export const KIND_WORD: Record<SliceKind, string> = { origin: "Failing · likely origin", affected: "Failing / affected", degraded: "Degraded", healthy: "Healthy", unknown: "No telemetry" };

/** Face (light, dark end of the gradient), side wall and ink for labels. The origin is flat: one face colour, no sheen. */
const LOOK: Record<SliceKind, { top: [string, string]; wall: string; end: string; ink: string; lead: string }> = {
  origin: { top: [C.crit, C.crit], wall: C.critDeep, end: "#7f1717", ink: C.crit, lead: C.crit },
  affected: { top: ["#f0c3cc", "#dc97a5"], wall: "#a8566a", end: "#8f4658", ink: "#9b2340", lead: "#d495a3" },
  degraded: { top: ["#fbe2b0", "#f2c777"], wall: "#c68a2b", end: "#a87220", ink: C.warnInk, lead: "#e6b25a" },
  healthy: { top: ["#d4f8e2", "#a9ecc6"], wall: "#2ec891", end: "#22a676", ink: C.okInk, lead: "#8fdcb5" },
  unknown: { top: ["#eef2f3", "#d9e1e3"], wall: "#aebbbe", end: "#97a6aa", ink: "#54686e", lead: "#bcc8cb" },
};
const ORDER: SliceKind[] = ["origin", "affected", "degraded", "unknown", "healthy"];

const W = 960, CX = 480, CY = 262, R = 196, RI = 106, K = 0.52, DEPTH = 40;
const VB_TOP = Math.round(CY - R * K - 74), VB_H = Math.round(2 * R * K + DEPTH + 160);
const TAU = Math.PI * 2;
const pt = (a: number, rad: number, dy = 0, ox = 0, oy = 0) => [CX + ox + rad * Math.cos(a), CY + oy + rad * K * Math.sin(a) + dy] as const;
const P = (p: readonly [number, number]) => `${p[0].toFixed(2)},${p[1].toFixed(2)}`;

function topFace(a0: number, a1: number, ox = 0, oy = 0) {
  const large = a1 - a0 > Math.PI ? 1 : 0;
  return `M${P(pt(a0, R, 0, ox, oy))} A${R},${R * K} 0 ${large} 1 ${P(pt(a1, R, 0, ox, oy))} L${P(pt(a1, RI, 0, ox, oy))} A${RI},${RI * K} 0 ${large} 0 ${P(pt(a0, RI, 0, ox, oy))} Z`;
}
/** A curved wall between angles s and e (s < e, span <= PI) on one radius, from the top face down by DEPTH. */
function wall(s: number, e: number, rad: number, ox = 0, oy = 0) {
  return `M${P(pt(s, rad, 0, ox, oy))} A${rad},${rad * K} 0 0 1 ${P(pt(e, rad, 0, ox, oy))} L${P(pt(e, rad, DEPTH, ox, oy))} A${rad},${rad * K} 0 0 0 ${P(pt(s, rad, DEPTH, ox, oy))} Z`;
}
function endWall(a: number, ox = 0, oy = 0) {
  return `M${P(pt(a, R, 0, ox, oy))} L${P(pt(a, R, DEPTH, ox, oy))} L${P(pt(a, RI, DEPTH, ox, oy))} L${P(pt(a, RI, 0, ox, oy))} Z`;
}
/** Parts of [a0, a1] that face the viewer: the front of the outer wall (sin > 0) and the back of the inner wall (sin < 0), seen through the hole. */
function clip(a0: number, a1: number, ranges: [number, number][]) {
  const out: [number, number][] = [];
  for (const [lo, hi] of ranges) { const s = Math.max(a0, lo), e = Math.min(a1, hi); if (e - s > 1e-4) out.push([s, e]); }
  return out;
}
const FRONT: [number, number][] = [[0, Math.PI], [TAU, TAU + Math.PI]];
const BACK: [number, number][] = [[-Math.PI / 2, 0], [Math.PI, TAU]];

export interface PieDatum { node: ServiceNode; kind: SliceKind; latency: number | null; label: string }

/** The Services pie: one equal slice per service, grouped by state, as a lifted 3D ring.
 *  Slice size is a count (one service each), never a metric. Visible slices take no pointer events: a fixed, invisible hit layer
 *  on top owns hover and click, so lifting a slice cannot move it out from under the cursor and make the hover flicker. */
export function ServicesPie({ data, selected, onSelect, compact, centerFallback }: {
  data: PieDatum[]; selected: string | null; onSelect: (id: string) => void; compact?: boolean; centerFallback: { kicker: string; title: string; sub?: string };
}) {
  const [hover, setHover] = useState<string | null>(null);
  const slices = useMemo(() => {
    const sorted = [...data].sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind) || a.label.localeCompare(b.label));
    const n = sorted.length; const step = n ? TAU / n : 0; const start = -Math.PI / 2;
    return sorted.map((d, i) => { const a0 = start + i * step, a1 = a0 + step, m = (a0 + a1) / 2; return { ...d, a0, a1, m }; });
  }, [data]);
  const focus = hover ?? selected;
  const lift = (id: string, kind: SliceKind) => (id === focus ? 18 : kind === "origin" ? 10 : 0);
  const off = (m: number, d: number) => ({ ox: Math.cos(m) * d, oy: Math.sin(m) * d * K - (d ? 5 : 0) });

  // Callout labels: a short radial leader, then a horizontal run to a column on each side. Overlaps on one side are pushed apart.
  const labels = useMemo(() => {
    const raw = slices.map((s) => { const right = Math.cos(s.m) >= 0; const [ex, ey] = pt(s.m, R + 34, s.m > 0 && s.m < Math.PI ? DEPTH * 0.6 : 0); return { id: s.node.id, right, ex, ey, y: ey }; });
    for (const side of [true, false]) {
      const col = raw.filter((l) => l.right === side).sort((a, b) => a.y - b.y);
      for (let i = 1; i < col.length; i++) if (col[i].y - col[i - 1].y < 40) col[i].y = col[i - 1].y + 40;
      const over = col.length ? col[col.length - 1].y - (VB_TOP + VB_H - 28) : 0;
      if (over > 0) col.forEach((l) => (l.y = Math.max(VB_TOP + 24, l.y - over)));
    }
    return Object.fromEntries(raw.map((l) => [l.id, l]));
  }, [slices]);

  const cur = slices.find((s) => s.node.id === focus);
  const key = (e: KeyboardEvent, id: string) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onSelect(id); } };
  const vb = compact ? `${CX - R - 24} ${CY - R * K - 40} ${2 * R + 48} ${2 * R * K + DEPTH + 70}` : `0 ${VB_TOP} ${W} ${VB_H}`;

  const drawSlice = (s: (typeof slices)[number], parts: "back" | "front" | "all") => {
    const L = LOOK[s.kind]; const d = lift(s.node.id, s.kind); const { ox, oy } = off(s.m, d); const flat = s.kind === "origin";
    const lifted = d > 0;
    return (
      <g key={`${s.node.id}-${parts}`} className="pie-slice" pointerEvents="none" data-slice={s.node.id} data-kind={s.kind}>
        {(parts === "back" || parts === "all") && clip(s.a0, s.a1, BACK).map(([a, b], i) => <path key={`iw${i}`} d={wall(a, b, RI, ox, oy)} fill={L.wall} opacity={0.92} />)}
        {(parts === "front" || parts === "all") && (
          <>
            {lifted && <><path d={endWall(s.a0, ox, oy)} fill={L.end} /><path d={endWall(s.a1, ox, oy)} fill={L.end} /></>}
            {clip(s.a0, s.a1, FRONT).map(([a, b], i) => <path key={`ow${i}`} d={wall(a, b, R, ox, oy)} fill={L.wall} stroke="#fff" strokeWidth={1} strokeOpacity={0.6} />)}
            <path d={topFace(s.a0, s.a1, ox, oy)} fill={flat ? L.top[0] : `url(#pie-g-${s.kind})`} stroke="#fff" strokeWidth={2} strokeLinejoin="round" />
            {!flat && <path d={topFace(s.a0, s.a1, ox, oy)} fill="url(#pie-sheen)" />}
          </>
        )}
      </g>
    );
  };
  const flatOnes = slices.filter((s) => lift(s.node.id, s.kind) === 0);
  const liftedOnes = slices.filter((s) => lift(s.node.id, s.kind) > 0).sort((a, b) => Math.sin(a.m) - Math.sin(b.m));

  return (
    <svg viewBox={vb} className="h-auto w-full select-none" role="group" aria-label="Services pie: one slice per service, coloured by state">
      <defs>
        {(Object.keys(LOOK) as SliceKind[]).filter((k) => k !== "origin").map((k) => (
          <linearGradient key={k} id={`pie-g-${k}`} x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stopColor={LOOK[k].top[0]} /><stop offset="100%" stopColor={LOOK[k].top[1]} /></linearGradient>))}
        <linearGradient id="pie-sheen" x1="0" y1="0" x2="0.6" y2="1"><stop offset="0%" stopColor="#fff" stopOpacity={0.55} /><stop offset="45%" stopColor="#fff" stopOpacity={0.08} /><stop offset="100%" stopColor="#fff" stopOpacity={0} /></linearGradient>
        <radialGradient id="pie-floor" cx="0.5" cy="0.4" r="0.7"><stop offset="0%" stopColor="#f6f8f9" /><stop offset="100%" stopColor="#d7dfe2" /></radialGradient>
        <filter id="pie-shadow" x="-20%" y="-40%" width="140%" height="180%"><feGaussianBlur stdDeviation="14" /></filter>
      </defs>

      <ellipse cx={CX} cy={CY + DEPTH + 16} rx={R + 10} ry={(R + 10) * K} fill="#083844" opacity={0.1} filter="url(#pie-shadow)" />
      <ellipse cx={CX} cy={CY + DEPTH} rx={RI} ry={RI * K} fill="url(#pie-floor)" />
      {flatOnes.map((s) => drawSlice(s, "back"))}
      {flatOnes.map((s) => drawSlice(s, "front"))}
      {liftedOnes.map((s) => drawSlice(s, "all"))}

      {/* centre: the focused service, else the summary */}
      <g pointerEvents="none" textAnchor="middle">
        <text x={CX} y={CY - 14} fontSize={11.5} fontFamily="var(--font-mono)" letterSpacing="0.06em" fill="#54686e">{(cur ? KIND_WORD[cur.kind] : centerFallback.kicker).toUpperCase()}</text>
        <text x={CX} y={CY + 9} fontSize={19} fontWeight={700} fill={C.ink}>{cur ? cur.label : centerFallback.title}</text>
        <text x={CX} y={CY + 28} fontSize={13} fontFamily="var(--font-mono)" fill={cur ? LOOK[cur.kind].ink : "#54686e"}>{cur ? (cur.latency != null ? `${fmtNum(cur.latency, cur.latency < 10 ? 1 : 0)} ms p95` : "latency: no data") : centerFallback.sub ?? ""}</text>
      </g>

      {!compact && slices.map((s) => {
        const l = labels[s.node.id]; const L = LOOK[s.kind]; const d = lift(s.node.id, s.kind); const { ox, oy } = off(s.m, d);
        const [sx, sy] = pt(s.m, (R + RI) / 2, 0, ox, oy);
        const colX = l.right ? CX + R + 118 : CX - R - 118;
        const on = s.node.id === focus;
        return (
          <g key={`lab-${s.node.id}`} pointerEvents="none" opacity={focus && !on ? 0.55 : 1} data-label={s.node.id}>
            <path d={`M${sx.toFixed(1)},${sy.toFixed(1)} L${l.ex.toFixed(1)},${l.y.toFixed(1)} L${colX},${l.y.toFixed(1)}`} fill="none" stroke={s.kind === "origin" ? C.crit : L.lead} strokeWidth={on || s.kind === "origin" ? 1.6 : 1.1} />
            <circle cx={sx} cy={sy} r={3} fill={s.kind === "origin" ? C.crit : L.ink} />
            <text x={colX + (l.right ? 4 : -4)} y={l.y - 5} textAnchor={l.right ? "start" : "end"} fontSize={14} fontWeight={650} fill={s.kind === "origin" ? C.crit : C.ink}>{s.label}</text>
            <text x={colX + (l.right ? 4 : -4)} y={l.y + 13} textAnchor={l.right ? "start" : "end"} fontSize={12.5} fontFamily="var(--font-mono)" fill={L.ink}>{s.latency != null ? `${fmtNum(s.latency, s.latency < 10 ? 1 : 0)} ms` : "no data"}</text>
          </g>
        );
      })}

      {/* the fixed hit layer: drawn at the resting geometry, never lifted. Walls go first and every top face after them,
          because a front wall hangs over the top face of the slice beside it; the face must win there. */}
      <g aria-hidden>
        {slices.map((s) => {
          const d = clip(s.a0, s.a1, FRONT).map(([a, b]) => wall(a, b, R)).join(" ");
          return d ? <path key={`hitw-${s.node.id}`} d={d} fill="transparent" pointerEvents="all" className="cursor-pointer" data-hit-wall={s.node.id}
            onMouseEnter={() => setHover(s.node.id)} onMouseLeave={() => setHover(null)} onClick={() => onSelect(s.node.id)} /> : null;
        })}
      </g>
      <g>
        {slices.map((s) => (
          <path key={`hit-${s.node.id}`} d={topFace(s.a0, s.a1)} fill="transparent" pointerEvents="all"
            role="button" tabIndex={0} aria-label={`${s.label}: ${KIND_WORD[s.kind]}${s.latency != null ? `, ${fmtNum(s.latency, 0)} ms p95` : ""}`} aria-pressed={selected === s.node.id}
            className="cursor-pointer outline-none focus-visible:stroke-[#0e7570] focus-visible:stroke-[3]" data-hit={s.node.id}
            onMouseEnter={() => setHover(s.node.id)} onMouseLeave={() => setHover(null)} onFocus={() => setHover(s.node.id)} onBlur={() => setHover(null)}
            onClick={() => onSelect(s.node.id)} onKeyDown={(e) => key(e, s.node.id)} />
        ))}
      </g>
    </svg>
  );
}
