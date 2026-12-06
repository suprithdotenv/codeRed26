"use client";
import Link from "next/link";
import { useState } from "react";
import { Search, ShieldCheck } from "lucide-react";
import { SubmitAlert } from "@/components/domain/SubmitAlert";
import { Badge, EmptyState, ErrorState, Mono, PageHeader, Panel, SeverityBadge, Skeleton, Stat, StatusBadge } from "@/components/ui/primitives";
import { useIncidents } from "@/lib/hooks";
import { ago, fmtTime } from "@/lib/utils";

const sel = "h-8 rounded-md border border-line bg-surface px-2 text-[12.5px] text-fg outline-none focus:border-info";

export default function IncidentsPage() {
  const [q, setQ] = useState("");
  const [status, setStatus] = useState("");
  const [severity, setSeverity] = useState("");
  const params: Record<string, string> = {};
  if (q) params.q = q;
  if (status) params.status = status;
  if (severity) params.severity = severity;
  const { data, error, isLoading } = useIncidents(params);

  return (
    <>
      <PageHeader title="Incidents" subtitle="Related alerts are deduplicated and grouped by service dependency and time window into one investigation unit." actions={<SubmitAlert />} />
      <div className="mb-3 grid grid-cols-3 gap-3">
        <Stat label="Incidents" value={data?.total ?? "—"} loading={isLoading} />
        <Stat label="Raw alerts" value={data?.raw_alerts ?? "—"} sub="what an engineer reviews without grouping" loading={isLoading} />
        <Stat label="Reduction" value={data && data.raw_alerts ? `${data.raw_alerts} → ${data.total}` : "—"} sub="live count, not an evaluation result" loading={isLoading} />
      </div>
      <div className="mb-3 flex gap-2">
        <div className="relative max-w-sm flex-1"><Search className="absolute left-2.5 top-2.5 size-3.5 text-dim" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search ID, title or service" className={sel + " w-full pl-8"} /></div>
        <select className={sel} value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">All statuses</option>
          {["open", "investigating", "awaiting_review", "resolved", "rejected"].map((s) => <option key={s} value={s}>{s.replace("_", " ")}</option>)}</select>
        <select className={sel} value={severity} onChange={(e) => setSeverity(e.target.value)}>
          <option value="">All severities</option>{["critical", "high", "medium", "low"].map((s) => <option key={s}>{s}</option>)}</select>
      </div>
      {error ? <ErrorState error={error} /> : (
        <Panel bodyClassName="p-0">
          {isLoading ? <div className="space-y-2 p-3.5">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-9" />)}</div> :
            !data?.items.length ? <EmptyState icon={ShieldCheck} title="No incidents match">No incident has been recorded. An empty list means none were opened — it is not a statement about the health of unmonitored services.</EmptyState> : (
              <table className="w-full text-left text-[12.5px]">
                <thead><tr className="border-b border-line text-dim">{["Incident", "Severity", "Status", "Suspected origin", "Related", "Alerts", "Detected", "Updated"].map((h) => <th key={h} className="eyebrow px-3.5 py-2 font-semibold">{h}</th>)}</tr></thead>
                <tbody className="divide-y divide-line">
                  {data.items.map((i) => (
                    <tr key={i.id} className="group hover:bg-raised/60">
                      <td className="px-3.5 py-2.5"><Link href={`/incidents/${i.id}`} className="block"><div className="font-mono text-[11.5px] text-info">{i.id}</div><div className="text-fg">{i.title}</div></Link></td>
                      <td className="px-3.5"><SeverityBadge severity={i.severity} /></td>
                      <td className="px-3.5"><StatusBadge status={i.status} /></td>
                      <td className="px-3.5"><Mono>{i.service}</Mono></td>
                      <td className="px-3.5"><div className="flex flex-wrap gap-1">{i.related_services.map((r) => <Badge key={r}>{r}</Badge>)}</div></td>
                      <td className="num px-3.5">{i.alert_count}</td>
                      <td className="px-3.5"><Mono className="text-muted">{fmtTime(i.first_detected_at)}</Mono></td>
                      <td className="px-3.5 text-muted">{ago(i.last_updated_at)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
        </Panel>
      )}
    </>
  );
}
