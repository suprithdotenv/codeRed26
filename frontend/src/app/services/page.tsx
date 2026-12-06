"use client";
import Link from "next/link";
import { useState } from "react";
import { AlertTriangle, X } from "lucide-react";
import { TopologyGraph } from "@/components/domain/TopologyGraph";
import { Badge, ErrorState, HealthBadge, PageHeader, Panel, Skeleton, healthTone, toneDot } from "@/components/ui/primitives";
import { useEdgeCheck, useService, useTopology } from "@/lib/hooks";
import { fmtNum } from "@/lib/utils";
import { cn } from "@/lib/utils";

function Legend() {
  const items = [["ok", "Healthy"], ["warn", "Degraded"], ["crit", "Failing"], ["neutral", "Unknown (no telemetry)"]] as const;
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11.5px] text-muted">
      {items.map(([t, l]) => <span key={l} className="flex items-center gap-1.5"><span className={cn("size-2 rounded-full", toneDot(t))} />{l}</span>)}
      <span className="flex items-center gap-1.5"><span className="h-0.5 w-4 bg-crit" />Failure path</span>
      <span className="flex items-center gap-1.5"><span className="h-0.5 w-4 bg-info" />Seen in traces</span>
      <span className="flex items-center gap-1.5"><span className="h-0 w-4 border-t border-dashed border-[#34456a]" />Declared, not seen in traces</span>
    </div>
  );
}

function Details({ id, onClose }: { id: string; onClose: () => void }) {
  const { data, isLoading, error } = useService(id);
  return (
    <Panel title="Service details" actions={<button onClick={onClose} aria-label="Close" className="text-dim hover:text-fg"><X className="size-4" /></button>} className="w-[320px] shrink-0">
      {isLoading ? <Skeleton className="h-40" /> : error ? <ErrorState error={error} /> : data && (
        <div className="space-y-4">
          <div>
            <div className="text-[15px] font-semibold">{data.node.label}</div>
            <div className="font-mono text-[11px] text-dim">{data.node.id} · {data.node.language}</div>
            <div className="mt-2 flex items-center gap-2"><HealthBadge health={data.node.health} /></div>
            <p className="mt-1.5 text-[11.5px] text-muted">{data.node.health_reason}</p>
          </div>
          <div>
            <div className="eyebrow mb-1.5">Golden signals</div>
            <ul className="space-y-1.5">
              {data.metrics.map((m) => (
                <li key={m.name} className="flex items-center justify-between rounded border border-line bg-raised/50 px-2.5 py-1.5 text-[12px]">
                  <span>{m.name}</span>
                  {m.value != null ? <span className="num">{fmtNum(m.value, 2)} <span className="text-dim">{m.unit}</span>{m.baseline != null && <span className="ml-1.5 text-dim">(median {fmtNum(m.baseline, 2)})</span>}</span>
                    : <span className="text-dim" title={m.unavailable_reason ?? ""}>unavailable</span>}
                </li>
              ))}
            </ul>
            {data.metrics.some((m) => m.unavailable_reason) && <p className="mt-1.5 flex gap-1.5 text-[11px] text-dim"><AlertTriangle className="mt-0.5 size-3 shrink-0" />{data.metrics.find((m) => m.unavailable_reason)?.unavailable_reason}</p>}
          </div>
          <div>
            <div className="eyebrow mb-1.5">Calls (dependencies)</div>
            <div className="flex flex-wrap gap-1">{data.node.callees.length ? data.node.callees.map((c) => <Badge key={c}>{c}</Badge>) : <span className="text-[12px] text-dim">none</span>}</div>
            <div className="eyebrow mb-1.5 mt-3">Called by</div>
            <div className="flex flex-wrap gap-1">{data.node.callers.length ? data.node.callers.map((c) => <Badge key={c}>{c}</Badge>) : <span className="text-[12px] text-dim">none</span>}</div>
          </div>
          {data.incidents.length > 0 && (
            <div>
              <div className="eyebrow mb-1.5">Active incidents</div>
              <div className="flex flex-wrap gap-1">{data.incidents.map((i) => <Link key={i} href={`/incidents/${i}`}><Badge tone="crit">{i}</Badge></Link>)}</div>
            </div>
          )}
        </div>
      )}
    </Panel>
  );
}

export default function ServicesPage() {
  const { data, error, isLoading } = useTopology();
  const edges = useEdgeCheck();
  const observed = edges.data ? Object.fromEntries(edges.data.edges.map((e) => [`${e.source}->${e.target}`, e.observed])) : undefined;
  const [sel, setSel] = useState<string | null>(null);
  return (
    <>
      <PageHeader title="Service topology" subtitle="Caller → callee dependencies. Origin marking is a structural hypothesis from active alerts, not a proven root cause." />
      {error ? <ErrorState error={error} /> : (
        <>
          {data && (
            <div className="mb-3 rounded-card border border-warn/25 bg-warn/[0.06] px-3 py-2 text-[12px] text-muted">
              <div className="flex items-start gap-2"><AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-warn" />
                <span><b className="font-medium text-warn">Declared topology, partially verified from live traces.</b> Edges come from <code className="font-mono text-[11px]">config/topology.yaml</code> ({data.application}).
                  {edges.data ? <> {edges.data.detail}. Dashed edges were <b className="font-medium">not</b> seen in traces — see the list below for why (not instrumented, or context not propagated); that is a telemetry gap, not proof the call does not happen.</> : edges.error ? " Trace verification unavailable." : " Checking traces…"}</span></div>
              {edges.data && edges.data.edges.some((e) => !e.observed) && (
                <details className="mt-1.5 pl-5"><summary className="cursor-pointer text-[11.5px]">{edges.data.edges.filter((e) => !e.observed).length} unobserved edges</summary>
                  <ul className="mt-1 space-y-0.5 text-[11.5px]">{edges.data.edges.filter((e) => !e.observed).map((e) => <li key={`${e.source}${e.target}`}><span className="font-mono">{e.source} → {e.target}</span> — {e.reason_unobserved}</li>)}</ul></details>)}
            </div>
          )}
          <div className="flex gap-3">
            <Panel className="min-w-0 flex-1" bodyClassName="p-0" title="Dependency graph" actions={<Legend />}>
              <div className="h-[calc(100vh-250px)] min-h-[460px]">
                {isLoading || !data ? <Skeleton className="m-3.5 h-[90%]" /> : <TopologyGraph topology={data} selected={sel} onSelect={setSel} observed={observed} />}
              </div>
            </Panel>
            {sel && <Details id={sel} onClose={() => setSel(null)} />}
          </div>
        </>
      )}
    </>
  );
}
