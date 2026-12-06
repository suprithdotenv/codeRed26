"use client";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useMemo, useState } from "react";
import { Search } from "lucide-react";
import { TopologyMap } from "@/components/domain/TopologyMap";
import { Drawer } from "@/components/ui/overlay";
import { Empty, HealthStatus, PageHead, Problem, Section, Segmented, Sheet, Skeleton, Status, Tag, healthTone } from "@/components/ui/primitives";
import { useEdgeCheck, useMedia, useService, useTopology } from "@/lib/hooks";
import type { ServiceNode } from "@/lib/types";
import { fmtNum } from "@/lib/utils";

function Detail({ id, onPick, onClose }: { id: string; onPick: (id: string) => void; onClose: () => void }) {
  const { data, isLoading, error } = useService(id);
  const chips = (ids: string[]) => ids.length
    ? <div className="flex flex-wrap gap-1.5">{ids.map((c) => <button key={c} onClick={() => onPick(c)} className="rounded-md bg-tint px-2 py-1 text-[13px] hover:bg-hover">{c}</button>)}</div>
    : <p className="text-[13.5px] text-dim">None</p>;
  return (
    <Drawer title={data?.node.label ?? id} onClose={onClose}>
      {isLoading ? <Skeleton className="h-64" /> : error ? <Problem error={error} /> : data && (
        <div className="space-y-7">
          <div>
            <HealthStatus health={data.node.health} />
            <p className="mt-1.5 text-[14px] text-muted">{data.node.health_reason}</p>
            <p className="t-meta mt-1"><span className="id">{data.node.id}</span>{data.node.language ? `, ${data.node.language}` : ""}</p>
          </div>
          <div>
            <h3 className="t-h2 mb-2.5">Right now</h3>
            <dl className="divide-y divide-line border-y border-line">
              {data.metrics.map((m) => (
                <div key={m.name} className="flex items-baseline justify-between py-2.5 text-[14px]">
                  <dt className="text-muted">{m.name}</dt>
                  <dd className="num">{m.value != null ? <>{fmtNum(m.value, 2)} <span className="text-dim">{m.unit}</span>{m.baseline != null && <span className="t-meta ml-2">usually {fmtNum(m.baseline, 2)}</span>}</> : <span className="text-dim" title={m.unavailable_reason ?? ""}>Not available</span>}</dd>
                </div>
              ))}
            </dl>
            {data.metrics.find((m) => m.unavailable_reason) && <p className="t-meta mt-2">{data.metrics.find((m) => m.unavailable_reason)?.unavailable_reason}</p>}
          </div>
          <div className="space-y-4">
            <div><h3 className="t-h2 mb-2">Depends on</h3>{chips(data.node.callees)}</div>
            <div><h3 className="t-h2 mb-2">Used by</h3>{chips(data.node.callers)}</div>
          </div>
          <div>
            <h3 className="t-h2 mb-2">Incidents</h3>
            {data.incidents.length ? <div className="flex flex-wrap gap-2">{data.incidents.map((i) => <Link key={i} href={`/incidents/${i}`} className="id rounded-md bg-crit-soft px-2 py-1 text-crit hover:underline">{i}</Link>)}</div> : <p className="text-[13.5px] text-dim">No active incidents.</p>}
          </div>
          <Link href={`/monitoring?service=${data.node.id}`} className="btn btn-secondary w-full">See live metrics</Link>
        </div>
      )}
    </Drawer>
  );
}

function ServiceRow({ n, onOpen }: { n: ServiceNode; onOpen: () => void }) {
  return (
    <li>
      <button onClick={onOpen} className="group grid w-full grid-cols-[18px_minmax(0,1fr)_auto] items-center gap-x-3 py-3.5 text-left">
        <Status tone={healthTone(n.health)} className="[&>span:last-child]:sr-only">{n.health}</Status>
        <span className="min-w-0">
          <span className="block text-[14.5px] font-medium group-hover:text-accent">{n.label}</span>
          <span className="block truncate text-[13px] text-muted">{n.health_reason}</span>
        </span>
        <span className="t-meta hidden text-right sm:block">{n.callees.length} {n.callees.length === 1 ? "dependency" : "dependencies"}</span>
      </button>
    </li>
  );
}

export default function ServicesPage() {
  const router = useRouter();
  const path = usePathname();
  const q = useSearchParams();
  const sel = q.get("s");
  const phone = useMedia("(max-width: 639px)");
  const view = q.get("view") === "map" && !phone ? "map" : "list";
  const { data, error, isLoading } = useTopology();
  const edges = useEdgeCheck();
  const [filter, setFilter] = useState<"all" | "attention">("all");
  const [text, setText] = useState("");
  const observed = edges.data ? Object.fromEntries(edges.data.edges.map((e) => [`${e.source}->${e.target}`, e.observed])) : undefined;

  const go = (next: Record<string, string | null>) => {
    const p = new URLSearchParams(q.toString());
    Object.entries(next).forEach(([k, v]) => (v == null ? p.delete(k) : p.set(k, v)));
    router.replace(`${path}${p.size ? `?${p}` : ""}`, { scroll: false });
  };
  const rows = useMemo(() => (data?.nodes ?? [])
    .filter((n) => (filter === "all" || n.health === "failing" || n.health === "degraded") && (!text || `${n.label} ${n.id}`.toLowerCase().includes(text.toLowerCase())))
    .sort((a, b) => ["failing", "degraded", "unknown", "healthy"].indexOf(a.health) - ["failing", "degraded", "unknown", "healthy"].indexOf(b.health) || a.label.localeCompare(b.label)), [data, filter, text]);
  const unseen = edges.data?.edges.filter((e) => !e.observed) ?? [];

  return (
    <>
      <PageHead title="Services" lede={data ? `${data.nodes.length} services in ${data.application}. Pick one to see how it is doing and what it depends on.` : "Every service TRACE watches, and how they depend on each other."}
        actions={phone ? undefined : <Segmented label="View" value={view} onChange={(v) => go({ view: v === "map" ? "map" : null })} options={[{ id: "list", label: "List" }, { id: "map", label: "Map" }]} />} />
      {error ? <Problem error={error} /> : view === "list" ? (
        <>
          <div className="mb-4 flex flex-wrap items-center gap-3">
            <div className="relative w-full max-w-xs"><Search className="pointer-events-none absolute left-3 top-[10px] size-4 text-dim" />
              <input className="input pl-9" aria-label="Search services" placeholder="Search services" value={text} onChange={(e) => setText(e.target.value)} /></div>
            <Segmented label="Filter" value={filter} onChange={setFilter} options={[{ id: "all", label: "All" }, { id: "attention", label: "Needs attention" }]} />
          </div>
          {isLoading ? <Skeleton className="h-72" /> : !rows.length ? <Empty title={filter === "attention" ? "Nothing needs attention" : "No services match"}>{filter === "attention" ? "Every service with telemetry is healthy." : "Try a different search."}</Empty> : (
            <ul className="divide-y divide-line border-y border-line">{rows.map((n) => <ServiceRow key={n.id} n={n} onOpen={() => go({ s: n.id })} />)}</ul>
          )}
        </>
      ) : (
        <Section>
          <Sheet className="overflow-hidden">{!data ? <Skeleton className="m-4 h-[480px]" /> : <TopologyMap topology={data} selected={sel} onSelect={(id) => go({ s: id })} observed={observed} controls height={520} />}</Sheet>
          <div className="t-meta mt-3 flex flex-wrap items-center gap-x-5 gap-y-1">
            <span>Solid lines were seen in traces. Dashed lines come from the declared topology and were not seen.</span>
            {data && !data.verified && <Tag tone="warn">Partly verified</Tag>}
          </div>
          {unseen.length > 0 && (
            <details className="mt-3 text-[13.5px] text-muted"><summary className="cursor-pointer text-accent">{unseen.length} declared dependencies not seen in traces</summary>
              <ul className="mt-2 space-y-1.5">{unseen.map((e) => <li key={`${e.source}${e.target}`}><span className="text-fg">{e.source} to {e.target}</span>: {e.reason_unobserved}. This is a telemetry gap, not proof the call never happens.</li>)}</ul></details>
          )}
        </Section>
      )}
      {sel && <Detail id={sel} onPick={(id) => go({ s: id })} onClose={() => go({ s: null })} />}
    </>
  );
}
