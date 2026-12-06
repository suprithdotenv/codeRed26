"use client";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { use, useState } from "react";
import { FlaskConical } from "lucide-react";
import { EvidenceExplorer } from "@/components/domain/evidence";
import { InvestigationWorkspace } from "@/components/domain/investigation";
import { DecisionPanel, RecoveryPanel, RemediationPanel } from "@/components/domain/response";
import { IncidentState, Notice, PageHead, Problem, Section, SeverityStatus, Skeleton, Tabs } from "@/components/ui/primitives";
import { StepTrack, type Step } from "@/components/ui/thread";
import { api } from "@/lib/api";
import { useAdminExperiments, useDecisions, useEvidence, useIncident, useIncidentMutation, useInvestigation, useRecovery, useRemediations } from "@/lib/hooks";
import { isActive } from "@/lib/incident";
import type { Alert, IncidentDetail } from "@/lib/types";
import { fmtNum, fmtTime, span } from "@/lib/utils";

type Tab = "summary" | "evidence" | "investigation" | "response";
const ROLE = { origin: "Likely origin", downstream_symptom: "Downstream symptom", independent: "Independent" } as const;
const TRIGGER = (a: Alert) => (a.trigger === "critical_rule" ? `Rule${a.rule ? `: ${a.rule}` : ""}` : a.trigger === "statistical" ? "Unusual compared with the last hour" : "Reported manually");

function Alerts({ alerts }: { alerts: Alert[] }) {
  const [all, setAll] = useState(false);
  const shown = all ? alerts : alerts.slice(-6);
  return (
    <div className="overflow-x-auto">
      <table className="tbl min-w-[620px]">
        <thead><tr><th>Time (UTC)</th><th>Service</th><th>What changed</th><th>Why it fired</th></tr></thead>
        <tbody>{shown.map((a) => (
          <tr key={a.id}>
            <td className="num whitespace-nowrap text-muted">{fmtTime(a.detected_at)}</td>
            <td><div className="font-medium">{a.service}</div><div className="t-meta">{ROLE[a.role]}</div></td>
            <td><div><span className="id">{a.metric}</span>{a.current_value !== null && <> is <span className="num font-medium">{fmtNum(a.current_value, 2)}{a.unit ? ` ${a.unit}` : ""}</span></>}</div>
              {a.baseline !== null && <div className="t-meta">normally about <span className="num">{fmtNum(a.baseline, 2)}</span></div>}
              {a.duplicate_count > 1 && <div className="t-meta">seen {a.duplicate_count} times</div>}</td>
            <td className="text-muted">{TRIGGER(a)}{a.description && <div className="t-meta">{a.description}</div>}</td>
          </tr>))}</tbody>
      </table>
      {alerts.length > 6 && <button onClick={() => setAll(!all)} className="mt-3 text-[13.5px] text-accent hover:underline">{all ? "Show only the latest 6" : `Show all ${alerts.length} alerts`}</button>}
    </div>
  );
}

export default function IncidentPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const router = useRouter();
  const path = usePathname();
  const sp = useSearchParams();
  const tab = (["summary", "evidence", "investigation", "response"].includes(sp.get("tab") ?? "") ? sp.get("tab") : "summary") as Tab;
  const setTab = (t: Tab) => router.replace(`${path}?tab=${t}`, { scroll: false });

  const inc = useIncident(id);
  const inv = useInvestigation(id);
  const ev = useEvidence(id);
  const rem = useRemediations(id);
  const dec = useDecisions(id);
  const rec = useRecovery(id);
  const exps = useAdminExperiments();
  const start = useIncidentMutation(id, () => api.startInvestigation(id));

  if (inc.error) return <Problem title={`Incident ${id}`} error={inc.error} />;
  if (!inc.data) return <Skeleton className="h-96" />;
  const i: IncidentDetail = inc.data;
  const iv = inv.data;
  const cited = new Set(iv?.hypotheses.flatMap((h) => [...h.supporting_evidence, ...h.contradicting_evidence]) ?? []);
  const haveEvidence = !!ev.data?.evidence.length;
  const decided = i.engineer_decision === "confirm" || i.engineer_decision === "correct";
  const linked = (exps.data?.items ?? []).filter((e) => e.incident_ids.includes(id));

  const flags = {
    evidence: haveEvidence,
    investigation: iv?.status === "completed", running: iv?.status === "running", unavailable: iv?.status === "unavailable",
    review: !!i.engineer_decision, recovered: i.recovery_status === "recovered", monitoring: i.recovery_status === "monitoring",
  };
  const stages: Step[] = [
    { id: "detected", label: "Detected", note: `${span(i.first_detected_at)} ago`, state: "done" },
    { id: "evidence", label: "Evidence", note: haveEvidence ? `${ev.data!.evidence.length} records` : undefined, state: flags.evidence ? "done" : "todo" },
    { id: "investigation", label: "Investigation", note: flags.unavailable ? "AI unavailable" : flags.running ? "Running" : undefined, state: flags.investigation ? "done" : flags.running ? "current" : flags.unavailable ? "skipped" : "todo" },
    { id: "review", label: "Your decision", note: i.engineer_decision ? ({ confirm: "Confirmed", correct: "Corrected", reject: "Rejected" } as Record<string, string>)[i.engineer_decision] ?? i.engineer_decision : undefined, state: flags.review ? "done" : "todo" },
    { id: "recovery", label: "Recovery", note: flags.recovered ? "Verified" : flags.monitoring ? "Verifying" : undefined, state: flags.recovered ? "done" : flags.monitoring ? "current" : "todo" },
  ];
  const firstOpen = stages.findIndex((s) => s.state === "todo");
  if (firstOpen > 0 && !stages.some((s) => s.state === "current") && isActive(i)) stages[firstOpen] = { ...stages[firstOpen], state: "current" };

  const primary = !isActive(i) ? null
    : iv?.status === "not_started" ? (tab === "investigation" ? null : <button className="btn btn-primary" disabled={start.isPending} onClick={() => start.mutate(undefined, { onSuccess: () => setTab("investigation") })}>Start investigation</button>)
      : iv?.status === "completed" && !i.engineer_decision ? (tab === "investigation" ? null : <button className="btn btn-primary" onClick={() => setTab("investigation")}>Review the diagnosis</button>)
        : decided && i.recovery_status === "not_started" ? (tab === "response" ? null : <button className="btn btn-primary" onClick={() => setTab("response")}>Plan the fix</button>) : null;

  return (
    <>
      <PageHead back={{ href: "/incidents", label: "Incidents" }}
        meta={<span className="inline-flex flex-wrap items-center gap-x-4 gap-y-1"><span className="id">{i.id}</span><SeverityStatus severity={i.severity} /><IncidentState status={i.status} /><span>{i.source === "manual" ? "Reported manually" : "Detected automatically"} at {fmtTime(i.first_detected_at, true)}</span></span>}
        title={i.title} actions={primary} />

      <div className="mb-10"><StepTrack label="Incident progress" steps={stages} /></div>

      <Tabs label="Incident sections" value={tab} onChange={setTab} tabs={[
        { id: "summary", label: "Summary" }, { id: "evidence", label: "Evidence", count: ev.data?.evidence.length },
        { id: "investigation", label: "Investigation" }, { id: "response", label: "Response" }]} />

      <div className="pt-8">
        {tab === "summary" && (
          <>
            <p className="max-w-3xl text-[16px] leading-relaxed">{i.basic_summary}</p>
            <p className="t-meta mt-2">Written from the stored alerts and the dependency map. It does not use AI.</p>
            <dl className="mt-7 grid max-w-3xl gap-x-10 gap-y-5 sm:grid-cols-2">
              <div><dt className="text-[13px] text-dim">Likely origin</dt><dd className="mt-1"><Link href={`/services?s=${i.service}`} className="text-[15px] font-medium hover:text-accent">{i.service}</Link></dd></div>
              <div><dt className="text-[13px] text-dim">Affected downstream</dt><dd className="mt-1 flex flex-wrap gap-1.5">{i.downstream_affected.length ? i.downstream_affected.map((s) => <Link key={s} href={`/services?s=${s}`} className="rounded-md bg-warn-soft px-2 py-0.5 text-[13px] text-warn hover:underline">{s}</Link>) : <span className="text-[14px] text-dim">None found</span>}</dd></div>
            </dl>
            {linked.length > 0 && <div className="mt-8 max-w-3xl"><Notice tone="accent" icon={FlaskConical}>
              <span className="font-medium text-fg">{linked.length === 1 ? "A planned experiment" : `${linked.length} planned experiments`} ran while this incident was open.</span> Some of its alerts may come from those tests rather than a real outage.{" "}
              <Link href="/admin?tab=history" className="text-accent hover:underline">See them in the control center</Link>
              <details className="mt-2"><summary className="cursor-pointer text-[13px] text-accent">Which ones</summary>
                <ul className="mt-1.5 space-y-0.5 text-[13.5px]">{linked.map((e) => <li key={e.id}><span className="id">{e.id}</span> {e.label.toLowerCase()} on {e.target}</li>)}</ul></details></Notice></div>}
            <Section title="Alerts in this incident" hint={`${i.alerts.length} grouped here`} className="mt-12"><Alerts alerts={i.alerts} /></Section>
          </>
        )}
        {tab === "evidence" && <EvidenceExplorer incidentId={id} cited={cited} />}
        {tab === "investigation" && <InvestigationWorkspace id={id} />}
        {tab === "response" && (
          <div className="space-y-12">
            <Section title="Your decision"><DecisionPanel id={id} current={i.engineer_decision} decisions={dec.data} hasDiagnosis={iv?.status === "completed"} /></Section>
            <Section title="Proposed fix"><RemediationPanel id={id} items={rem.data} decided={decided} /></Section>
            <Section title="Recovery check" hint="Checked against the normal range learned before the incident."><RecoveryPanel id={id} rec={rec.data} /></Section>
          </div>
        )}
      </div>
    </>
  );
}
