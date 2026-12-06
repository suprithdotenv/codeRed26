"use client";
import { FlaskConical } from "lucide-react";
import { Badge, ErrorState, PageHeader, Panel, Skeleton } from "@/components/ui/primitives";
import { useEvaluations } from "@/lib/hooks";

const METRICS = ["Top-1 root-cause accuracy", "Top-3 root-cause accuracy", "Time to diagnosis", "Detection delay", "Evidence-supported claim rate", "Grouping accuracy", "Alerts reviewed (raw vs grouped)", "False alerts / missed faults", "Tokens per incident", "Cost per incident", "Unsafe actions blocked"];
const SYSTEMS = ["Alert-only baseline", "One-shot Gemini baseline", "TRACE (iterative + verified)"];

type Row = { metric: string; values: Record<string, string> };

export default function EvaluationsPage() {
  const { data, error, isLoading } = useEvaluations();
  const rows = data?.available ? ((data as { rows?: Row[] }).rows ?? []) : [];
  const runs = data?.available ? ((data as { runs?: number }).runs ?? 0) : 0;
  return (
    <>
      <PageHeader title="Evaluation" subtitle="Measured results only. Identical injected faults, telemetry and model for every system." />
      {error ? <ErrorState error={error} /> : isLoading ? <Skeleton className="h-40" /> : !data?.available ? (
        <div className="mb-3 flex items-start gap-3 rounded-card border border-warn/25 bg-warn/[0.06] p-3.5">
          <FlaskConical className="mt-0.5 size-4 shrink-0 text-warn" />
          <div className="text-[12.5px] text-muted"><b className="font-medium text-warn">No experiments have been run.</b> {data?.reason} The PDF&apos;s illustrative baselines (45 %, 8 min…) and targets (75 %…) are pre-test goals, not results, and are not shown here.
            Fault scenarios and the harness are in <code className="font-mono text-[11.5px]">evaluation/</code>; they are only executed after the engineer approves them.</div>
        </div>
      ) : null}
      <Panel bodyClassName="p-0" title="System comparison" actions={<Badge>{runs} runs</Badge>}>
        <table className="w-full text-[12.5px]">
          <thead><tr className="border-b border-line"><th className="eyebrow px-3.5 py-2 text-left">Metric</th>{SYSTEMS.map((s) => <th key={s} className="eyebrow px-3.5 py-2 text-right">{s}</th>)}</tr></thead>
          <tbody className="divide-y divide-line">{METRICS.map((m) => {
            const r = rows.find((x) => x.metric === m);
            return <tr key={m}><td className="px-3.5 py-2 text-muted">{m}</td>{SYSTEMS.map((s) => <td key={s} className="num px-3.5 py-2 text-right text-dim">{r?.values[s] ?? "not measured"}</td>)}</tr>;
          })}</tbody>
        </table>
      </Panel>
    </>
  );
}
