"use client";
import "@xyflow/react/dist/style.css";
import { Background, BackgroundVariant, Controls, Handle, MarkerType, Position, ReactFlow, type Edge, type Node, type NodeProps } from "@xyflow/react";
import { useMemo, useState } from "react";
import { PageHead, Status, type Tone } from "@/components/ui/primitives";
import { cn } from "@/lib/utils";

type Layer = "app" | "telemetry" | "store" | "engine" | "ai" | "human";
interface Comp { id: string; label: string; sub: string; layer: Layer; x: number; y: number; phase: number | "done" | "nokey"; does: string; inputs: string[]; outputs: string[] }

// Source of truth: PDF §4.4 / §4.6 + master prompt flow. `phase: "done"` means code exists in this repo today.
const C: Comp[] = [
  { id: "ms", label: "Microservices", sub: "OpenTelemetry-instrumented", layer: "app", x: 0, y: 150, phase: "done", does: "The monitored application (Online Boutique v0.10.7). 7 of 10 services export OTLP traces once ENABLE_TRACING=1; cartservice, shippingservice and adservice have no tracing code. Logs come from pod stdout.", inputs: ["Synthetic load (load generator)", "Injected faults"], outputs: ["OTLP logs / metrics / traces"] },
  { id: "otel", label: "OTel Collector", sub: "receive · process · route", layer: "telemetry", x: 250, y: 150, phase: "done", does: "Receives, processes and routes telemetry. A routing component, not storage.", inputs: ["OTLP from services"], outputs: ["Metrics → Prometheus", "Logs → Loki", "Traces → Jaeger"] },
  { id: "prom", label: "Prometheus", sub: "metrics store", layer: "store", x: 520, y: 20, phase: "done", does: "Stores and serves time-series metrics: error rate, latency, CPU, memory, DB connections, volume.", inputs: ["Metrics from the Collector"], outputs: ["PromQL range queries (read-only)"] },
  { id: "loki", label: "Grafana Loki", sub: "log store", layer: "store", x: 520, y: 130, phase: "done", does: "Stores and serves logs. Queried only after an incident, scoped by service, labels and window.", inputs: ["Logs from the Collector"], outputs: ["LogQL results (read-only)"] },
  { id: "jaeger", label: "Jaeger", sub: "trace store", layer: "store", x: 520, y: 240, phase: "done", does: "Stores distributed traces with span relationships preserved; shows which span consumed the time.", inputs: ["Traces from the Collector"], outputs: ["Trace / span queries (read-only)"] },
  { id: "k8s", label: "Kubernetes API", sub: "events (read-only)", layer: "store", x: 520, y: 350, phase: "done", does: "Source of rollouts, pod restarts, failures and scheduling events. Read through a read-only service account; not routed via the Collector.", inputs: ["Cluster state"], outputs: ["Events, workload state"] },
  { id: "worker", label: "Monitoring Worker", sub: "Python · every 30 s", layer: "engine", x: 0, y: 620, phase: "done", does: "Queries Prometheus every 30 s for aggregated metrics. Never reads log lines.", inputs: ["Prometheus metrics"], outputs: ["Metric windows → detection", "Heartbeat → API"] },
  { id: "detect", label: "Hybrid Detection", sub: "MAD · EWMA · rules", layer: "engine", x: 250, y: 620, phase: "done", does: "Statistical check (MAD |z|>3.5, EWMA trend, 3 consecutive) plus critical rules that fire at once. Robust statistics, not a trained model.", inputs: ["Metric windows"], outputs: ["Compact anomaly event"] },
  { id: "incident", label: "Incident Manager", sub: "FastAPI · dedupe · group", layer: "engine", x: 500, y: 620, phase: "done", does: "Validates events, deduplicates, groups by dependency map and time window, marks the suspected origin, assigns INC-IDs, stores to SQLite.", inputs: ["POST /api/v1/incidents/events (worker or manual)"], outputs: ["Incident record", "Evidence retrieval trigger"] },
  { id: "evidence", label: "Evidence Engine", sub: "retrieve · normalize · rank", layer: "engine", x: 750, y: 620, phase: "done", does: "Retrieves only relevant, bounded evidence; normalizes to common records with UTC time; tags every source OK/EMPTY/ERROR/SAMPLED; masks sensitive values.", inputs: ["Incident context", "Validated evidence requests"], outputs: ["Evidence package", "Evidence gaps"] },
  { id: "gemini", label: "Gemini Investigation", sub: "≤ 3 rounds", layer: "ai", x: 750, y: 820, phase: "nokey", does: "Ranks hypotheses with cited evidence IDs, lists uncertainties and requests specific extra evidence. Has no direct infrastructure access; its output is untrusted input.", inputs: ["Bounded evidence package"], outputs: ["Ranked hypotheses", "Evidence requests"] },
  { id: "verify", label: "Verification Engine", sub: "five checks per claim", layer: "ai", x: 500, y: 820, phase: "done", does: "Deterministically checks that each cited ID exists, quotes and numbers match, times fit the window, and the record supports the claim. Separates facts from causal hypotheses.", inputs: ["Gemini claims", "Original records"], outputs: ["VERIFIED / CONTRADICTED / NEEDS_MORE_EVIDENCE / UNVERIFIABLE"] },
  { id: "engineer", label: "Engineer Approval", sub: "confirm · correct · reject", layer: "human", x: 250, y: 820, phase: "done", does: "The engineer confirms, corrects or rejects the diagnosis and approves or blocks each fix after a dry run. Nothing changes without approval.", inputs: ["Verified diagnosis", "Dry-run result"], outputs: ["Decision (audited)", "Approved remediation"] },
  { id: "recovery", label: "Recovery Check", sub: "worker re-checks metrics", layer: "human", x: 0, y: 820, phase: "done", does: "After an approved fix the worker keeps comparing metrics with their normal ranges; recovery is reported only when signals are healthy.", inputs: ["Post-fix metrics"], outputs: ["Recovery status"] },
  { id: "sqlite", label: "SQLite", sub: "incident metadata", layer: "store", x: 500, y: 470, phase: "done", does: "Stores incidents, alerts, worker heartbeat (and later investigation rounds, evidence references, decisions). Does not replace the observability backends.", inputs: ["Incident manager writes"], outputs: ["Incident reads for the API / UI"] },
];
const E: [string, string, string, string, string?][] = [
  ["ms", "otel", "r", "l"], ["otel", "prom", "r", "l"], ["otel", "loki", "r", "l"], ["otel", "jaeger", "r", "l"],
  ["prom", "worker", "l", "t", "metrics / 30 s"], ["worker", "detect", "r", "l"], ["detect", "incident", "r", "l"],
  ["incident", "evidence", "r", "l"], ["evidence", "gemini", "b", "t"], ["gemini", "verify", "l", "r"],
  ["verify", "engineer", "l", "r"], ["engineer", "recovery", "l", "r"],
  ["prom", "evidence", "r", "t"], ["loki", "evidence", "r", "t"], ["jaeger", "evidence", "r", "t"], ["k8s", "evidence", "r", "t", "targeted, read-only queries"],
  ["incident", "sqlite", "t", "b"],
];

const LAYER: Record<Layer, { tone: Tone; ring: string; label: string }> = {
  app: { tone: "neutral", ring: "border-line-strong", label: "Application" },
  telemetry: { tone: "accent", ring: "border-accent/40", label: "Telemetry routing" },
  store: { tone: "accent", ring: "border-accent/30", label: "Observability stores" },
  engine: { tone: "ok", ring: "border-ok/40", label: "TRACE engine" },
  ai: { tone: "ai", ring: "border-ai/50", label: "AI investigation" },
  human: { tone: "warn", ring: "border-warn/50", label: "Human control" },
};

function CompNode({ data }: NodeProps<Node<{ c: Comp; sel: boolean }>>) {
  const { c, sel } = data; const L = LAYER[c.layer];
  const h = "!size-1 !border-0 !bg-transparent";
  return (
    <div className={cn("w-[190px] cursor-pointer rounded-lg border bg-surface px-3 py-2.5", L.ring, sel && "ring-2 ring-accent")}>
      {(["t", "b", "l", "r"] as const).map((p) => (
        <span key={p}>
          <Handle id={p} type="target" position={{ t: Position.Top, b: Position.Bottom, l: Position.Left, r: Position.Right }[p]} className={h} />
          <Handle id={p} type="source" position={{ t: Position.Top, b: Position.Bottom, l: Position.Left, r: Position.Right }[p]} className={h} />
        </span>))}
      <div className="text-[13.5px] font-medium">{c.label}</div>
      <div className="text-[12px] text-dim">{c.sub}</div>
      <div className="mt-1.5 text-[12px]">{c.phase === "done" ? <Status tone="ok">Built</Status> : c.phase === "nokey" ? <Status tone="warn">Built, needs an API key</Status> : <Status tone="neutral">Planned, phase {c.phase}</Status>}</div>
    </div>
  );
}
const nodeTypes = { comp: CompNode };

export default function ArchitecturePage() {
  const [sel, setSel] = useState<string>("incident");
  const { nodes, edges } = useMemo(() => ({
    nodes: C.map<Node>((c) => ({ id: c.id, type: "comp", position: { x: c.x, y: c.y }, data: { c, sel: c.id === sel } })),
    edges: E.map<Edge>(([s, t, sh, th, label], i) => ({
      id: `e${i}`, source: s, target: t, sourceHandle: sh, targetHandle: th, label, type: "smoothstep",
      markerEnd: { type: MarkerType.ArrowClosed, color: "#b9b5a5", width: 14, height: 14 },
      style: { stroke: s === sel || t === sel ? "#4a3fd1" : "#b9b5a5", strokeWidth: s === sel || t === sel ? 2 : 1.2, strokeDasharray: t === "sqlite" ? "4 4" : undefined },
      labelStyle: { fill: "#6c6b78", fontSize: 11 }, labelBgStyle: { fill: "#f5f4f0" },
    })),
  }), [sel]);
  const c = C.find((x) => x.id === sel)!;
  const talks = [...new Set(E.filter(([s, t]) => s === sel || t === sel).map(([s, t]) => (s === sel ? t : s)))].map((id) => C.find((x) => x.id === id)!);

  const status = c.phase === "done" ? <Status tone="ok">Built and running in this repository</Status> : c.phase === "nokey" ? <Status tone="warn">Built, waiting for an API key</Status> : <Status tone="neutral">Planned for phase {c.phase}</Status>;
  return (
    <>
      <PageHead title="Architecture" lede="How a symptom becomes a verified diagnosis. Select a part to see what it takes in and produces, and whether it exists in this repository yet." />
      <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_320px]">
        <div>
          <div className="mb-3 flex flex-wrap gap-x-5 gap-y-1 text-[13px]">{(["app", "store", "engine", "ai", "human"] as Layer[]).map((l) => <Status key={l} tone={LAYER[l].tone}>{LAYER[l].label}</Status>)}</div>
          <div className="h-[760px] overflow-hidden rounded-card border border-line bg-surface">
            <ReactFlow nodes={nodes} edges={edges} nodeTypes={nodeTypes} fitView fitViewOptions={{ padding: 0.08 }} nodesDraggable={false} nodesConnectable={false} zoomOnScroll={false} preventScrolling={false}
              onNodeClick={(_, n) => setSel(n.id)} proOptions={{ hideAttribution: true }}>
              <Background variant={BackgroundVariant.Dots} gap={24} size={1} color="#d9d6ca" /><Controls showInteractive={false} position="top-right" />
            </ReactFlow>
          </div>
        </div>
        <aside className="lg:sticky lg:top-8 lg:self-start" aria-live="polite">
          <h2 className="t-h2 text-[18px]">{c.label}</h2>
          <div className="mt-1.5 text-[13.5px]">{status}</div>
          <p className="mt-4 text-[14px] text-muted">{c.does}</p>
          <h3 className="t-h2 mb-1.5 mt-6">Takes in</h3><ul className="list-disc space-y-1 pl-5 text-[14px] text-muted">{c.inputs.map((i) => <li key={i}>{i}</li>)}</ul>
          <h3 className="t-h2 mb-1.5 mt-6">Produces</h3><ul className="list-disc space-y-1 pl-5 text-[14px] text-muted">{c.outputs.map((i) => <li key={i}>{i}</li>)}</ul>
          <h3 className="t-h2 mb-2 mt-6">Connected to</h3>
          <div className="flex flex-wrap gap-1.5">{talks.map((t) => <button key={t.id} onClick={() => setSel(t.id)} className="rounded-md bg-tint px-2 py-1 text-[13px] hover:bg-hover">{t.label}</button>)}</div>
        </aside>
      </div>
    </>
  );
}
