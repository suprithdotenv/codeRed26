"use client";
import Link from "next/link";
import { useMemo, useState } from "react";
import { Search, ShieldCheck } from "lucide-react";
import { SubmitAlert } from "@/components/domain/SubmitAlert";
import { Empty, PageHead, Problem, Segmented, Skeleton, sevTone, TONE } from "@/components/ui/primitives";
import { useIncidents } from "@/lib/hooks";
import { bySeverityThenRecent, isActive, nextAction, SEV_BAR } from "@/lib/incident";
import { ago, cn, span } from "@/lib/utils";

export default function IncidentsPage() {
  const [q, setQ] = useState("");
  const [severity, setSeverity] = useState("");
  const [scope, setScope] = useState<"active" | "closed" | "all">("active");
  const params: Record<string, string> = {};
  if (q) params.q = q;
  if (severity) params.severity = severity;
  const { data, error, isLoading } = useIncidents(params);

  const items = useMemo(() => (data?.items ?? []).filter((i) => scope === "all" || (scope === "active") === isActive(i)).sort(bySeverityThenRecent), [data, scope]);
  const activeCount = (data?.items ?? []).filter(isActive).length;

  return (
    <>
      <PageHead title="Incidents"
        lede={data ? (data.raw_alerts > data.total ? `${data.raw_alerts} alerts were grouped into ${data.total} ${data.total === 1 ? "incident" : "incidents"}, so you review each problem once.` : "Related alerts are grouped by service dependency and time into one incident.") : "Related alerts, grouped into one incident per problem."}
        actions={<SubmitAlert />} />

      <div className="mb-5 flex flex-wrap items-center gap-3">
        <Segmented label="Show" value={scope} onChange={setScope} options={[{ id: "active", label: `Active${data ? ` ${activeCount}` : ""}` }, { id: "closed", label: "Closed" }, { id: "all", label: "All" }]} />
        <div className="relative w-full max-w-[260px]"><Search className="pointer-events-none absolute left-3 top-[10px] size-4 text-dim" />
          <input className="input pl-9" aria-label="Search incidents" placeholder="Search by ID, title or service" value={q} onChange={(e) => setQ(e.target.value)} /></div>
        <select aria-label="Severity" className="input w-auto capitalize" value={severity} onChange={(e) => setSeverity(e.target.value)}>
          <option value="">Any severity</option>{["critical", "high", "medium", "low"].map((s) => <option key={s}>{s}</option>)}</select>
      </div>

      {error ? <Problem error={error} /> : isLoading ? <Skeleton className="h-64" /> : !items.length ? (
        <Empty icon={ShieldCheck} title={q || severity ? "No incidents match" : scope === "active" ? "No active incidents" : "No incidents here"}>
          {q || severity ? "Try a different search or clear the severity filter." : scope === "active" ? "Nothing is open. An empty list says no incident was opened. It says nothing about services TRACE does not monitor." : "Nothing matches this view."}</Empty>
      ) : (
        <ul className="divide-y divide-line border-y border-line">
          {items.map((i) => (
            <li key={i.id}>
              <Link href={`/incidents/${i.id}`} className="group flex gap-4 py-4">
                <span className={cn("w-[3px] shrink-0 self-stretch rounded-full", SEV_BAR[i.severity])} />
                <span className="min-w-0 flex-1">
                  <span className="block text-[15px] font-medium leading-snug group-hover:text-accent">{i.title}</span>
                  <span className="t-meta mt-1 block">
                    <span className={cn("capitalize", TONE[sevTone(i.severity)].text)}>{i.severity}</span>
                    <span className="mx-2 text-line-strong">/</span><span className="id">{i.id}</span>
                    <span className="mx-2 text-line-strong">/</span>origin {i.service}
                    {i.related_services.length > 0 && <><span className="mx-2 text-line-strong">/</span>{i.related_services.length} related</>}
                  </span>
                </span>
                <span className="hidden shrink-0 text-right sm:block">
                  <span className="block text-[13.5px] text-fg">{nextAction(i)}</span>
                  <span className="t-meta block">{isActive(i) ? `open for ${span(i.first_detected_at)}` : `closed ${ago(i.last_updated_at)}`}, {i.alert_count} {i.alert_count === 1 ? "alert" : "alerts"}</span>
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
