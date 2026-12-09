"use client";
import Link from "next/link";
import { ArrowRight, Radio } from "lucide-react";
import { Card, Skeleton, SourceStatus, Status, type Tone } from "@/components/ui/primitives";
import { useAdminExperiments, useOverview } from "@/lib/hooks";
import { SEV_BAR } from "@/lib/incident";
import type { Experiment, IncidentSummary } from "@/lib/types";
import { ago, cn, fmtDur, fmtTime } from "@/lib/utils";

const More = ({ href, children }: { href: string; children: React.ReactNode }) => <Link href={href} className="inline-flex items-center gap-1 text-[13px] font-semibold text-accent hover:underline">{children}<ArrowRight className="size-3.5" /></Link>;

/** Detection activity: the latest alerts the worker raised, as /overview reports them. */
export function ActivityFeed() {
  const ov = useOverview(); const o = ov.data;
  return (
    <Card title="Detection activity" hint={o ? `${o.incidents.alerts_today} alert${o.incidents.alerts_today === 1 ? "" : "s"} today` : undefined} action={<More href="/incidents">Incidents</More>}>
      {!o ? (ov.isError ? <p className="text-[13.5px] text-dim">Unavailable: the overview could not be read.</p> : <Skeleton className="h-32" />) : !o.recent_activity.length ? <p className="text-[13.5px] text-muted">No alerts have been recorded yet. The worker raises one after three unusual checks in a row, or at once for a hard rule.</p> : (
        <ol className="relative space-y-3 before:absolute before:bottom-1 before:left-[4px] before:top-1.5 before:w-px before:bg-line">
          {o.recent_activity.slice(0, 6).map((a, i) => (
            <li key={i} className="relative pl-5">
              <span className={cn("absolute left-0 top-[6px] size-[9px] rounded-full ring-4 ring-surface", SEV_BAR[a.severity])} />
              <Link href={`/incidents/${a.incident_id}`} className="group block">
                <span className="block truncate text-[13.5px] font-semibold group-hover:text-accent">{a.title}</span>
                <span className="t-meta block truncate">{a.detail} · <span className="num">{fmtTime(a.at)}</span> · <span className="id">{a.incident_id}</span></span>
              </Link>
            </li>))}
        </ol>
      )}
    </Card>
  );
}

function expOutcome(e: Experiment): { tone: Tone; text: string } {
  if (e.status === "rollback_failed") return { tone: "crit", text: "Rollback failed" };
  if (e.status === "failed") return { tone: "crit", text: "Failed to start" };
  if (e.status === "injecting" || e.status === "running") return { tone: "warn", text: "Fault active" };
  if (e.status === "rolling_back") return { tone: "accent", text: "Rolling back" };
  if (e.recovery_status === "verified") return { tone: "ok", text: "Recovery verified" };
  if (e.recovery_status === "unverified") return { tone: "crit", text: "Recovery not verified" };
  return { tone: "neutral", text: "Rolled back" };
}

/** The latest fault experiments and what TRACE did about each, from the experiment history. */
export function ExperimentsFeed() {
  const h = useAdminExperiments(); const items = h.data?.items ?? [];
  return (
    <Card title="Recent experiments" hint={h.data ? `${items.length} in history` : undefined} action={<More href="/admin?tab=history">History</More>}>
      {h.isError ? <p className="text-[13.5px] text-dim">Unavailable: the experiment history could not be read.</p> : !h.data ? <Skeleton className="h-32" /> : !items.length ? <p className="text-[13.5px] text-muted">No experiment has been run. <Link href="/admin" className="font-semibold text-accent hover:underline">Run one</Link> to watch TRACE detect a real fault.</p> : (
        <ul className="divide-y divide-line">{items.slice(0, 4).map((e) => { const o = expOutcome(e); return (
          <li key={e.id} className="py-2.5 first:pt-0 last:pb-0">
            <div className="flex items-baseline justify-between gap-3"><span className="min-w-0 truncate text-[13.5px] font-semibold">{e.label} <span className="font-normal text-muted">on {e.target}</span></span><span className="id shrink-0 text-dim">{e.id}</span></div>
            <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[12.5px]"><Status tone={o.tone} className="text-[12.5px]">{o.text}</Status>
              <span className="text-dim">{e.detection.detected_new ? `detected after ${e.detection.first_alert_delay_s} s` : e.detection.detected ? "re-observed an open alert" : e.started_at ? "no alert raised" : "never applied"}</span>
              <span className="text-dim">{e.started_at ? ago(e.started_at) : ""}{e.actual_duration_s != null ? ` · ran ${fmtDur(e.actual_duration_s)}` : ""}</span></div>
          </li>); })}</ul>
      )}
    </Card>
  );
}

/** Telemetry sources and the worker, as /overview reports them. */
export function SourcesCard() {
  const ov = useOverview(); const o = ov.data;
  const w = o?.worker;
  return (
    <Card title="Telemetry sources" hint={o ? `Checked ${ago(o.sources[0]?.checked_at ?? o.generated_at)}` : undefined} action={<More href="/system">System health</More>}>
      {!o ? (ov.isError ? <p className="text-[13.5px] text-dim">Unavailable: the backend could not be reached.</p> : <Skeleton className="h-32" />) : (
        <>
          <ul className="space-y-2">{o.sources.map((s) => (
            <li key={s.source} className="flex items-center justify-between gap-3 text-[13.5px]"><span className="min-w-0"><span className="font-semibold capitalize">{s.source}</span><span className="block truncate text-[12px] text-dim" title={s.detail}>{s.detail}</span></span><span className="shrink-0"><SourceStatus state={s.state} /></span></li>))}</ul>
          {w && <div className="mt-3 flex items-start gap-2 border-t border-line pt-3 text-[13px]"><Radio className="mt-0.5 size-4 shrink-0 text-dim" /><span><b className="font-semibold">Detection worker</b> <span className="text-muted">{w.state === "running" ? `running, last check ${ago(w.last_success_at)}` : w.state === "stale" ? "stopped reporting; nothing new is being detected" : "has not started; nothing new is being detected"}</span></span></div>}
        </>
      )}
    </Card>
  );
}

const REC_WORD: Record<string, { tone: Tone; word: string }> = { monitoring: { tone: "warn", word: "Verifying recovery" }, recovered: { tone: "ok", word: "Recovered" } };
/** Recovery activity: incidents whose recovery is being verified or has been verified from live telemetry. */
export function RecoveryCard({ incidents, loading }: { incidents: IncidentSummary[]; loading: boolean }) {
  const rows = incidents.filter((i) => i.recovery_status === "monitoring" || i.recovery_status === "recovered").sort((a, b) => b.last_updated_at.localeCompare(a.last_updated_at));
  const verifying = rows.filter((i) => i.recovery_status === "monitoring").length;
  return (
    <Card title="Recovery activity" hint={rows.length ? `${verifying} verifying · ${rows.length - verifying} recovered` : undefined} action={<More href="/incidents?scope=all">All incidents</More>}>
      {loading ? <Skeleton className="h-32" /> : !rows.length ? <p className="text-[13.5px] text-muted">No incident is in recovery. Recovery is declared only after consecutive healthy checks against the normal range, never assumed.</p> : (
        <ul className="divide-y divide-line">{rows.slice(0, 5).map((i) => (
          <li key={i.id}><Link href={`/incidents/${i.id}?tab=response`} className="flex items-center justify-between gap-3 py-2.5 first:pt-0 hover:text-accent">
            <span className="min-w-0"><span className="block truncate text-[13.5px] font-semibold">{i.title}</span><span className="t-meta"><span className="id">{i.id}</span> · {ago(i.last_updated_at)}</span></span>
            <Status tone={REC_WORD[i.recovery_status].tone}>{REC_WORD[i.recovery_status].word}</Status></Link></li>))}</ul>
      )}
    </Card>
  );
}
