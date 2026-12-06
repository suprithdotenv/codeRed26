"use client";
import "@xyflow/react/dist/style.css";
import { Background, BackgroundVariant, Controls, Handle, MarkerType, Position, ReactFlow, type Edge, type Node, type NodeProps } from "@xyflow/react";
import { Database, Server, Users } from "lucide-react";
import { useMemo } from "react";
import type { ServiceNode, Topology } from "@/lib/types";
import { cn } from "@/lib/utils";
import { healthTone, toneDot, type Tone } from "@/components/ui/primitives";

type SvcData = { svc: ServiceNode; selected: boolean };

const RING: Record<Tone, string> = {
  ok: "border-ok/40", warn: "border-warn/60", crit: "border-crit/70", info: "border-info/40", ai: "border-ai/40", neutral: "border-line-strong",
};

function SvcNode({ data }: NodeProps<Node<SvcData>>) {
  const { svc, selected } = data;
  const tone = healthTone(svc.health);
  const Icon = svc.kind === "datastore" ? Database : svc.kind === "client" ? Users : Server;
  return (
    <div className={cn("relative w-[176px] rounded-lg border bg-raised px-3 py-2 transition-shadow", RING[tone],
      svc.is_suspected_origin && "shadow-[0_0_0_3px_rgba(238,90,90,0.18)]", selected && "ring-2 ring-info")}>
      <Handle type="target" position={Position.Left} className="!size-1.5 !border-0 !bg-line-strong" />
      <Handle type="source" position={Position.Right} className="!size-1.5 !border-0 !bg-line-strong" />
      <div className="flex items-center gap-2">
        <Icon className="size-3.5 text-dim" />
        <span className="truncate text-[12.5px] font-medium">{svc.label}</span>
        <span className={cn("ml-auto size-2 rounded-full", toneDot(tone))} />
      </div>
      <div className="mt-0.5 flex items-center gap-1.5 text-[10.5px] text-dim">
        <span className="truncate font-mono">{svc.id}</span>
      </div>
      {svc.is_suspected_origin && <div className="mt-1.5 inline-block rounded bg-crit/15 px-1.5 py-px text-[10px] font-semibold text-crit">Suspected origin</div>}
      {svc.is_downstream_affected && <div className="mt-1.5 inline-block rounded bg-warn/15 px-1.5 py-px text-[10px] font-semibold text-warn">Downstream symptom</div>}
    </div>
  );
}

const nodeTypes = { svc: SvcNode };

/** Longest-path layering: callers sit left of callees. Pure function of the declared edges. */
function layout(t: Topology) {
  const depth: Record<string, number> = Object.fromEntries(t.nodes.map((n) => [n.id, 0]));
  for (let i = 0; i < t.nodes.length; i++) for (const e of t.edges) depth[e.target] = Math.max(depth[e.target], depth[e.source] + 1);
  const cols: Record<number, string[]> = {};
  t.nodes.forEach((n) => (cols[depth[n.id]] ??= []).push(n.id));
  const pos: Record<string, { x: number; y: number }> = {};
  const maxRows = Math.max(...Object.values(cols).map((c) => c.length));
  Object.entries(cols).forEach(([d, ids]) => {
    const offset = ((maxRows - ids.length) * 104) / 2;
    ids.forEach((id, i) => (pos[id] = { x: Number(d) * 250, y: offset + i * 104 }));
  });
  return pos;
}

export function TopologyGraph({ topology, selected, onSelect, observed }: { topology: Topology; selected: string | null; onSelect: (id: string) => void; observed?: Record<string, boolean> }) {
  const { nodes, edges } = useMemo(() => {
    const pos = layout(topology);
    const nodes: Node<SvcData>[] = topology.nodes.map((s) => ({ id: s.id, type: "svc", position: pos[s.id], data: { svc: s, selected: s.id === selected } }));
    const edges: Edge[] = topology.edges.map((e) => {
      const hot = e.on_failure_path;
      const seen = observed?.[`${e.source}->${e.target}`];  // undefined = not checked yet
      const color = hot ? "#ee5a5a" : seen ? "#4b9bf5" : "#34456a";
      return {
        id: `${e.source}->${e.target}`, source: e.source, target: e.target, animated: hot,
        markerEnd: { type: MarkerType.ArrowClosed, color, width: 14, height: 14 },
        style: { stroke: color, strokeWidth: hot ? 2 : seen ? 1.6 : 1.2, strokeDasharray: seen === false ? "5 4" : undefined },
      };
    });
    return { nodes, edges };
  }, [topology, selected, observed]);

  return (
    <ReactFlow nodes={nodes} edges={edges} nodeTypes={nodeTypes} fitView fitViewOptions={{ padding: 0.12 }} minZoom={0.4}
      nodesDraggable={false} nodesConnectable={false} onNodeClick={(_, n) => onSelect(n.id)} proOptions={{ hideAttribution: true }}>
      <Background variant={BackgroundVariant.Dots} gap={22} size={1} color="#1e293d" />
      <Controls showInteractive={false} />
    </ReactFlow>
  );
}
