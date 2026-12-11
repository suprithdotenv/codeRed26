"use client";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useDeferredValue, useMemo, useState } from "react";
import { ArrowDownUp, ChevronLeft, ChevronRight, Search, ShieldAlert, ShieldCheck, Siren, Timer, X } from "lucide-react";
import { SubmitAlert } from "@/components/domain/SubmitAlert";
import { ActivityTag, Card, DistributionBar, Empty, IncidentState, PageHead, Problem, Segmented, SeverityStatus, Skeleton, StatTile } from "@/components/ui/primitives";
import { useIncidents, useTopology } from "@/lib/hooks";
import { bySeverityThenRecent, isActive, isLive, isQuiet, nextAction, SEV_BAR } from "@/lib/incident";
import { C } from "@/lib/palette";
import type { IncidentStatus, IncidentSummary, Severity } from "@/lib/types";
import { ago, cn, fmtTime, span } from "@/lib/utils";

type Scope = "active" | "closed" | "all";
type Sort = "severity" | "newest" | "oldest" | "alerts" | "updated";
const SEVERITIES: Severity[] = ["critical", "high", "medium", "low"];
const STATUSES: { id: IncidentStatus; label: string }[] = [
  { id: "open", label: "Open" }, { id: "investigating", label: "Investigating" }, { id: "awaiting_review", label: "Awaiting review" }, { id: "resolved", label: "Resolved" }, { id: "rejected", label: "Rejected" }];
const PAGE = 15;
const RECOVERY_WORD: Record<string, string> = { monitoring: "Verifying", recovered: "Recovered", not_started: "Not started", failed: "Not recovered", unverified: "Unverified" };
const recoveryWord = (s: string) => RECOVERY_WORD[s] ?? s.replace(/_/g, " ");

const SORTERS: Record<Sort, (a: IncidentSummary, b: IncidentSummary) => number> = {
  severity: bySeverityThenRecent,
  newest: (a, b) => b.first_detected_at.localeCompare(a.first_detected_at),
  oldest: (a, b) => a.first_detected_at.localeCompare(b.first_detected_at),
  updated: (a, b) => b.last_updated_at.localeCompare(a.last_updated_at),
  alerts: (a, b) => b.alert_count - a.alert_count || bySeverityThenRecent(a, b),
};

export default function IncidentsPage() {
  const router = useRouter(); const path = usePathname(); const sp = useSearchParams();
  const get = (k: string) => sp.get(k) ?? "";
  const scope = (["active", "closed", "all"].includes(get("scope")) ? get("scope") : "active") as Scope;
  const severity = SEVERITIES.includes(get("severity") as Severity) ? (get("severity") as Severity) : "";
  const status = STATUSES.some((s) => s.id === get("status")) ? (get("status") as IncidentStatus) : "";
  const service = get("service");
  const activity = (["live", "quiet"].includes(get("activity")) ? get("activity") : "") as "" | "live" | "quiet";
  const sort = (Object.keys(SORTERS).includes(get("sort")) ? get("sort") : "severity") as Sort;
  const page = Math.max(1, Number(get("page")) || 1);
  const [text, setText] = useState(get("q"));
  const q = useDeferredValue(text.trim());

  const set = (next: Record<string, string | null>) => {
    const p = new URLSearchParams(sp.toString());
    Object.entries(next).forEach(([k, v]) => (v ? p.set(k, v) : p.delete(k)));
    if (!("page" in next)) p.delete("page");
    router.replace(`${path}${p.size ? `?${p}` : ""}`, { scroll: false });
  };

  // Filters the API supports go to the API; scope, sorting and paging are applied to what it returns.
  const params: Record<string, string> = {};
  if (q) params.q = q;
  if (severity) params.severity = severity;
  if (status) params.status = status;
  if (service) params.service = service;
  if (activity) params.activity = activity;
  const { data, error, isLoading } = useIncidents(params);
  const everything = useIncidents();
  const topo = useTopology();

  const all = useMemo(() => everything.data?.items ?? [], [everything.data]);
  const items = useMemo(() => (data?.items ?? []).filter((i) => scope === "all" || (scope === "active") === isActive(i)).sort(SORTERS[sort]), [data, scope, sort]);
  const pages = Math.max(1, Math.ceil(items.length / PAGE));
  const cur = Math.min(page, pages);
  const shown = items.slice((cur - 1) * PAGE, cur * PAGE);
  const activeAll = all.filter(isActive);
  const filtered = !!(q || severity || status || service || activity);
  const label = (id: string) => topo.data?.nodes.find((n) => n.id === id)?.label ?? id;

  return (
    <>
      <PageHead title="Incidents"
        lede={data ? (data.raw_alerts > data.total ? `${data.raw_alerts} alerts were grouped into ${data.total} ${data.total === 1 ? "incident" : "incidents"}, so you review each problem once.` : "Related alerts are grouped by service dependency and time into one incident.") : "Related alerts, grouped into one incident per problem."}
        actions={<SubmitAlert />} />

      <section aria-label="Incident counts" className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatTile dark icon={ShieldAlert} label="Open incidents" value={everything.data ? activeAll.length : "—"} sub={everything.data ? `${activeAll.filter(isLive).length} live · ${activeAll.filter(isQuiet).length} quiet · ${all.length} recorded` : " "} loading={everything.isLoading} />
        <StatTile icon={Siren} tone="crit" label="Critical, active" value={everything.data ? activeAll.filter((i) => i.severity === "critical").length : "—"} sub="highest severity" loading={everything.isLoading} />
        <StatTile icon={Timer} tone="accent" label="Verifying recovery" value={everything.data ? all.filter((i) => i.recovery_status === "monitoring").length : "—"} sub="healthy checks in progress" loading={everything.isLoading} />
        <StatTile icon={ShieldCheck} tone="ok" label="Resolved" value={everything.data ? all.filter((i) => i.status === "resolved").length : "—"} sub={everything.data ? `${everything.data.raw_alerts} alerts grouped` : " "} loading={everything.isLoading} />
      </section>

      {all.length > 0 && (
        <Card title="Severity of active incidents" className="mb-4">
          {activeAll.length ? <DistributionBar label="Severity of active incidents" parts={SEVERITIES.map((s) => ({ key: s, label: s[0].toUpperCase() + s.slice(1), n: activeAll.filter((i) => i.severity === s).length, color: { critical: C.crit, high: C.warn, medium: C.accent, low: C.unknown }[s] }))} />
            : <p className="text-[13.5px] text-muted">No incident is active.</p>}
        </Card>
      )}

      <Card flush label="Incident list">
        <div className="flex flex-wrap items-center gap-3 border-b border-line px-4 py-3">
          <Segmented label="Show" value={scope} onChange={(v) => set({ scope: v === "active" ? null : v })} options={[{ id: "active", label: `Active${everything.data ? ` ${activeAll.length}` : ""}` }, { id: "closed", label: "Closed" }, { id: "all", label: "All" }]} />
          <div className="relative w-full sm:w-[260px]"><Search className="pointer-events-none absolute left-3 top-[10px] size-4 text-dim" />
            <input className="input pl-9" aria-label="Search incidents" placeholder="Search by ID, title or service" value={text} onChange={(e) => { setText(e.target.value); set({ q: e.target.value || null }); }} /></div>
          <select aria-label="Severity" className="input w-auto" value={severity} onChange={(e) => set({ severity: e.target.value || null })}>
            <option value="">Any severity</option>{SEVERITIES.map((s) => <option key={s} value={s}>{s[0].toUpperCase() + s.slice(1)}</option>)}</select>
          <select aria-label="Status" className="input w-auto" value={status} onChange={(e) => set({ status: e.target.value || null })}>
            <option value="">Any status</option>{STATUSES.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}</select>
          <select aria-label="Activity" className="input w-auto" value={activity} onChange={(e) => set({ activity: e.target.value || null })}>
            <option value="">Live and quiet</option><option value="live">Live: alerting now</option><option value="quiet">Quiet: not alerting</option></select>
          <select aria-label="Origin service" className="input w-auto max-w-[200px]" value={service} onChange={(e) => set({ service: e.target.value || null })}>
            <option value="">Any origin</option>{(topo.data?.nodes ?? []).map((n) => <option key={n.id} value={n.id}>{n.label}</option>)}</select>
          {filtered && <button type="button" className="btn btn-ghost btn-sm" onClick={() => { setText(""); set({ q: null, severity: null, status: null, service: null, activity: null }); }}><X className="size-3.5" />Clear filters</button>}
          <label className="flex items-center gap-2 text-[13px] text-muted lg:ml-auto"><ArrowDownUp className="size-4" />
            <select aria-label="Sort incidents" className="input w-auto" value={sort} onChange={(e) => set({ sort: e.target.value === "severity" ? null : e.target.value })}>
              <option value="severity">Severity, then recent</option><option value="newest">Newest first</option><option value="oldest">Oldest first</option><option value="updated">Recently updated</option><option value="alerts">Most alerts</option></select></label>
        </div>

        {error ? <div className="p-4"><Problem error={error} /></div> : isLoading ? <div className="p-4"><Skeleton className="h-64" /></div> : !items.length ? (
          <div className="px-4"><Empty icon={ShieldCheck} title={filtered ? "No incidents match" : scope === "active" ? "No active incidents" : "No incidents here"}>
            {filtered ? "Try a different search or clear the filters." : scope === "active" ? "Nothing is open. An empty list says no incident was opened. It says nothing about services TRACE does not monitor." : "Nothing matches this view."}</Empty></div>
        ) : (
          <>
            <div className="hidden overflow-x-auto p-3 lg:block">
              <table className="tbl">
                <thead><tr><th>Incident</th><th>Severity</th><th>Status</th><th>Origin</th><th className="text-right">Affected</th><th className="text-right">Alerts</th><th>Detected</th><th>Last update</th><th>Recovery</th><th>Next step</th></tr></thead>
                <tbody>{shown.map((i) => (
                  <tr key={i.id} className="row-link" onClick={() => router.push(`/incidents/${i.id}`)}>
                    <td className="max-w-[320px]"><div className="flex items-start gap-2.5"><span className={cn("mt-0.5 h-9 w-1 shrink-0 rounded", SEV_BAR[i.severity])} /><span className="min-w-0"><Link href={`/incidents/${i.id}`} onClick={(e) => e.stopPropagation()} className="block font-semibold leading-snug hover:text-accent">{i.title}</Link><span className="id text-dim">{i.id}</span>{i.source === "manual" && <span className="t-meta ml-2">manual</span>}</span></div></td>
                    <td><SeverityStatus severity={i.severity} /></td>
                    <td><span className="inline-flex flex-wrap items-center gap-1.5"><IncidentState status={i.status} recovery={i.recovery_status} note={i.resolution_note} /><ActivityTag activity={i.activity} /></span></td>
                    <td><Link href={`/services/${i.service}`} onClick={(e) => e.stopPropagation()} className="font-medium hover:text-accent">{label(i.service)}</Link></td>
                    <td className="num text-right" title={i.related_services.join(", ")}>{i.related_services.length}</td>
                    <td className="num text-right">{i.alert_count}</td>
                    <td className="whitespace-nowrap text-[13px]"><span className="num">{fmtTime(i.first_detected_at)}</span><div className="t-meta">{ago(i.first_detected_at)}</div></td>
                    <td className="whitespace-nowrap text-[13px] text-muted">{ago(i.last_updated_at)}</td>
                    <td className="text-[13px]">{recoveryWord(i.recovery_status)}</td>
                    <td className="text-[13px] text-muted">{nextAction(i)}</td>
                  </tr>))}</tbody>
              </table>
            </div>
            <ul className="divide-y divide-line lg:hidden">{shown.map((i) => (
              <li key={i.id}><Link href={`/incidents/${i.id}`} className="flex gap-3 px-4 py-3.5">
                <span className={cn("w-1 shrink-0 self-stretch rounded", SEV_BAR[i.severity])} />
                <span className="min-w-0 flex-1">
                  <span className="block text-[14.5px] font-semibold leading-snug">{i.title}</span>
                  <span className="mt-1.5 flex flex-wrap items-center gap-2"><SeverityStatus severity={i.severity} /><IncidentState status={i.status} recovery={i.recovery_status} note={i.resolution_note} /><ActivityTag activity={i.activity} /></span>
                  <span className="t-meta mt-1.5 block"><span className="id">{i.id}</span> · origin {label(i.service)} · {i.alert_count} {i.alert_count === 1 ? "alert" : "alerts"} · {isActive(i) ? `open for ${span(i.first_detected_at)}` : `closed ${ago(i.last_updated_at)}`}</span>
                  <span className="mt-0.5 block text-[13px] text-muted">{nextAction(i)}</span>
                </span></Link></li>))}</ul>
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line px-4 py-3 text-[13px] text-muted">
              <span>Showing {(cur - 1) * PAGE + 1}–{Math.min(cur * PAGE, items.length)} of {items.length}</span>
              {pages > 1 && <span className="flex items-center gap-2">
                <button type="button" className="btn btn-secondary btn-sm" disabled={cur <= 1} onClick={() => set({ page: cur - 1 > 1 ? String(cur - 1) : null })} aria-label="Previous page"><ChevronLeft className="size-4" /></button>
                <span className="num">Page {cur} of {pages}</span>
                <button type="button" className="btn btn-secondary btn-sm" disabled={cur >= pages} onClick={() => set({ page: String(cur + 1) })} aria-label="Next page"><ChevronRight className="size-4" /></button></span>}
            </div>
          </>
        )}
      </Card>
    </>
  );
}
