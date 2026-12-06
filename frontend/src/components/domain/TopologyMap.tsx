"use client";
import "@xyflow/react/dist/style.css";
import { Background, BackgroundVariant, Controls, Handle, MarkerType, Position, ReactFlow, type Edge, type Node, type NodeProps } from "@xyflow/react";
import { useMemo, useState } from "react";
import type { ServiceNode, Topology } from "@/lib/types";
import { cn } from "@/lib/utils";
import { healthTone, toneDot } from "@/components/ui/primitives";

type Data = { svc: ServiceNode; selected: boolean; dim: boolean };

function SvcNode({ data }: NodeProps<Node<Data>>) {
  const { svc, selected, dim } = data;
  const tone = healthTone(svc.health);
  const origin = svc.is_suspected_origin;
  return (
    <div title={`${svc.label}: ${svc.health}`}
      className={cn("relative flex w-[176px] cursor-pointer items-center gap-2 rounded-lg border bg-surface px-3 py-2 transition-[opacity,box-shadow,border-color] duration-150",
        origin ? "border-crit shadow-[0_0_0_3px_rgba(184,55,42,0.14)]" : svc.is_downstream_affected ? "border-warn" : selected ? "border-accent shadow-[0_0_0_3px_rgba(74,63,209,0.16)]" : "border-line-strong",
        dim && "opacity-30")}>
      <Handle type="target" position={Position.Left} className="!size-1 !border-0 !bg-transparent" />
      <Handle type="source" position={Position.Right} className="!size-1 !border-0 !bg-transparent" />
      <span className={cn("size-2 shrink-0 rounded-full", toneDot(tone))} />
      <div className="min-w-0 leading-tight">
        <div className="truncate text-[13px] font-medium">{svc.label}</div>
        {(origin || svc.is_downstream_affected) && <div className={cn("text-[11.5px]", origin ? "text-crit" : "text-warn")}>{origin ? "Likely origin" : "Affected"}</div>}
      </div>
    </div>
  );
}
const nodeTypes = { svc: SvcNode };

/** Longest-path layering: callers sit left of callees. A pure function of the declared edges. */
function layout(t: Topology) {
  const depth: Record<string, number> = Object.fromEntries(t.nodes.map((n) => [n.id, 0]));
  for (let i = 0; i < t.nodes.length; i++) for (const e of t.edges) depth[e.target] = Math.max(depth[e.target], depth[e.source] + 1);
  const cols: Record<number, string[]> = {};
  t.nodes.forEach((n) => (cols[depth[n.id]] ??= []).push(n.id));
  const pos: Record<string, { x: number; y: number }> = {};
  const maxRows = Math.max(...Object.values(cols).map((c) => c.length));
  Object.entries(cols).forEach(([d, ids]) => {
    const offset = ((maxRows - ids.length) * 66) / 2;
    ids.forEach((id, i) => (pos[id] = { x: Number(d) * 226, y: offset + i * 66 }));
  });
  return pos;
}

export function TopologyMap({ topology, selected, onSelect, observed, controls, height = 420 }: {
  topology: Topology; selected?: string | null; onSelect?: (id: string) => void; observed?: Record<string, boolean>; controls?: boolean; height?: number;
}) {
  const [hover, setHover] = useState<string | null>(null);
  const focus = hover ?? selected ?? null;
  const { nodes, edges } = useMemo(() => {
    const pos = layout(topology);
    const near = new Set<string>();
    if (focus) { near.add(focus); topology.edges.forEach((e) => { if (e.source === focus) near.add(e.target); if (e.target === focus) near.add(e.source); }); }
    const nodes: Node<Data>[] = topology.nodes.map((s) => ({ id: s.id, type: "svc", position: pos[s.id], data: { svc: s, selected: s.id === selected, dim: !!focus && !near.has(s.id) } }));
    const edges: Edge[] = topology.edges.map((e) => {
      const hot = e.on_failure_path;
      const touches = !!focus && (e.source === focus || e.target === focus);
      const seen = observed?.[`${e.source}->${e.target}`];
      const color = hot ? "#b8372a" : touches ? "#4a3fd1" : "#b9b5a5";
      return {
        id: `${e.source}->${e.target}`, source: e.source, target: e.target, animated: hot || touches,
        markerEnd: { type: MarkerType.ArrowClosed, color, width: 12, height: 12 },
        style: { stroke: color, strokeWidth: hot ? 2.2 : touches ? 1.8 : 1.2, opacity: focus && !touches ? 0.18 : 1, strokeDasharray: seen === false && !hot && !touches ? "3 4" : undefined },
      };
    });
    return { nodes, edges };
  }, [topology, selected, focus, observed]);

  return (
    <div style={{ height }} className="w-full">
      <ReactFlow nodes={nodes} edges={edges} nodeTypes={nodeTypes} fitView fitViewOptions={{ padding: 0.07 }} minZoom={0.3} maxZoom={1.6}
        nodesDraggable={false} nodesConnectable={false} zoomOnScroll={false} preventScrolling={false} panOnScroll={false}
        onNodeClick={(_, n) => onSelect?.(n.id)} onNodeMouseEnter={(_, n) => setHover(n.id)} onNodeMouseLeave={() => setHover(null)} proOptions={{ hideAttribution: true }}>
        <Background variant={BackgroundVariant.Dots} gap={24} size={1} color="#d9d6ca" />
        {controls && <Controls showInteractive={false} />}
      </ReactFlow>
    </div>
  );
}
