"use client";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useMemo, useState } from "react";
import { ArrowDownUp, Boxes, CheckCircle2, CircleDashed, Search, Siren, TriangleAlert } from "lucide-react";
import { Drawer } from "@/components/ui/overlay";
import { Card, Empty, HealthStatus, Notice, PageHead, Problem, Segmented, Skeleton, StatTile } from "@/components/ui/primitives";
import { ServiceIcon } from "@/components/command/ServiceIcon";
import { ServicesPie, sliceKind, type PieDatum } from "@/components/service/ServicesPie";
import { KindChip, SelectedLine } from "@/components/service/SelectedLine";
import { useMedia, useMonitoring, useService, useTopology } from "@/lib/hooks";
import type { ServiceHealth, ServiceNode } from "@/lib/types";
import { cn, fmtNum } from "@/lib/utils";

type View = "pie" | "list";
type Filter = "all" | ServiceHealth | "attention";
type Sort = "state" | "name" | "latency" | "deps";
const HEALTH_RANK: Record<ServiceHealth, number> = { failing: 0, degraded: 1, unknown: 2, healthy: 3 };
const shortLabel = (n: ServiceNode) => (n.id === "loadgenerator" ? "Load generator" : n.label);

function Detail({ id, onPick, onClose }: { id: string; onPick: (id: string) => void; onClose: () => void }) {
  const { data, isLoading, error } = useService(id);
  const chips = (ids: string[]) => ids.length
    ? <div className="flex flex-wrap gap-1.5">{ids.map((c) => <button key={c} onClick={() => onPick(c)} className="rounded-lg border border-line bg-surface px-2 py-1 text-[13px] hover:border-aqua hover:bg-tint">{c}</button>)}</div>
    : <p className="text-[13.5px] text-dim">None</p>;
  return (
    <Drawer title={data?.node.label ?? id} onClose={onClose}>
      {isLoading ? <Skeleton className="h-64" /> : error ? <Problem error={error} /> : data && (
        <div className="space-y-6">
          <div>
            <KindChip kind={sliceKind(data.node)} />
            <p className="mt-2 text-[14px] text-muted">{data.node.health_reason}</p>
            <p className="t-meta mt-1"><span className="id">{data.node.id}</span>{data.node.language ? `, ${data.node.language}` : ""}</p>
          </div>
          <div>
            <h3 className="t-kicker mb-2">Right now</h3>
            <dl className="divide-y divide-line rounded-xl border border-line px-3">
              {data.metrics.map((m) => (
                <div key={m.name} className="flex items-baseline justify-between gap-3 py-2.5 text-[14px]">
                  <dt className="text-muted">{m.name}</dt>
                  <dd className="num text-right">{m.value != null ? <>{fmtNum(m.value, 2)} <span className="text-dim">{m.unit}</span>{m.baseline != null && <span className="t-meta ml-2">usually {fmtNum(m.baseline, 2)}</span>}</> : <span className="text-dim" title={m.unavailable_reason ?? ""}>Not available</span>}</dd>
                </div>
              ))}
            </dl>
            {data.metrics.find((m) => m.unavailable_reason) && <p className="t-meta mt-2">{data.metrics.find((m) => m.unavailable_reason)?.unavailable_reason}</p>}
          </div>
          <div className="space-y-4">
            <div><h3 className="t-kicker mb-2">Depends on</h3>{chips(data.node.callees)}</div>
            <div><h3 className="t-kicker mb-2">Used by</h3>{chips(data.node.callers)}</div>
          </div>
          <div>
            <h3 className="t-kicker mb-2">Incidents</h3>
            {data.incidents.length ? <div className="flex flex-wrap gap-2">{data.incidents.map((i) => <Link key={i} href={`/incidents/${i}`} className="id rounded-md bg-crit-soft px-2 py-1 text-crit hover:underline">{i}</Link>)}</div> : <p className="text-[13.5px] text-dim">No active incidents.</p>}
          </div>
          <div className="grid gap-2 sm:grid-cols-2">
            <Link href={`/services/${data.node.id}`} className="btn btn-primary w-full">Open service page</Link>
            <Link href={`/monitoring?service=${data.node.id}`} className="btn btn-secondary w-full">See live metrics</Link>
          </div>
        </div>
      )}
    </Drawer>
  );
}

/** One card per service, for the pie view. */
function HealthCard({ d, on, onOpen }: { d: PieDatum; on: boolean; onOpen: () => void }) {
  return (
    <li>
      <button type="button" onClick={onOpen} aria-pressed={on} className={cn("card flex h-full w-full flex-col gap-2 p-3.5 text-left transition-shadow hover:shadow-lift", on && "border-aqua ring-2 ring-aqua/30")}>
        <span className="flex items-center gap-2.5"><span className="grid size-8 shrink-0 place-items-center rounded-lg bg-accent-soft text-accent"><ServiceIcon node={d.node} className="size-4" /></span><span className="min-w-0 flex-1 truncate text-[14.5px] font-bold">{d.label}</span></span>
        <span className="self-start"><KindChip kind={d.kind} /></span>
        <span className="line-clamp-2 text-[12.5px] text-muted">{d.node.health_reason}</span>
        <span className="mt-auto flex items-center justify-between gap-2 border-t border-line pt-2 text-[12.5px] text-dim"><span className="num">{d.latency != null ? `p95 ${fmtNum(d.latency, d.latency < 10 ? 1 : 0)} ms` : "p95 no data"}</span><span>{d.node.callees.length} deps · {d.node.callers.length} callers</span></span>
      </button>
    </li>
  );
}

export default function ServicesPage() {
  const router = useRouter(); const path = usePathname(); const q = useSearchParams();
  const sel = q.get("s");
  const phone = useMedia("(max-width: 639px)");
  const rawView = q.get("view");
  const healthParam = q.get("health");
  // ?view=map (from older links) falls back to the pie: the map view was removed; the dependency map lives on Overview.
  const view: View = rawView === "list" || (!rawView && healthParam) ? "list" : "pie";
  const filter: Filter = (["healthy", "degraded", "failing", "unknown", "attention"].includes(healthParam ?? "") ? healthParam : "all") as Filter;
  const { data, error, isLoading } = useTopology();
  const mon = useMonitoring();
  const [text, setText] = useState("");
  const [sort, setSort] = useState<Sort>("state");
  const [picked, setPicked] = useState<string | null>(null);

  const go = (next: Record<string, string | null>) => {
    const p = new URLSearchParams(q.toString());
    Object.entries(next).forEach(([k, v]) => (v == null ? p.delete(k) : p.set(k, v)));
    router.replace(`${path}${p.size ? `?${p}` : ""}`, { scroll: false });
  };
  const nodes = useMemo(() => data?.nodes ?? [], [data]);
  /** p95 latency per service, only where Prometheus actually returned a value. */
  const latency = useMemo(() => {
    const m: Record<string, number | null> = {};
    for (const s of mon.data?.services ?? []) { const c = s.metrics.latency_p95; m[s.service] = c && c.state === "OK" && c.value != null ? c.value : null; }
    return m;
  }, [mon.data]);
  const pie: PieDatum[] = useMemo(() => nodes.map((n) => ({ node: n, kind: sliceKind(n), latency: latency[n.id] ?? null, label: shortLabel(n) })), [nodes, latency]);
  const count = (h: ServiceHealth) => nodes.filter((n) => n.health === h).length;
  const attention = pie.filter((d) => d.kind === "failing" || d.kind === "degraded").length;      // the same count as the Failing and Degraded tiles
  const worst = pie.find((d) => d.kind === "failing") ?? pie.find((d) => d.kind === "degraded");
  const shownId = picked ?? worst?.node.id ?? null;

  const match = (n: ServiceNode) => (filter === "all" || (filter === "attention" ? n.health === "failing" || n.health === "degraded" : n.health === filter))
    && (!text || `${n.label} ${n.id}`.toLowerCase().includes(text.toLowerCase()));
  const rows = useMemo(() => nodes.filter(match).sort((a, b) =>
    sort === "name" ? a.label.localeCompare(b.label)
      : sort === "latency" ? (latency[b.id] ?? -1) - (latency[a.id] ?? -1)
        : sort === "deps" ? b.callees.length - a.callees.length || a.label.localeCompare(b.label)
          : HEALTH_RANK[a.health] - HEALTH_RANK[b.health] || Number(b.is_suspected_origin) - Number(a.is_suspected_origin) || a.label.localeCompare(b.label)),
  // eslint-disable-next-line react-hooks/exhaustive-deps
  [nodes, filter, text, sort, latency]);
  /** A health filter applies to the list, so choosing one shows the list. */
  const setFilter = (f: Filter) => go({ health: f === "all" ? null : f, view: "list" });

  return (
    <>
      <PageHead title="Services" lede={data ? `${nodes.length} services in ${data.application}. Health follows incidents that are still receiving alerts, and a service without telemetry is shown as unknown, never as healthy.` : "Every service TRACE watches, and how they depend on each other."}
        actions={<Segmented label="View" value={view} onChange={(v) => go(v === "pie" ? { view: null, health: null } : { view: v })} options={[{ id: "pie", label: "Pie" }, { id: "list", label: "List" }]} />} />

      {error ? <Problem title="Could not load the services" error={error} /> : (
        <>
          <section aria-label="Service health counts" className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
            <StatTile dark icon={Boxes} label="Services" value={nodes.length || "—"} sub={data?.verified ? "topology verified" : "topology partly verified"} loading={isLoading} />
            <FilterTile icon={CheckCircle2} tone="ok" label="Healthy" n={count("healthy")} on={filter === "healthy"} onClick={() => setFilter(filter === "healthy" ? "all" : "healthy")} loading={isLoading} />
            <FilterTile icon={TriangleAlert} tone="warn" label="Degraded" n={count("degraded")} on={filter === "degraded"} onClick={() => setFilter(filter === "degraded" ? "all" : "degraded")} loading={isLoading} />
            <FilterTile icon={Siren} tone="crit" label="Failing" n={count("failing")} on={filter === "failing"} onClick={() => setFilter(filter === "failing" ? "all" : "failing")} loading={isLoading} />
            <FilterTile icon={CircleDashed} tone="neutral" label="No telemetry" n={count("unknown")} on={filter === "unknown"} onClick={() => setFilter(filter === "unknown" ? "all" : "unknown")} loading={isLoading} />
          </section>

          {view === "pie" && (
            <>
              <Card flush label="Services pie">
                <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 border-b border-line px-5 py-3.5">
                  <ul className="flex flex-wrap items-center gap-x-5 gap-y-1.5 text-[13.5px] font-semibold">
                    <li className="inline-flex items-center gap-2"><span className="size-3 rounded-full border-2 border-crit" />Needs attention ({attention})</li>
                    <li className="inline-flex items-center gap-2"><span className="size-3 rounded-full border-2 border-ok-bright" />Healthy ({count("healthy")})</li>
                    {count("unknown") > 0 && <li className="inline-flex items-center gap-2"><span className="size-3 rounded-full border-2 border-line-strong" />No telemetry ({count("unknown")})</li>}
                  </ul>
                  <span className="id hidden text-[12.5px] text-dim sm:block">Hover a slice to inspect its service line</span>
                </div>
                <div className="px-3 pt-2 sm:px-6">
                  {isLoading ? <Skeleton className="my-6 h-[360px]" /> : !nodes.length ? <Empty title="No services">The topology returned no services.</Empty> : (
                    <div className="mx-auto max-w-[980px]">
                      <ServicesPie data={pie} selected={shownId} onSelect={(id) => setPicked(id)} compact={phone}
                        centerFallback={{ kicker: pie.some((d) => d.kind === "failing") ? "Failing" : attention ? "Needs attention" : count("unknown") === nodes.length ? "No telemetry" : "All services", title: `${nodes.length} services`, sub: attention ? `${attention} need attention` : count("unknown") === nodes.length ? "health unknown" : "all healthy" }} />
                    </div>
                  )}
                </div>
                <div className="space-y-3 px-4 pb-4 sm:px-6 sm:pb-5">
                  <SelectedLine d={pie.find((d) => d.node.id === shownId)} onOpen={(id) => go({ s: id })} />
                  <p className="t-meta">Each slice is one service, so slice size encodes no metric. Labels show p95 latency from Prometheus where it was measured{mon.isError || mon.data?.problems.length ? "; it is unavailable right now, so every label reads “no data”" : ""}. Colour is each service’s own telemetry: red is failing, amber is degraded. Position in the call graph never colours a slice.</p>
                </div>
              </Card>
              <h2 className="t-h2 mb-3 mt-6">Service health</h2>
              <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4">
                {[...pie].sort((a, b) => HEALTH_RANK[a.node.health] - HEALTH_RANK[b.node.health] || a.label.localeCompare(b.label)).map((d) => <HealthCard key={d.node.id} d={d} on={d.node.id === shownId} onOpen={() => { setPicked(d.node.id); go({ s: d.node.id }); }} />)}
              </ul>
            </>
          )}

          {view === "list" && (
            <Card flush label="Service list">
              <div className="flex flex-wrap items-center gap-3 border-b border-line px-4 py-3">
                <div className="relative w-full max-w-xs"><Search className="pointer-events-none absolute left-3 top-[10px] size-4 text-dim" />
                  <input className="input pl-9" aria-label="Search services" placeholder="Search services" value={text} onChange={(e) => setText(e.target.value)} /></div>
                <Segmented label="Filter" value={filter === "attention" ? "attention" : filter === "all" ? "all" : "other"} onChange={(v) => setFilter(v === "other" ? "all" : (v as Filter))}
                  options={[{ id: "all", label: "All" }, { id: "attention", label: "Needs attention" }, ...(filter !== "all" && filter !== "attention" ? [{ id: "other", label: `Only ${filter === "unknown" ? "no telemetry" : filter}` }] : [])]} />
                <label className="ml-auto flex items-center gap-2 text-[13px] text-muted"><ArrowDownUp className="size-4" /><span className="sr-only sm:not-sr-only">Sort</span>
                  <select aria-label="Sort services" className="input w-auto" value={sort} onChange={(e) => setSort(e.target.value as Sort)}>
                    <option value="state">Worst state first</option><option value="name">Name</option><option value="latency">Highest p95 latency</option><option value="deps">Most dependencies</option></select></label>
              </div>
              {isLoading ? <div className="p-4"><Skeleton className="h-72" /></div> : !rows.length ? <div className="px-4"><Empty title={filter === "attention" ? "Nothing needs attention" : "No services match"}>{filter === "attention" ? "Every service with telemetry is healthy." : "Try a different search or filter."}</Empty></div> : (
                <>
                  <div className="hidden overflow-x-auto p-3 md:block">
                    <table className="tbl">
                      <thead><tr><th>Service</th><th>Health</th><th>Why</th><th className="text-right">p95 latency</th><th className="text-right">Calls</th><th className="text-right">Called by</th><th>Incidents</th></tr></thead>
                      <tbody>{rows.map((n) => (
                        <tr key={n.id} className="row-link" onClick={() => go({ s: n.id })}>
                          <td><button type="button" onClick={(e) => { e.stopPropagation(); go({ s: n.id }); }} className="flex items-center gap-2.5 text-left font-semibold hover:text-accent"><ServiceIcon node={n} className="size-4 text-accent" />{n.label}</button>{n.is_suspected_origin && <div className="mt-0.5 text-[12px] font-semibold text-crit">Likely origin</div>}</td>
                          <td><HealthStatus health={n.health} /></td>
                          <td className="max-w-[320px] text-[13px] text-muted">{n.health_reason}</td>
                          <td className="num text-right">{latency[n.id] != null ? `${fmtNum(latency[n.id]!, 0)} ms` : <span className="text-dim">no data</span>}</td>
                          <td className="num text-right">{n.callees.length}</td><td className="num text-right">{n.callers.length}</td>
                          <td>{n.active_incident_ids.length ? <span className="flex flex-wrap gap-1">{n.active_incident_ids.map((i) => <Link key={i} href={`/incidents/${i}`} onClick={(e) => e.stopPropagation()} className="id rounded bg-crit-soft px-1.5 py-0.5 text-crit hover:underline">{i}</Link>)}</span> : <span className="text-dim">—</span>}</td>
                        </tr>))}</tbody>
                    </table>
                  </div>
                  <ul className="divide-y divide-line md:hidden">{rows.map((n) => (
                    <li key={n.id}><button onClick={() => go({ s: n.id })} className="flex w-full items-start gap-3 px-4 py-3 text-left">
                      <ServiceIcon node={n} className="mt-0.5 size-5 shrink-0 text-accent" />
                      <span className="min-w-0 flex-1"><span className="flex items-center justify-between gap-2"><span className="font-semibold">{n.label}</span><HealthStatus health={n.health} /></span>
                        <span className="mt-0.5 block text-[13px] text-muted">{n.health_reason}</span>
                        <span className="t-meta mt-0.5 block">{latency[n.id] != null ? `p95 ${fmtNum(latency[n.id]!, 0)} ms · ` : ""}{n.callees.length} dependencies</span></span></button></li>))}</ul>
                </>
              )}
            </Card>
          )}

          {mon.isError && <div className="mt-4"><Notice>Latency figures are unavailable because the monitoring overview could not be read. Health is unaffected.</Notice></div>}
        </>
      )}
      {sel && <Detail id={sel} onPick={(id) => go({ s: id })} onClose={() => go({ s: null })} />}
    </>
  );
}

function FilterTile({ icon: Icon, tone, label, n, on, onClick, loading }: { icon: typeof Boxes; tone: "ok" | "warn" | "crit" | "neutral"; label: string; n: number; on: boolean; onClick: () => void; loading: boolean }) {
  const chip = { ok: "bg-ok-soft text-ok", warn: "bg-warn-soft text-warn", crit: "bg-crit-soft text-crit", neutral: "bg-tint text-muted" }[tone];
  return (
    <button type="button" onClick={onClick} aria-pressed={on} className={cn("card flex min-w-0 items-start justify-between gap-3 px-4 py-3.5 text-left transition-shadow hover:shadow-lift", on && "border-aqua ring-2 ring-aqua/30")}>
      <span className="min-w-0"><span className="block truncate text-[13px] font-medium text-muted">{label}</span>
        {loading ? <span className="skeleton mt-1.5 block h-7 w-12" /> : <span className="num mt-0.5 block text-[26px] font-bold leading-tight">{n}</span>}
        <span className="block text-[12.5px] text-dim">{on ? "Filtering the list" : "Show in list"}</span></span>
      <span className={cn("grid size-10 shrink-0 place-items-center rounded-xl", chip)}><Icon className="size-5" strokeWidth={1.9} /></span>
    </button>
  );
}
