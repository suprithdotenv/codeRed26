"use client";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useQueries } from "@tanstack/react-query";
import { AlertTriangle, ArrowLeft, ArrowRight, CheckCircle2 } from "lucide-react";
import { useMemo } from "react";
import { api } from "@/lib/api";
import { useAdminCluster, useEdgeCheck, useIncidents, useService, useSeries, useTopology } from "@/lib/hooks";
import { SOURCE_LABEL } from "@/lib/graph";
import { isActive } from "@/lib/incident";
import type { EvidenceItem, SourceName } from "@/lib/types";
import { ago, cn, fmtNum } from "@/lib/utils";
import { IncidentState, Problem, SeverityStatus, Skeleton } from "@/components/ui/primitives";
import { EvidenceList } from "@/components/graph/panels";
import { Delta, MiniArea } from "@/components/graph/widgets";
import { layerOf, LAYER_INFO } from "@/components/command/serviceMeta";
import { ServiceIcon } from "@/components/command/ServiceIcon";
import { LoadGenCard } from "./LoadGenCard";

const METRICS = [
  { key: "Error rate", id: "error_rate", label: "Error rate", digits: 2, color: "#ef4444", good: "down" as const },
  { key: "Throughput", id: "throughput", label: "Request rate", digits: 2, color: "#21a29d", good: "neutral" as const },
  { key: null, id: null, label: "Latency p50", digits: 1, color: "#0e7570", good: "down" as const },
  { key: "Latency p95", id: "latency_p95", label: "Latency p95", digits: 1, color: "#0e7570", good: "down" as const },
  { key: "CPU", id: "cpu", label: "CPU", digits: 3, color: "#64748b", good: "neutral" as const },
  { key: "Memory (% of limit)", id: "memory_pct", label: "Memory", digits: 1, color: "#64748b", good: "neutral" as const },
];

function Tile({ spec, service, metrics }: { spec: (typeof METRICS)[number]; service: string; metrics?: { name: string; unit: string; value: number | null; baseline: number | null; unavailable_reason: string | null }[] }) {
  const m = spec.key ? metrics?.find((x) => x.name === spec.key) : undefined;
  const s = useSeries(service, spec.id ?? "", 60);
  const pts = spec.id && s.data?.points?.length ? s.data.points.map((p) => ({ v: p.v })) : [];
  const reason = !spec.key ? "TRACE measures p95 only" : m?.unavailable_reason ?? "No samples returned";
  return (
    <div className="card flex flex-col p-4" data-metric={spec.label}>
      <div className="text-[13px] font-semibold text-muted">{spec.label}</div>
      {!metrics ? <Skeleton className="mt-2 h-8 w-24" /> : m && m.value !== null ? (
        <>
          <div className="mt-1 flex items-baseline gap-1.5"><span className="num text-[26px] font-bold leading-none">{fmtNum(m.value, m.value < 1 ? spec.digits : Math.min(spec.digits, 1))}</span><span className="text-[13px] font-semibold text-muted">{m.unit}</span></div>
          <div className="mt-1 flex items-center gap-2 text-[12.5px] text-dim">{m.baseline !== null && <span>normally {fmtNum(m.baseline, m.baseline < 1 ? spec.digits : 1)}</span>}<Delta now={m.value} base={m.baseline} goodWhen={spec.good} /></div>
          <div className="mt-2"><MiniArea points={pts} color={spec.color} height={34} label={`${spec.label}, last hour`} /></div>
        </>
      ) : (
        <><div className="mt-1 text-[22px] font-bold leading-none text-dim">Unavailable</div><div className="mt-1.5 text-[12.5px] text-dim">{reason}</div></>
      )}
    </div>
  );
}

function Card({ title, hint, children, className }: { title: string; hint?: string; children: React.ReactNode; className?: string }) {
  return <section className={cn("card p-5", className)}><h2 className="text-[17px] font-bold">{title}</h2>{hint && <p className="mb-3 text-[13px] text-muted">{hint}</p>}<div className={hint ? "" : "mt-3"}>{children}</div></section>;
}

export function ServiceDetail({ id }: { id: string }) {
  const sp = useSearchParams(); const fromInc = sp.get("i");
  const back = fromInc ? `/?i=${fromInc}` : "/";
  const topo = useTopology(); const known = !topo.data || topo.data.nodes.some((n) => n.id === id); const svc = useService(known ? id : null); const edges = useEdgeCheck(); const incidents = useIncidents(); const cluster = useAdminCluster();
  const node = topo.data?.nodes.find((n) => n.id === id);
  const label = (x: string) => topo.data?.nodes.find((n) => n.id === x)?.label ?? x;
  const mine = useMemo(() => (incidents.data?.items ?? []).filter((i) => i.service === id || i.related_services.includes(id)).sort((a, b) => b.last_updated_at.localeCompare(a.last_updated_at)), [incidents.data, id]);
  const evQs = useQueries({ queries: mine.slice(0, 6).map((i) => ({ queryKey: ["evidence", i.id], queryFn: () => api.evidence(i.id), staleTime: 30_000 })) });
  const evidence = useMemo(() => {
    const out: (EvidenceItem & { inc: string })[] = [];
    evQs.forEach((q, k) => q.data?.evidence.forEach((e) => { if (e.service === id) out.push({ ...e, inc: mine[k].id }); }));
    return out.sort((a, b) => b.timestamp.localeCompare(a.timestamp));
  }, [evQs, mine, id]);
  const evLoading = !!mine.length && evQs.some((q) => q.isLoading);
  const k = cluster.data?.services.find((s) => s.service === id);
  const seen = (a: string, b: string) => (edges.data?.state === "OK" || edges.data?.state === "SAMPLED" ? edges.data.edges.find((e) => e.source === a && e.target === b)?.observed : undefined);

  if (topo.data && !node) return <Problem title="Unknown service">There is no service called “{id}” in the topology. <Link href="/" className="font-semibold text-accent hover:underline">Back to Overview</Link></Problem>;
  const activeInc = mine.find(isActive);
  const healthTone = node?.health === "failing" ? "bg-crit-soft text-crit" : node?.health === "degraded" ? "bg-warn-soft text-warn" : node?.health === "healthy" ? "bg-ok-soft text-ok" : "bg-tint text-muted";
  const group = (src: SourceName[]) => evidence.filter((e) => src.includes(e.source));
  const logs = group(["loki"]), traces = group(["jaeger"]), other = group(["prometheus", "kubernetes"]);
  const incs = [...new Set(evidence.map((e) => e.inc))];

  const dep = (ids: string[], dir: "out" | "in") => ids.length ? (
    <ul className="space-y-1.5">{ids.map((x) => { const s = dir === "out" ? seen(id, x) : seen(x, id); const n = topo.data?.nodes.find((q) => q.id === x);
      return <li key={x}><Link href={`/services/${x}${fromInc ? `?i=${fromInc}` : ""}`} className="flex items-center gap-3 rounded-xl border border-line px-3 py-2 hover:bg-tint"><ServiceIcon node={n} id={x} className="size-[18px] text-accent" /><span className="flex-1 font-semibold">{label(x)}</span>
        <span className="text-[12px] text-dim">{s === false ? "declared, never seen in traces" : s ? "seen in traces" : ""}</span><span className={cn("size-2 rounded-full", n?.health === "failing" ? "bg-crit" : n?.health === "degraded" ? "bg-[#f59e0b]" : n?.health === "healthy" ? "bg-[#22b573]" : "bg-line-strong")} /></Link></li>; })}</ul>
  ) : <p className="text-[14px] text-muted">{dir === "out" ? "Calls no other service." : "Nothing calls it."}</p>;

  return (
    <div className="space-y-5">
      <Link href={back} className="inline-flex items-center gap-1.5 text-[14px] font-semibold text-accent hover:underline"><ArrowLeft className="size-4" />Back to Overview</Link>

      <header className="card flex flex-wrap items-start justify-between gap-4 p-5 sm:p-6">
        <div className="flex min-w-0 items-start gap-4">
          <span className="grid size-14 shrink-0 place-items-center rounded-2xl bg-accent-soft text-accent"><ServiceIcon node={node} className="size-7" strokeWidth={1.8} /></span>
          <div className="min-w-0">
            {!node ? <Skeleton className="h-8 w-56" /> : <h1 className="text-[26px] font-bold leading-tight tracking-tight">{node.label}</h1>}
            {node && <p className="mt-0.5 text-[13.5px] text-dim"><span className="id">{node.id}</span> · {LAYER_INFO[layerOf(node)].title.toLowerCase()}{node.language ? ` · ${node.language}` : ""}</p>}
            {node && <p className="mt-2 flex flex-wrap items-center gap-2 text-[14px]"><span className={cn("inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-[13px] font-semibold capitalize", healthTone)}>{node.health === "healthy" ? <CheckCircle2 className="size-4" /> : node.health === "unknown" ? null : <AlertTriangle className="size-4" />}{node.health === "unknown" ? "No data" : node.health}</span><span className="text-muted">{node.health_reason}</span></p>}
          </div>
        </div>
        {activeInc && <Link href={`/incidents/${activeInc.id}`} className="flex max-w-sm items-center gap-3 rounded-2xl border border-[#f1a0a0] bg-[#fff3f3] px-4 py-3 hover:shadow-card"><AlertTriangle className="size-5 shrink-0 text-crit" /><span className="min-w-0 text-[13.5px]"><b className="block truncate">{activeInc.id} · {activeInc.title}</b><span className="text-muted">Open incident, {ago(activeInc.first_detected_at)}</span></span><ArrowRight className="size-4 shrink-0 text-crit" /></Link>}
      </header>

      <section aria-label="Live measures">
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-3">{node ? METRICS.map((m) => <Tile key={m.label} spec={m} service={id} metrics={svc.data?.metrics} />) : null}</div>
        <p className="mt-2 text-[12.5px] text-dim">Live from Prometheus, compared with this service’s own usual level. A figure shows “Unavailable” when no value could be measured; none are estimated.</p>
      </section>

      {id === "loadgenerator" && <LoadGenCard />}

      <div className="grid gap-5 lg:grid-cols-2">
        <Card title="Pods" hint="Read from the Kubernetes cluster.">
          {!cluster.data ? (cluster.isError ? <p className="text-[14px] text-dim">Unavailable: the cluster could not be read.</p> : <Skeleton className="h-24" />) : !k ? <p className="text-[14px] text-dim">Unavailable: this service is not a Kubernetes workload TRACE can see.</p> : (
            <>
              <p className="mb-2 text-[14px]"><b>{k.available} of {k.desired}</b> ready · {k.restarts ? `${k.restarts} restart${k.restarts === 1 ? "" : "s"}` : "no restarts"}</p>
              <ul className="divide-y divide-line rounded-xl border border-line">{k.pods.map((p) => (
                <li key={p.name} className="flex flex-wrap items-center gap-x-3 gap-y-0.5 px-3 py-2.5 text-[13.5px]"><span className={cn("size-2.5 shrink-0 rounded-full", p.ready ? "bg-[#22b573]" : "bg-crit")} /><span className="id min-w-0 flex-1 truncate" title={p.name}>{p.name}</span><span className="text-dim">{p.reason ?? p.phase}{p.restarts ? ` · ${p.restarts} restarts` : ""}</span></li>))}</ul>
            </>
          )}
        </Card>
        <Card title="Dependencies" hint="From the declared architecture, checked against traces.">
          <div className="space-y-4"><div><h3 className="mb-1.5 text-[13px] font-semibold text-muted">Calls (downstream)</h3>{node ? dep(node.callees, "out") : <Skeleton className="h-16" />}</div>
            <div><h3 className="mb-1.5 text-[13px] font-semibold text-muted">Called by (upstream)</h3>{node ? dep(node.callers, "in") : <Skeleton className="h-16" />}</div></div>
        </Card>
      </div>

      <Card title="Recent incidents" hint={mine.length ? "Incidents where this service is the origin or is involved." : undefined}>
        {!incidents.data ? <Skeleton className="h-20" /> : !mine.length ? <p className="text-[14px] text-muted">No incident has involved this service.</p> : (
          <ul className="divide-y divide-line">{mine.slice(0, 6).map((i) => (
            <li key={i.id}><Link href={`/incidents/${i.id}`} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-3 hover:bg-tint"><span className="id w-16 shrink-0 text-muted">{i.id}</span><span className="min-w-0 flex-1 font-semibold">{i.title}{i.service !== id && <span className="ml-2 text-[12.5px] font-normal text-dim">involved, origin {label(i.service)}</span>}</span><SeverityStatus severity={i.severity} /><IncidentState status={i.status} /><span className="text-[12.5px] text-dim">{ago(i.first_detected_at)}</span></Link></li>))}</ul>
        )}
      </Card>

      <section aria-label="Evidence" className="space-y-5">
        <div><h2 className="text-[19px] font-bold">Evidence for this service</h2>
          <p className="text-[13.5px] text-muted">TRACE collects logs, traces, metrics and cluster events when it investigates an incident. These are the records retrieved for this service{incs.length ? <>, from {incs.map((x, i) => <span key={x}>{i ? ", " : ""}<Link href={`/incidents/${x}?tab=evidence`} className="font-semibold text-accent hover:underline">{x}</Link></span>)}</> : ""}. There is no live log tail.</p></div>
        {evLoading ? <Skeleton className="h-32" /> : (
          <div className="grid gap-5 lg:grid-cols-2 [&>*]:min-w-0">
            <Card title={`Recent logs (${logs.length})`}>{logs.length ? <EvidenceList items={logs} /> : <p className="text-[14px] text-dim">Unavailable: no log lines have been retrieved for this service{evidence.length ? "" : ", because no investigation has collected evidence for it yet"}.</p>}</Card>
            <Card title={`Related traces (${traces.length})`}>{traces.length ? <EvidenceList items={traces} /> : <p className="text-[14px] text-dim">Unavailable: no traces have been retrieved for this service{evidence.length ? "" : ", because no investigation has collected evidence for it yet"}.</p>}</Card>
            {other.length > 0 && <Card title={`Metrics and cluster events (${other.length})`} className="lg:col-span-2"><p className="mb-2 text-[12.5px] text-dim">{(["prometheus", "kubernetes"] as const).map((s) => `${SOURCE_LABEL[s].short} ${other.filter((e) => e.source === s).length}`).join(" · ")}</p><EvidenceList items={other} /></Card>}
          </div>
        )}
      </section>
    </div>
  );
}
