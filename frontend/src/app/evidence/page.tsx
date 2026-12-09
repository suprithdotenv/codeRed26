"use client";
import { useSearchParams } from "next/navigation";
import { useState } from "react";
import { ShieldAlert } from "lucide-react";
import { EvidenceExplorer } from "@/components/domain/evidence";
import { Empty, PageHead, Problem, Skeleton } from "@/components/ui/primitives";
import { useIncidents } from "@/lib/hooks";

export default function EvidencePage() {
  const incs = useIncidents();
  const [picked, setPicked] = useState<string | null>(useSearchParams().get("incident"));
  const id = picked ?? incs.data?.items[0]?.id ?? null;
  return (
    <>
      <PageHead title="Evidence"
        lede="Metrics, logs, traces and cluster events for one incident on a single timeline. Every record links back to where it came from."
        actions={incs.data?.items.length ? (
          <label className="relative flex min-w-0 max-w-full items-center gap-2.5 text-[13.5px] font-medium text-muted">Incident
            <ShieldAlert className="pointer-events-none absolute left-[72px] size-4 text-crit" />
            <select aria-label="Incident" className="input h-11 w-auto min-w-0 max-w-[230px] rounded-xl pl-9 font-medium text-fg shadow-card sm:max-w-[380px]" value={id ?? ""} onChange={(e) => setPicked(e.target.value)}>
              {incs.data.items.map((i) => <option key={i.id} value={i.id}>{i.id}: {i.title}</option>)}</select></label>) : undefined} />
      {incs.error ? <Problem error={incs.error} /> : incs.isLoading ? <Skeleton className="h-64" /> : !incs.data?.items.length
        ? <Empty title="No incidents yet">Evidence is gathered for an incident, so it appears once the detector or an engineer opens one.</Empty>
        : <EvidenceExplorer incidentId={id} />}
    </>
  );
}
