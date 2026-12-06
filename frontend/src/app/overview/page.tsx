"use client";
import { ErrorState, PageHeader, Panel, Stat } from "@/components/ui/primitives";
import { ActivityFeed, MetricPanel, SourcesPanel, WorkerPanel } from "@/components/domain/shared";
import { useOverview, useTimeseries } from "@/lib/hooks";
import { ago } from "@/lib/utils";

export default function OverviewPage() {
  const { data, error, isLoading } = useOverview();
  const err = useTimeseries("error_rate");
  const lat = useTimeseries("latency_p95");
  const thr = useTimeseries("throughput");
  const cpu = useTimeseries("cpu");
  const mem = useTimeseries("memory");
  const s = data?.services;

  return (
    <>
      <PageHeader title="Command center" subtitle={data ? `${data.application} · ${data.environment} · refreshed ${ago(data.generated_at)}` : "Health of the monitored environment"} />
      {error && <div className="mb-4"><ErrorState title="TRACE backend unreachable" error={error} /></div>}

      <div className="grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-8">
        <Stat label="Services" value={s?.total ?? "—"} loading={isLoading} />
        <Stat label="Healthy" value={s?.healthy ?? "—"} tone="ok" loading={isLoading} />
        <Stat label="Degraded" value={s?.degraded ?? "—"} tone={s?.degraded ? "warn" : "neutral"} loading={isLoading} />
        <Stat label="Failing" value={s?.failing ?? "—"} tone={s?.failing ? "crit" : "neutral"} loading={isLoading} />
        <Stat label="Unknown" value={s?.unknown ?? "—"} sub="no telemetry" loading={isLoading} />
        <Stat label="Active incidents" value={data?.incidents.active ?? "—"} loading={isLoading} />
        <Stat label="Critical" value={data?.incidents.critical ?? "—"} tone={data?.incidents.critical ? "crit" : "neutral"} loading={isLoading} />
        <Stat label="Alerts today" value={data?.incidents.alerts_today ?? "—"} sub="UTC day" loading={isLoading} />
      </div>

      <div className="mt-3 grid gap-3 lg:grid-cols-[1fr_1fr_1.3fr]">
        <WorkerPanel worker={data?.worker} />
        <SourcesPanel sources={data?.sources} />
        <Panel title="Service health" bodyClassName="space-y-3">
          {s ? (
            <>
              <div className="flex h-2 overflow-hidden rounded-full bg-raised">
                {([["healthy", "bg-ok"], ["degraded", "bg-warn"], ["failing", "bg-crit"], ["unknown", "bg-line-strong"]] as const).map(([k, c]) =>
                  s[k] > 0 ? <div key={k} className={c} style={{ width: `${(s[k] / s.total) * 100}%` }} /> : null)}
              </div>
              <p className="text-[12px] text-muted">
                {s.unknown === s.total
                  ? "Every service is UNKNOWN: no telemetry has been reported yet. Unknown is never displayed as healthy."
                  : `${s.healthy} healthy · ${s.degraded} degraded · ${s.failing} failing · ${s.unknown} unknown`}
              </p>
            </>
          ) : <div className="skeleton h-10" />}
        </Panel>
      </div>

      <div className="mt-3 grid gap-3 lg:grid-cols-3">
        <MetricPanel title="Error rate" series={err.data} />
        <MetricPanel title="Request latency (p95)" series={lat.data} />
        <MetricPanel title="Request throughput" series={thr.data} />
      </div>
      <div className="mt-3 grid gap-3 lg:grid-cols-2">
        <MetricPanel title="CPU utilization" series={cpu.data} />
        <MetricPanel title="Memory utilization" series={mem.data} />
      </div>

      <div className="mt-3"><ActivityFeed items={data?.recent_activity} /></div>
    </>
  );
}
