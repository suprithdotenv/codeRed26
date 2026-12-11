"use client";
import Link from "next/link";
import { ArrowRight, Loader2, Maximize2, Minus, Plus, TriangleAlert } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { HN, layoutHorizontal, type MapRoles } from "@/lib/graph";
import type { ServiceNode, Topology, TopologyEdgeCheck } from "@/lib/types";
import { cn, fmtNum } from "@/lib/utils";
import { ServiceIcon } from "./ServiceIcon";

export type MapRole = "origin" | "affected";
const HEALTH_WORD: Record<string, string> = { healthy: "Healthy", degraded: "Degraded", failing: "Failing", unknown: "No data" };
const HEALTH_TEXT: Record<string, string> = { healthy: "text-ok", degraded: "text-warn", failing: "text-crit", unknown: "text-dim" };
const HEALTH_DOT: Record<string, string> = { healthy: "bg-[#22b573]", degraded: "bg-[#f59e0b]", failing: "bg-crit", unknown: "bg-line-strong" };
const label = (n: ServiceNode) => (n.id === "loadgenerator" ? "Load generator" : n.label);
const MAX = 2, READABLE = 0.5;   // below READABLE a 13 px label is unreadable, so a narrow screen starts there and the user pans

/** Spread several edges meeting one side of a node along that side so arrows stay distinguishable. */
const port = (y: number, i: number, n: number) => y + (n > 1 ? (i - (n - 1) / 2) * Math.min(12, (HN.H * 0.62) / (n - 1)) : 0);

/** The system's request dependencies, left to right: a service calls the services to its right, and each arrow points at the service being called.
 *  Nodes and edges come from the topology API. Positions depend only on that structure (layoutHorizontal), so polling can recolour and relabel
 *  nodes but never move them. Zoom and pan are the user's own and are never changed by a refresh. Roles (origin / affected) are passed in by the
 *  caller and are drawn only when the caller has a completed investigation. */
export function DependencyMap({ topology, roles, hrefFor, observed, flowing, investigated = false, attention = [], focus = null, height, confirmedOrigin = null, impact = null }: {
  topology: Topology; roles: Record<string, MapRole>; hrefFor: (id: string) => string; observed?: Record<string, boolean>; flowing: boolean; investigated?: boolean;
  /** Services with an alert of their own, in an incident nobody has investigated: their nodes pulse. This marks "needs investigation", never a cause. Style only, never geometry. */
  attention?: string[];
  /** PREDICTED reach of an injected fault, from the call graph (callers of the faulted service, outward). Drawn as a dashed amber outline and edge,
   *  never as health: a service turns Degraded only when it raises an alert of its own. `reached` maps a service to the callee it was reached through. */
  impact?: { source: string; reached: Record<string, string> } | null;
  /** A service the engineer picked elsewhere on the page: its node is ringed. Style only. */
  focus?: string | null;
  /** Overrides the default height (px). Changing it re-fits the graph but never rearranges it. */
  height?: number;
  /** The service an ENGINEER confirmed as the root cause. Without it an origin is only ever a suspicion. */
  confirmedOrigin?: string | null;
}) {
  const [hover, setHover] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [view, setView] = useState<{ k: number; x: number; y: number } | null>(null); // null = fitted
  const drag = useRef<{ px: number; py: number; x: number; y: number } | null>(null);

  // The signature of the STRUCTURE (ids and edges). A health update gives a new `topology` object with the same signature, so geometry is not recomputed.
  const signature = useMemo(() => topology.nodes.map((n) => n.id).sort().join(",") + "|" + topology.edges.map((e) => `${e.source}>${e.target}`).sort().join(","), [topology]);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on the structure signature on purpose: `topology` changes identity on every health update
  const lay = useMemo(() => layoutHorizontal(topology), [signature]);
  const byId = useMemo(() => Object.fromEntries(topology.nodes.map((n) => [n.id, n])), [topology]);
  const edges = useMemo(() => {
    const out: Record<string, string[]> = {}, inn: Record<string, string[]> = {};
    for (const e of topology.edges) { (out[e.source] ??= []).push(e.target); (inn[e.target] ??= []).push(e.source); }
    const yOf = (id: string) => lay.pos[id]?.y ?? 0;
    for (const k of Object.keys(out)) out[k].sort((a, b) => yOf(a) - yOf(b));
    for (const k of Object.keys(inn)) inn[k].sort((a, b) => yOf(a) - yOf(b));
    return topology.edges.map((e) => {
      const a = lay.pos[e.source], b = lay.pos[e.target];
      if (!a || !b) return null;
      const x1 = a.x + HN.W / 2, x2 = b.x - HN.W / 2 - 3;
      const y1 = port(a.y, out[e.source].indexOf(e.target), out[e.source].length), y2 = port(b.y, inn[e.target].indexOf(e.source), inn[e.target].length);
      const m = (x1 + x2) / 2;
      return { key: `${e.source}>${e.target}`, source: e.source, target: e.target, d: `M${x1},${y1} C${m},${y1} ${m},${y2} ${x2},${y2}` };
    }).filter((x): x is NonNullable<typeof x> => !!x);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- geometry depends on structure only
  }, [signature, lay]);

  useLayoutEffect(() => {
    const el = box.current; if (!el) return;
    const read = () => setSize((p) => (p.w === el.clientWidth && p.h === el.clientHeight ? p : { w: el.clientWidth, h: el.clientHeight }));
    read();
    const ro = new ResizeObserver(read); ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const fit = useMemo(() => {
    if (!size.w || !size.h) return { k: 1, x: 0, y: 0 };
    const k = Math.min(1, (size.w - 8) / lay.width, (size.h - 8) / lay.height);
    return { k, x: (size.w - lay.width * k) / 2, y: (size.h - lay.height * k) / 2 };
  }, [size, lay]);
  // On a narrow screen a fully fitted graph would be tiny: start at a readable zoom (centred vertically, starting at the left) and let Fit show everything.
  const start = useMemo(() => (fit.k >= READABLE ? fit : { k: READABLE, x: 8, y: (size.h - lay.height * READABLE) / 2 }), [fit, size.h, lay.height]);
  const v = view ?? start;
  const MIN = Math.min(0.4, fit.k);
  const zoomBy = useCallback((f: number, cx?: number, cy?: number) => {
    setView((p) => {
      const cur = p ?? start; const k = Math.min(MAX, Math.max(MIN, cur.k * f));
      const ox = cx ?? size.w / 2, oy = cy ?? size.h / 2;
      return { k, x: ox - ((ox - cur.x) / cur.k) * k, y: oy - ((oy - cur.y) / cur.k) * k };
    });
  }, [start, size, MIN]);
  useEffect(() => {
    const el = box.current; if (!el) return;
    // Zoom with Ctrl/⌘ + wheel only, so a plain scroll still scrolls the page.
    const wheel = (e: WheelEvent) => { if (!e.ctrlKey && !e.metaKey) return; e.preventDefault(); const r = el.getBoundingClientRect(); zoomBy(e.deltaY < 0 ? 1.12 : 1 / 1.12, e.clientX - r.left, e.clientY - r.top); };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  }, [zoomBy]);

  const onDown = (e: React.PointerEvent) => { if ((e.target as HTMLElement).closest("[data-testid=dep-node]")) return; drag.current = { px: e.clientX, py: e.clientY, x: v.x, y: v.y }; (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId); };
  const onMove = (e: React.PointerEvent) => { const d = drag.current; if (d) setView({ k: v.k, x: d.x + e.clientX - d.px, y: d.y + e.clientY - d.py }); };
  const onUp = () => { drag.current = null; };
  const onKey = (e: React.KeyboardEvent) => {
    const step = 40;
    if (e.key === "+" || e.key === "=") zoomBy(1.2); else if (e.key === "-") zoomBy(1 / 1.2); else if (e.key === "0") setView(fit);
    else if (e.key.startsWith("Arrow")) { e.preventDefault(); setView({ k: v.k, x: v.x + (e.key === "ArrowLeft" ? step : e.key === "ArrowRight" ? -step : 0), y: v.y + (e.key === "ArrowUp" ? step : e.key === "ArrowDown" ? -step : 0) }); }
  };

  // A red arrow is a call from a service Gemini named as AFFECTED to a service it marked as origin or affected: that caller depends on the failing callee,
  // so the failure runs against the arrow. The origin's own outgoing calls are not red, and no other edge is coloured automatically.
  const hot = (s: string, t: string) => roles[s] === "affected" && !!roles[t];
  const near = hover ? new Set([hover, ...topology.edges.filter((e) => e.source === hover || e.target === hover).flatMap((e) => [e.source, e.target])]) : null;
  const btn = "grid size-8 place-items-center rounded-lg border border-line bg-white text-muted hover:text-fg hover:shadow-card";

  return (
    <div className="relative">
      <div ref={box} role="application" tabIndex={0} onKeyDown={onKey} onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp}
        aria-label="Service dependency map. Drag to pan, Ctrl and wheel to zoom, plus and minus keys to zoom, 0 to fit." data-testid="dep-map" data-zoom={v.k.toFixed(2)}
        style={height ? { height } : undefined}
        className={cn("relative cursor-grab touch-none overflow-hidden rounded-xl border border-line bg-[#f6f9f9] active:cursor-grabbing", !height && "h-[420px] sm:h-[460px]")}>
        <div className="absolute left-0 top-0 origin-top-left" style={{ width: lay.width, height: lay.height, transform: `translate(${v.x}px, ${v.y}px) scale(${v.k})` }} data-testid="dep-canvas">
          <svg className="absolute inset-0" width={lay.width} height={lay.height} aria-hidden>
            <defs>
              {[["n", "#8fa9ae"], ["r", "#ef4444"], ["a", "#0e7570"]].map(([k, c]) => <marker key={k} id={`dm-${k}`} viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0,1 L9,5 L0,9z" fill={c} /></marker>)}
            </defs>
            {edges.map((e) => {
              const imp = !!impact && impact.reached[e.source] === e.target;
              const isHot = hot(e.source, e.target), touch = !!hover && (e.source === hover || e.target === hover), seen = observed?.[`${e.source}->${e.target}`];
              const c = isHot ? "#ef4444" : imp ? "#d97706" : touch ? "#0e7570" : "#8fa9ae";
              return (
                <path key={e.key} d={e.d} fill="none" stroke={c} strokeWidth={isHot ? 2.6 : imp ? 2.4 : touch ? 2 : 1.4} markerEnd={`url(#dm-${isHot ? "r" : touch ? "a" : "n"})`}
                  strokeDasharray={imp ? "6 4" : !isHot && seen === false ? "2 5" : undefined} opacity={hover && !touch ? 0.12 : isHot ? 1 : 0.85}
                  className={cn(isHot && flowing && "dep-flow-rev")} data-testid="dep-edge" data-edge={e.key} data-hot={isHot} data-observed={seen === undefined ? "unknown" : String(seen)}>
                  <title>{`${label(byId[e.source])} calls ${label(byId[e.target])}`}</title>
                </path>
              );
            })}
          </svg>
          {topology.nodes.map((n) => {
            const p = lay.pos[n.id]; if (!p) return null;
            const role = roles[n.id];
            // Amber is for services Gemini named as affected, and, once an investigation has been accepted, for any service whose live health is degraded.
            const amber = role === "affected" || (investigated && !role && n.health === "degraded");
            const needs = attention.includes(n.id) && !role;
            // Four separate ideas, never merged: the health word and dot are what telemetry shows; "Suspected origin" / "Confirmed root cause" are
            // the investigation's finding; "Affected" is a named consequence; "Investigate" (below) is only a prompt that nobody has looked yet.
            const confirmed = role === "origin" && confirmedOrigin === n.id;
            // observed (the service has its own alert) vs inferred (Gemini named it from the call graph; nothing was measured on it)
            const finding = confirmed ? "Confirmed root cause" : role === "origin" ? "Suspected origin" : role === "affected" ? (n.is_alerting ? "Affected (observed)" : "Affected (inferred)") : null;
            const word = finding ? `${HEALTH_WORD[n.health]} · ${finding}` : HEALTH_WORD[n.health];
            const tone = role === "origin" ? "text-crit" : amber ? "text-warn" : HEALTH_TEXT[n.health];
            const dot = HEALTH_DOT[n.health];
            return (
              <Link key={n.id} href={hrefFor(n.id)} data-testid="dep-node" data-service={n.id} data-health={n.health} data-role={role ?? "none"} data-amber={amber} data-attention={needs} data-impact={impact?.source === n.id ? "source" : impact && n.id in impact.reached ? "reached" : "none"} data-focus={focus === n.id}
                aria-label={`${label(n)}: ${word}. Open service details`} draggable={false}
                onMouseEnter={() => setHover(n.id)} onMouseLeave={() => setHover(null)} onFocus={() => setHover(n.id)} onBlur={() => setHover(null)}
                style={{ left: p.x - HN.W / 2, top: p.y - HN.H / 2, width: HN.W, height: HN.H }}
                className={cn("absolute flex items-center gap-2 rounded-xl border px-2.5 transition-[opacity,box-shadow,border-color] duration-150 hover:shadow-lift",
                  role === "origin" ? "border-crit bg-[#ffe9e9] shadow-[0_0_0_4px_rgba(239,68,68,0.16)]" : needs ? (n.health === "failing" ? "border-crit" : "border-[#e8b45c]") : amber ? "border-[#e8b45c] bg-[#fff4de]" : "border-[#dbe5e7] bg-white shadow-card",
                  near && !near.has(n.id) && "opacity-35")}>
                <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-white/80 text-accent ring-1 ring-black/5"><ServiceIcon node={n} className={cn("size-[17px]", role === "origin" && "text-crit")} strokeWidth={1.9} /></span>
                <span className="min-w-0 flex-1 leading-tight">
                  <span className="block truncate text-[13px] font-semibold text-fg">{label(n)}</span>
                  <span className={cn("mt-0.5 flex items-center gap-1.5 text-[11.5px] font-medium", tone)}><span className={cn("size-2 shrink-0 rounded-full", dot)} />{word}</span>
                </span>
                {impact?.source === n.id && <span className="absolute -top-2.5 left-2 rounded-full bg-[#1f2937] px-2 py-px text-[10px] font-semibold uppercase tracking-wide text-white" data-testid="dep-fault-source" title="A fault was injected into this service.">Fault source</span>}
            {impact && n.id in impact.reached && <span className="absolute -top-2.5 left-2 rounded-full border border-[#d97706] bg-white px-2 py-px text-[10px] font-semibold uppercase tracking-wide text-[#b45309]" data-testid="dep-impact-tag" title="Predicted from the call graph: this service calls the faulted one. Not measured. It shows Degraded only if it raises its own alert.">May be affected</span>}
            {needs && <span className="absolute -top-2.5 right-2 rounded-full bg-[#b45309] px-2 py-px text-[10px] font-semibold uppercase tracking-wide text-white" data-testid="dep-alert-tag" title="This service has an alert of its own in an incident that has not been investigated. It is not identified as the cause.">Alerting</span>}
                {role && <TriangleAlert className={cn("size-3.5 shrink-0", role === "affected" ? "text-[#d98a0b]" : "text-crit")} strokeWidth={2.3} aria-hidden />}
              </Link>
            );
          })}
        </div>
      </div>
      <div className="absolute right-3 top-3 flex gap-1.5" role="group" aria-label="Map zoom">
        <button type="button" className={btn} onClick={() => zoomBy(1.2)} aria-label="Zoom in" data-testid="zoom-in"><Plus className="size-4" /></button>
        <button type="button" className={btn} onClick={() => zoomBy(1 / 1.2)} aria-label="Zoom out" data-testid="zoom-out"><Minus className="size-4" /></button>
        <button type="button" className={btn} onClick={() => setView({ ...fit })} aria-label="Fit the graph to the available space" data-testid="zoom-fit"><Maximize2 className="size-4" /></button>
      </div>
    </div>
  );
}

/** What the arrows mean and, once an investigation has run, the failure path; plus request volume Jaeger has actually observed on each dependency. */
export function DependencyFacts({ topology, roles, edgeCheck, state, incidentId, quiet, pastIncident }: {
  topology: Topology; roles: Record<string, MapRole>; edgeCheck?: TopologyEdgeCheck; state: MapRoles; incidentId?: string | null; quiet?: boolean; pastIncident?: string | null;
}) {
  const { uncertain, note } = state;
  const byId = Object.fromEntries(topology.nodes.map((n) => [n.id, n]));
  const lbl = (id: string) => (byId[id] ? label(byId[id]) : id);
  const checks = edgeCheck?.edges ?? [];
  const observed = checks.filter((e) => e.observed).sort((a, b) => b.call_count - a.call_count);
  const unobserved = checks.filter((e) => !e.observed);
  const origin = Object.entries(roles).find(([, r]) => r === "origin")?.[0];
  const affected = Object.entries(roles).filter(([, r]) => r === "affected").map(([k]) => k);
  const hotEdges = topology.edges.filter((e) => roles[e.source] && roles[e.target]);
  return (
    <div className="space-y-4 text-[13.5px]" data-testid="dep-facts">
      <p className="flex items-start gap-2 text-muted"><ArrowRight className="mt-0.5 size-4 shrink-0 text-accent" aria-hidden />Read from left to right. A service calls the services to its right; each arrow points at the service being called. These are request dependencies, not Kubernetes deployments.</p>
      <ul className="t-meta flex flex-wrap gap-x-4 gap-y-1.5" aria-label="Map legend">
        {[["bg-[#22b573]", "Healthy"], ["bg-[#f59e0b]", "Degraded"], ["bg-crit", "Failing"], ["bg-line-strong", "No data"]].map(([c, w]) => <li key={w} className="inline-flex items-center gap-1.5"><span className={cn("size-2.5 rounded-full", c)} />{w}</li>)}
        <li className="inline-flex items-center gap-1.5"><span className="size-2.5 rounded-sm border border-crit bg-[#ffe9e9]" />Likely origin</li>
        <li className="inline-flex items-center gap-1.5"><span className="size-2.5 rounded-sm border border-[#e8b45c] bg-[#fff4de]" />Affected</li>
        <li className="inline-flex items-center gap-1.5"><span className="h-0.5 w-5 bg-crit" />Failure path</li>
        <li className="inline-flex items-center gap-1.5"><span className="w-5 border-t-2 border-dotted border-[#8fa9ae]" />Not seen in traces</li>
      </ul>
      {state.phase === "running" ? (
        <p className="flex items-center gap-2 rounded-xl border border-ai/40 bg-ai-soft/60 px-3.5 py-2.5" data-testid="dep-investigating" role="status"><Loader2 className="size-4 animate-spin text-ai" />Gemini is investigating {incidentId}. No root cause is shown until it finishes and its answer passes TRACE&apos;s evidence checks. <Link href={`/incidents/${incidentId}#investigation`} className="font-semibold text-accent hover:underline">See progress</Link></p>
      ) : state.phase === "failed" ? (
        <p className="rounded-xl border border-warn/40 bg-warn-soft px-3.5 py-2.5 text-warn" data-testid="dep-failed" role="alert">The Gemini investigation of {incidentId} did not complete: {state.warning} The map shows current health only.</p>
      ) : state.phase === "rejected" ? (
        <p className="rounded-xl border border-warn/40 bg-warn-soft px-3.5 py-2.5 text-warn" data-testid="dep-warning" role="alert">Investigation warning for {incidentId}: {state.warning} The map shows current health only.</p>
      ) : origin ? (
        <div data-testid="dep-fault-path" className="rounded-xl border border-[#f1a0a0] bg-[#fff3f3] p-3.5">
          <div className="text-[12px] font-semibold uppercase tracking-wide text-crit">{uncertain ? "Likely origin (a hypothesis, not confirmed)" : "Likely origin (from the Gemini investigation)"}</div>
          <p className="mt-1"><b className="font-semibold">{lbl(origin)}</b> is where the Gemini investigation of {incidentId} places the root cause.{affected.length > 0 && <> Downstream services it names as affected: {affected.map(lbl).join(", ")}.</>}</p>
          {quiet && <p className="t-meta mt-1" data-testid="dep-quiet-note">{incidentId} is not alerting now. This is its earlier conclusion, drawn because you selected it.</p>}
          {hotEdges.length > 0 ? <p className="t-meta mt-1" data-testid="dep-hot-edges">Red arrows: {hotEdges.map((e) => `${lbl(e.source)} → ${lbl(e.target)}`).join(", ")}. The failure runs against the arrow, from the failing service back to the service that calls it.</p> : <p className="t-meta mt-1">Gemini named no calling service as affected, so no arrow is red.</p>}
          {uncertain && note && <p className="mt-1 text-warn" data-testid="dep-uncertainty">Gemini is not certain: {note}</p>}
          {state.warning && <p className="mt-1 text-warn" data-testid="dep-warning">{state.warning}</p>}
        </div>
      ) : (
        <p className="rounded-xl bg-tint px-3.5 py-2.5 text-muted" data-testid="dep-no-conclusion">
          {pastIncident ? <>{pastIncident} is not alerting now, so its earlier Gemini conclusion is not drawn on the live map. Select it above to view it.</> : state.phase === "completed" && state.note ? state.note : state.phase === "loading" ? "Loading the investigation for this incident…" : "The map shows current health only. A likely origin appears here after Gemini has investigated an alerting incident."}</p>
      )}
      <div>
        <div className="mb-1.5 flex items-baseline justify-between gap-2"><h3 className="text-[13px] font-semibold">Requests seen on each dependency</h3><span className="t-meta">last hour, from Jaeger</span></div>
        {!edgeCheck ? <p className="t-meta">Loading…</p> : edgeCheck.state === "ERROR" ? <p className="text-warn">{edgeCheck.detail}</p> : (
          <>
            <ul className="divide-y divide-line">{observed.map((e) => (
              <li key={`${e.source}>${e.target}`} className="flex items-baseline justify-between gap-3 py-1.5" data-testid="dep-observed"><span className="min-w-0 truncate">{lbl(e.source)} <span className="text-dim">calls</span> {lbl(e.target)}</span><span className="num shrink-0 font-semibold">{fmtNum(e.call_count, 0)}</span></li>))}</ul>
            {!observed.length && <p className="t-meta">No dependency was observed in traces in the last hour.</p>}
            {unobserved.length > 0 && <details className="mt-2"><summary className="cursor-pointer text-[13px] text-accent">{unobserved.length} declared dependencies not observed in traces</summary>
              <ul className="mt-1.5 space-y-1">{unobserved.map((e) => <li key={`${e.source}>${e.target}`} className="t-meta"><span className="text-fg">{lbl(e.source)} → {lbl(e.target)}</span>: {e.reason_unobserved ?? "not observed"}</li>)}</ul></details>}
            <p className="t-meta mt-2">{edgeCheck.detail}. Calls to services that emit no spans cannot be counted; they are still real dependencies.</p>
          </>
        )}
      </div>
    </div>
  );
}
