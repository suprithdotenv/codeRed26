"use client";
import Link from "next/link";
import { use } from "react";
import { ArrowLeft } from "lucide-react";
import { ErrorState, PageHeader, Panel } from "@/components/ui/primitives";
import { RecoveryPanel, RemediationPanel } from "@/components/domain/incident";
import { useIncident, useRecovery, useRemediations } from "@/lib/hooks";

export default function RecoveryPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const inc = useIncident(id);
  const rem = useRemediations(id);
  const rec = useRecovery(id);
  if (inc.error) return <ErrorState title={`Incident ${id}`} error={inc.error} />;
  return (
    <>
      <Link href={`/incidents/${id}`} className="mb-3 inline-flex items-center gap-1.5 text-[12px] text-muted hover:text-fg"><ArrowLeft className="size-3.5" />{id}</Link>
      <PageHeader title={`Remediation & recovery — ${id}`} subtitle="Dry run first, explicit engineer approval second. The prototype never executes remediation on its own." />
      <div className="grid gap-3 lg:grid-cols-2">
        <Panel title="Proposed remediation"><RemediationPanel id={id} items={rem.data} decided={inc.data?.engineer_decision === "confirm" || inc.data?.engineer_decision === "correct"} /></Panel>
        <Panel title="Recovery verification (live telemetry)"><RecoveryPanel id={id} rec={rec.data} /></Panel>
      </div>
    </>
  );
}
