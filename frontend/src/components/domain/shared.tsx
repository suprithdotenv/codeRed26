"use client";
import Link from "next/link";
import { ArrowUpRight, Radio } from "lucide-react";
import type { ActivityItem, SourceStatus, WorkerStatus, TimeSeries } from "@/lib/types";
import { Badge, Dot, EmptyState, Mono, Panel, SeverityBadge, SourceStateBadge, type Tone } from "@/components/ui/primitives";
import { TimeSeriesChart } from "@/components/charts/TimeSeriesChart";
import { ago, fmtNum, fmtTime } from "@/lib/utils";

export function WorkerPanel({ worker }: { worker?: WorkerStatus }) {
  const map: Record<string, { tone: Tone; label: string; note: string }> = {
    running: { tone: "ok", label: "Running", note: "Polling Prometheus on schedule" },
    stale: { tone: "warn", label: "Stale", note: "No successful poll within the staleness window" },
    never_started: { tone: "neutral", label: "Not started", note: "The monitoring worker has never reported. Start it with: python -m app.worker" },
  };
  const m = worker ? map[worker.state] : null;
  return (
    <Panel title="Monitoring worker" icon={Radio}>
      {!worker || !m ? <div className="skeleton h-16" /> : (
        <div className="space-y-2.5">
          <div className="flex items-center gap-2"><Dot tone={m.tone} pulse={worker.state === "running"} /><span className="text-[13px] font-medium">{m.label}</span>
            <span className="ml-auto text-[11.5px] text-dim">every {worker.interval_seconds}s</span></div>
          <p className="text-[12px] text-muted">{m.note}</p>
          <dl className="grid grid-cols-2 gap-2 border-t border-line pt-2.5 text-[11.5px]">
            <div><dt className="text-dim">Last poll</dt><dd className="num text-fg">{ago(worker.last_poll_at)}</dd></div>
            <div><dt className="text-dim">Last success</dt><dd className="num text-fg">{ago(worker.last_success_at)}</dd></div>
          </dl>
          {worker.last_error && <p className="rounded bg-crit/10 p-2 text-[11.5px] text-crit">{worker.last_error}</p>}
        </div>
      )}
    </Panel>
  );
}

export function SourcesPanel({ sources }: { sources?: SourceStatus[] }) {
  return (
    <Panel title="Telemetry sources" bodyClassName="p-0">
      {!sources ? <div className="p-3.5"><div className="skeleton h-24" /></div> : (
        <ul className="divide-y divide-line">
          {sources.map((s) => (
            <li key={s.source} className="flex items-center gap-3 px-3.5 py-2.5">
              <div className="w-20 text-[12.5px] font-medium capitalize">{s.source}</div>
              <SourceStateBadge state={s.state} />
              <div className="min-w-0 flex-1 truncate text-[11.5px] text-muted">{s.detail}</div>
              {s.latency_ms !== null && <Mono className="text-dim">{s.latency_ms} ms</Mono>}
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

export function ActivityFeed({ items }: { items?: ActivityItem[] }) {
  return (
    <Panel title="Recent incident activity" bodyClassName="p-0">
      {!items ? <div className="p-3.5"><div className="skeleton h-24" /></div> : items.length === 0 ? (
        <EmptyState title="No alerts recorded">Alerts from the monitoring worker or manual submissions appear here, newest first.</EmptyState>
      ) : (
        <ul className="divide-y divide-line">
          {items.map((a, i) => (
            <li key={i}>
              <Link href={`/incidents/${a.incident_id}`} className="group flex items-center gap-3 px-3.5 py-2.5 hover:bg-raised/60">
                <Mono className="w-14 text-dim">{fmtTime(a.at)}</Mono>
                <SeverityBadge severity={a.severity} />
                <div className="min-w-0 flex-1"><div className="truncate text-[12.5px] text-fg">{a.title}</div><div className="truncate text-[11.5px] text-muted">{a.detail}</div></div>
                <Badge>{a.incident_id}</Badge>
                <ArrowUpRight className="size-3.5 text-dim opacity-0 transition-opacity group-hover:opacity-100" />
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

export function MetricPanel({ series, title }: { series?: TimeSeries; title: string }) {
  const delta = series?.current != null && series.baseline ? ((series.current - series.baseline) / series.baseline) * 100 : null;
  return (
    <Panel title={title} actions={series && series.state !== "OK" ? <SourceStateBadge state={series.state} /> : undefined}>
      <div className="mb-2 flex items-baseline gap-2">
        <span className="num text-[22px] font-semibold">{series?.current != null ? fmtNum(series.current, 2) : "—"}</span>
        <span className="text-[11.5px] text-dim">{series?.unit}</span>
        {series?.baseline != null && (
          <span className="ml-auto text-[11.5px] text-muted">
            baseline <span className="num">{fmtNum(series.baseline, 2)}</span>
            {delta !== null && <span className={delta > 25 ? "ml-1.5 text-warn" : "ml-1.5 text-dim"}>{delta >= 0 ? "+" : ""}{delta.toFixed(0)}%</span>}
          </span>
        )}
      </div>
      <TimeSeriesChart series={series} />
      {series?.baseline != null && <p className="mt-1.5 text-[10.5px] text-dim">Dashed line: median of the visible window (a reference, not the learned normal range).</p>}
    </Panel>
  );
}
