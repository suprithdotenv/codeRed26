"use client";
import { FlaskConical } from "lucide-react";
import { Notice, PageHead, Problem, Skeleton } from "@/components/ui/primitives";
import { useEvaluations } from "@/lib/hooks";

const METRICS = ["Top-1 root-cause accuracy", "Top-3 root-cause accuracy", "Time to diagnosis", "Detection delay", "Evidence-supported claim rate", "Grouping accuracy", "Alerts reviewed (raw vs grouped)", "False-positive rate"];
const SYSTEMS = ["Alert-only baseline", "One-shot Gemini baseline", "TRACE (iterative and verified)"];
type Row = { metric: string; values: Record<string, string> };

export default function EvaluationsPage() {
  const { data, error, isLoading } = useEvaluations();
  const rows = data?.available ? ((data as { rows?: Row[] }).rows ?? []) : [];
  const runs = data?.available ? ((data as { runs?: number }).runs ?? 0) : 0;
  return (
    <>
      <PageHead title="Evaluation" lede="Measured results only, with identical injected faults, telemetry and model for every system compared." meta={data?.available ? `${runs} runs` : undefined} />
      {error ? <Problem error={error} /> : isLoading ? <Skeleton className="h-48" /> : (
        <>
          {!data?.available && <div className="mb-8"><Notice icon={FlaskConical}><b className="font-medium text-fg">No comparison has been run yet.</b> {data?.reason} Example figures from the project brief are not shown, because they were never measured here. The fault scenarios in the Control center are what an evaluation will use.</Notice></div>}
          <div className="overflow-x-auto border-y border-line">
            <table className="tbl min-w-[640px]">
              <thead><tr><th>Measure</th>{SYSTEMS.map((s) => <th key={s} className="text-right">{s}</th>)}</tr></thead>
              <tbody>{METRICS.map((m) => { const r = rows.find((x) => x.metric === m); return <tr key={m}><td>{m}</td>{SYSTEMS.map((s) => <td key={s} className="num text-right text-dim">{r?.values[s] ?? "Not measured"}</td>)}</tr>; })}</tbody>
            </table>
          </div>
        </>
      )}
    </>
  );
}
