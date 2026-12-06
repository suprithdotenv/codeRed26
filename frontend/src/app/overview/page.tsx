"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Radio } from "lucide-react";
import { Notice, PageHead, Problem, Section, Sheet, Skeleton, Status } from "@/components/ui/primitives";
import { Rail, RailItem } from "@/components/ui/thread";
import { TopologyMap } from "@/components/domain/TopologyMap";
import { TimeSeriesChart } from "@/components/charts/TimeSeriesChart";
import { SourceStatus } from "@/components/ui/primitives";
import { useIncidents, useMedia, useOverview, useTimeseries, useTopology } from "@/lib/hooks";
import { bySeverityThenRecent, isActive, nextAction, SEV_BAR } from "@/lib/incident";
import { ago, cn, fmtNum, fmtTime, span } from "@/lib/utils";

const list = (xs: string[]) => (xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);
const plural = (n: number, one: string, many: string) => (n === 1 ? one : many);

function headline(s: NonNullable<ReturnType<typeof useOverview>["data"]>["services"], active: number) {
  if (s.total > 0 && s.unknown === s.total) return "No telemetry has arrived yet";
  if (s.failing > 0 && s.degraded > 0) return `${s.failing} ${plural(s.failing, "service is", "services are")} failing and ${s.degraded} ${plural(s.degraded, "is", "are")} degraded`;
  if (s.failing > 0) return `${s.failing} ${plural(s.failing, "service is", "services are")} failing`;
  if (s.degraded > 0) return `${s.degraded} ${plural(s.degraded, "service is", "services are")} degraded`;
  if (active > 0) return `Services look healthy, with ${active} open ${plural(active, "incident", "incidents")}`;
  return `All ${s.healthy} monitored services are healthy`;
}

export default function OverviewPage() {
  const router = useRouter();
  const phone = useMedia("(max-width: 639px)");
  const ov = useOverview();
  const topo = useTopology();
  const incs = useIncidents();
  const lat = useTimeseries("latency_p95");
  const err = useTimeseries("error_rate");

  const active = (incs.data?.items ?? []).filter(isActive).sort(bySeverityThenRecent);
  const o = ov.data;
  const nodes = topo.data?.nodes ?? [];
  const origins = nodes.filter((n) => n.is_suspected_origin).map((n) => n.label);
  const trouble = nodes.filter((n) => n.health === "failing" || n.health === "degraded").map((n) => n.label);
  const top = active[0];

  if (ov.error) return <><PageHead title="Overview" /><Problem title="TRACE backend unreachable" error={ov.error} /></>;

  return (
    <>
      <PageHead
        meta={o ? `${o.application} in ${o.environment}, updated ${ago(o.generated_at)}` : "Loading"}
        title={o ? headline(o.services, active.length) : "Reading the system"}
        lede={o ? (origins.length ? <>The likely {plural(origins.length, "origin is", "origins are")} {list(origins)}. Services that call {plural(origins.length, "it", "them")} are affected, and the map shows how.</>
          : trouble.length ? <>Look first at {list(trouble.slice(0, 3))}{trouble.length > 3 ? `, and ${trouble.length - 3} more` : ""}. The map shows how they connect to everything else.</>
          : o.services.unknown === o.services.total ? "Services are shown as unknown, never as healthy, until their telemetry arrives."
            : "Nothing needs attention right now. Anomaly detection keeps watching every 30 seconds.") : undefined}
        actions={top && <Link href={`/incidents/${top.id}`} className="btn btn-primary">Open {top.id}</Link>} />

      {o && o.worker.state !== "running" && (
        <div className="mb-6"><Notice icon={Radio}>{o.worker.state === "stale" ? "The monitoring worker has stopped reporting, so no new anomalies are being detected." : "The monitoring worker has not started. Start it with python -m app.worker."}</Notice></div>
      )}

      {phone ? (
        <Section title="Services in trouble" hint="The full dependency map needs a wider screen.">
          {!topo.data ? <Skeleton className="h-40" /> : !nodes.some((n) => n.health !== "healthy") ? <p className="text-[14px] text-muted">Every service is healthy.</p> : (
            <ul className="divide-y divide-line border-y border-line">{nodes.filter((n) => n.health !== "healthy").map((n) => (
              <li key={n.id}><Link href={`/services?s=${n.id}`} className="flex items-center justify-between gap-3 py-3">
                <span className="font-medium">{n.label}</span>
                <span className={cn("text-[13px]", n.is_suspected_origin ? "text-crit" : n.health === "failing" ? "text-crit" : "text-warn")}>{n.is_suspected_origin ? "Likely origin" : n.is_downstream_affected ? "Affected" : n.health === "unknown" ? "No telemetry" : n.health}</span></Link></li>))}</ul>
          )}
        </Section>
      ) : (
      <Section title="How services depend on each other" hint="Hover a service to trace its callers and callees. Select one to open it.">
        <Sheet className="overflow-hidden">
          {!topo.data ? <Skeleton className="m-4 h-[400px]" /> : <TopologyMap topology={topo.data} height={440} onSelect={(id) => router.push(`/services?s=${id}`)} />}
        </Sheet>
        <ul className="t-meta mt-3 flex flex-wrap gap-x-5 gap-y-1" aria-label="Map legend">
          <li><Status tone="ok">Healthy</Status></li><li><Status tone="warn">Degraded</Status></li><li><Status tone="crit">Failing</Status></li><li><Status tone="neutral">No telemetry</Status></li>
        </ul>
      </Section>
      )}

      <div className="mt-12 grid gap-12 lg:grid-cols-2">
        <Section title="Needs attention">
          {incs.isLoading ? <Skeleton className="h-40" /> : incs.error ? <Problem error={incs.error} /> : !active.length ? (
            <p className="text-[14px] text-muted">No open incidents. When the detector groups related alerts into an incident it appears here.</p>
          ) : (
            <ul className="divide-y divide-line border-y border-line">
              {active.slice(0, 4).map((i) => (
                <li key={i.id}>
                  <Link href={`/incidents/${i.id}`} className="group flex gap-3 py-3.5">
                    <span className={cn("mt-1 w-[3px] shrink-0 self-stretch rounded-full", SEV_BAR[i.severity])} />
                    <span className="min-w-0 flex-1">
                      <span className="block text-[14.5px] font-medium leading-snug group-hover:text-accent">{i.title}</span>
                      <span className="t-meta mt-0.5 block"><span className="id">{i.id}</span> on {i.service}, open for {span(i.first_detected_at)}</span>
                      <span className="mt-1 block text-[13px] text-muted">{nextAction(i)}</span>
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
          <Link href="/incidents" className="mt-3 inline-block text-[13.5px] text-accent hover:underline">See all incidents</Link>
        </Section>

        <Section title="What happened recently">
          {!o ? <Skeleton className="h-40" /> : !o.recent_activity.length ? <p className="text-[14px] text-muted">No alerts have been recorded yet.</p> : (
            <Rail>
              {o.recent_activity.slice(0, 5).map((a, i) => (
                <RailItem key={i} dot={a.severity === "critical" ? "crit" : "quiet"}>
                  <Link href={`/incidents/${a.incident_id}`} className="group block">
                    <div className="text-[14px] group-hover:text-accent">{a.title}</div>
                    <div className="t-meta">{a.detail} <span className="mx-0.5">at</span> <span className="num">{fmtTime(a.at)}</span></div>
                  </Link>
                </RailItem>
              ))}
            </Rail>
          )}
        </Section>
      </div>

      <Section title="Last hour" className="mt-12">
        <div className="grid gap-x-10 gap-y-6 sm:grid-cols-2">
          {[["Request latency, p95", lat.data, "accent"], ["Error rate", err.data, "crit"]].map(([label, s, tone]) => {
            const series = s as typeof lat.data;
            return (
              <div key={label as string}>
                <div className="flex items-baseline justify-between"><span className="text-[13.5px] text-muted">{label as string}</span>
                  <span className="num text-[15px] font-medium">{series?.current != null ? `${fmtNum(series.current, series.current < 10 ? 2 : 0)} ${series.unit}` : "no data"}</span></div>
                <TimeSeriesChart series={series} height={84} tone={tone as "accent" | "crit"} />
              </div>
            );
          })}
        </div>
      </Section>

      {o && (
        <footer className="t-meta mt-12 flex flex-wrap items-center gap-x-6 gap-y-2 border-t border-line pt-5">
          <span>Telemetry sources</span>
          {o.sources.map((s) => <span key={s.source} className="inline-flex items-center gap-2"><span className="capitalize text-muted">{s.source}</span><SourceStatus state={s.state} /></span>)}
        </footer>
      )}
    </>
  );
}
