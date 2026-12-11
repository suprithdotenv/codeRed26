"use client";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { use, useEffect, useState } from "react";
import { Sparkles } from "lucide-react";
import { FlaskConical, ListOrdered } from "lucide-react";
import { CopyId, EvidenceExplorer } from "@/components/domain/evidence";
import { Lifecycle } from "@/components/domain/Lifecycle";
import { InvestigationWorkspace } from "@/components/domain/investigation";
import { IncidentWorkflow } from "@/components/domain/IncidentWorkflow";
import { DecisionPanel, RecoveryPanel, RemediationPanel } from "@/components/domain/response";
import { ActivityTag, Card, Empty, IncidentState, Notice, PageHead, Problem, Section, SeverityStatus, Skeleton, Tabs } from "@/components/ui/primitives";
import { StepTrack, type Step } from "@/components/ui/thread";
import { useAdminExperiments, useDecisions, useEvidence, useEvidenceSources, useIncident, useInvestigation, useRecovery, useRemediations, useTimeline } from "@/lib/hooks";
import { SOURCE_LABEL } from "@/lib/graph";
import { isActive } from "@/lib/incident";
import { sourceChipText, type Alert, type IncidentDetail } from "@/lib/types";
import { ago, cn, fmtNum, fmtTime, span } from "@/lib/utils";

type Tab = "summary" | "timeline" | "evidence" | "investigation" | "response";
const KIND_DOT: Record<string, string> = { alert: "bg-crit", metric: "bg-accent", log: "bg-evid", trace: "bg-ai", event: "bg-warn-bright" };

/** Everything stored for the incident in time order, from /incidents/{id}/timeline. Nothing is generated here. */
function Timeline({ id }: { id: string }) {
  const t = useTimeline(id);
  if (t.isError) return <Problem title="Could not load the timeline" error={t.error} />;
  if (!t.data) return <Skeleton className="h-64" />;
  const items = [...t.data.items].sort((a, b) => a.at.localeCompare(b.at));
  if (!items.length) return <Empty icon={ListOrdered} title="Nothing on the timeline yet">Alerts and collected evidence appear here as they are stored.</Empty>;
  return (
    <Card title="Timeline (UTC)" hint={`${items.length} stored events, oldest first`}>
      <ol className="relative space-y-4 border-l-2 border-line pl-5">
        {items.map((e, n) => (
          <li key={`${e.at}${n}`} className="relative">
            <span className={cn("absolute -left-[27px] top-1.5 size-3 rounded-full ring-4 ring-surface", KIND_DOT[e.kind] ?? "bg-line-strong")} />
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[12.5px] text-dim"><span className="num text-muted">{fmtTime(e.at, true)}</span><span>{ago(e.at)}</span><span className="rounded-full bg-tint px-2 py-0.5 font-semibold capitalize text-muted">{e.kind}</span><span>{e.source}</span>{e.service && <Link href={`/services/${e.service}`} className="font-medium text-accent hover:underline">{e.service}</Link>}</div>
            <div className="mt-1 text-[14px] font-semibold">{e.title}</div>
            {e.content && <p className="mt-0.5 line-clamp-3 whitespace-pre-line break-words text-[13px] text-muted">{e.content}</p>}
            {e.evidence_id && <div className="mt-1 flex items-center gap-2 text-[12.5px]"><Link href={`/incidents/${id}?tab=evidence`} className="id text-evid hover:underline">{e.evidence_id}</Link><CopyId id={e.evidence_id} /></div>}
          </li>))}
      </ol>
    </Card>
  );
}
const ROLE = { origin: "Likely origin", downstream_symptom: "Downstream symptom", independent: "Independent" } as const;
const TRIGGER = (a: Alert) => (a.prometheus_alert ? `Prometheus alert ${a.prometheus_alert}${a.rule ? ` (${a.rule})` : ""}` : a.trigger === "critical_rule" ? `TRACE rule${a.rule ? `: ${a.rule}` : ""}` : a.trigger === "statistical" ? "Unusual compared with the last hour" : "Reported manually");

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
  // The investigation is no longer a tab: it is always on the page, under the incident summary. An old ?tab=investigation link just lands on that page.
  const tab = (["summary", "timeline", "evidence", "response"].includes(sp.get("tab") ?? "") ? sp.get("tab") : "summary") as Tab;
  const setTab = (t: Tab) => router.replace(`${path}?tab=${t}`, { scroll: false });

  const inc = useIncident(id);
  const inv = useInvestigation(id);
  const ev = useEvidence(id);
  const rem = useRemediations(id);
  const dec = useDecisions(id);
  const rec = useRecovery(id);
  const exps = useAdminExperiments();
  const src = useEvidenceSources(id);
  const wantsInvestigation = sp.get("tab") === "investigation";
  const ready = !!inc.data;
  useEffect(() => {
    if (ready && (wantsInvestigation || (typeof window !== "undefined" && window.location.hash === "#investigation"))) document.getElementById("investigation")?.scrollIntoView({ block: "start" });
  }, [ready, wantsInvestigation]);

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
    : iv?.status === "not_started" || iv?.status === "unavailable" ? <button className="btn btn-primary" onClick={() => document.getElementById("investigation")?.scrollIntoView({ behavior: "smooth", block: "start" })}><Sparkles className="size-4" />Investigate with Gemini</button>
      : iv?.status === "completed" && !i.engineer_decision ? (tab === "response" ? null : <button className="btn btn-primary" onClick={() => setTab("response")}>Confirm or correct the diagnosis</button>)
        : decided && i.recovery_status === "not_started" ? (tab === "response" ? null : <button className="btn btn-primary" onClick={() => setTab("response")}>Plan the fix</button>) : null;
  const done = iv?.status === "completed";
  const first = [...i.alerts].sort((a, b) => a.detected_at.localeCompare(b.detected_at))[0];

  return (
    <>
      <PageHead back={{ href: "/incidents", label: "Incidents" }}
        meta={<span className="inline-flex flex-wrap items-center gap-x-4 gap-y-1"><span className="id">{i.id}</span><SeverityStatus severity={i.severity} /><IncidentState status={i.status} /><ActivityTag activity={i.activity} /><span>{i.source === "manual" ? "Reported manually" : "Detected automatically"} at {fmtTime(i.first_detected_at, true)}</span></span>}
        title={i.title} actions={primary} />

      <IncidentWorkflow i={i} />

      <section className="card mb-5 p-5" aria-label="Incident summary" data-testid="incident-summary">
        <dl className="grid gap-x-8 gap-y-3 text-[14px] sm:grid-cols-2 lg:grid-cols-4">
          <div><dt className="text-[12px] font-semibold uppercase tracking-wide text-dim">Alert</dt><dd className="mt-1 break-words font-medium">{first ? (first.prometheus_alert ?? first.rule ?? first.metric) : "—"}</dd></div>
          <div><dt className="text-[12px] font-semibold uppercase tracking-wide text-dim">Alerting service</dt><dd className="mt-1 font-medium"><Link href={`/services/${i.service}?i=${id}`} className="hover:text-accent">{i.service}</Link></dd></div>
          <div><dt className="text-[12px] font-semibold uppercase tracking-wide text-dim">Detected</dt><dd className="num mt-1">{fmtTime(i.first_detected_at, true)} UTC <span className="text-dim">({ago(i.first_detected_at)})</span></dd></div>
          <div><dt className="text-[12px] font-semibold uppercase tracking-wide text-dim">Evidence available</dt><dd className="mt-1 flex flex-wrap gap-1.5" data-testid="summary-sources">{src.data?.sources.length ? src.data.sources.map((x) => <span key={x.source} className={cn("rounded-full border px-2 py-0.5 text-[12.5px]", x.records ? "border-evid/30 bg-evid-soft text-evid" : "border-line text-dim")}>{sourceChipText(x, SOURCE_LABEL[x.source].short)}</span>) : <span className="text-dim">{src.isLoading ? "checking…" : "none collected"}</span>}</dd></div>
        </dl>
        {!done && <p className="t-meta mt-3" data-testid="no-conclusion-yet">The service named here is where the alert came from. It is not a root-cause finding: that comes from the Gemini investigation below.</p>}
        <div className="mt-4 border-t border-line pt-4"><StepTrack label="Incident progress" steps={stages} /></div>
      </section>

      <section id="investigation" aria-label="Gemini investigation" className="mb-6 scroll-mt-4">
        <InvestigationWorkspace id={id} />
      </section>

      <Tabs label="Incident sections" value={tab} onChange={setTab} tabs={[
        { id: "summary", label: "Details" }, { id: "timeline", label: "Timeline" }, { id: "evidence", label: "Evidence", count: ev.data?.evidence.length },
        { id: "response", label: "Response" }]} />

      <div className="pt-6">
        {tab === "summary" && (
          <>
            <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
            <Card title="Summary" hint="Written from the stored alerts and the dependency map. It does not use AI.">
            <p className="text-[15.5px] leading-relaxed">{done ? i.basic_summary : `${i.alert_count} alert${i.alert_count === 1 ? "" : "s"} grouped, first from ${i.service}. No root cause is stated until Gemini has investigated.`}</p>
            </Card>
            <Card title="Where">
            <dl className="grid gap-y-4">
              <div><dt className="text-[13px] text-dim">Alerting service</dt><dd className="mt-1"><Link href={`/services?s=${i.service}`} className="text-[15px] font-medium hover:text-accent">{i.service}</Link></dd></div>
              <div><dt className="text-[13px] text-dim">Services downstream of it (from the call graph)</dt><dd className="mt-1 flex flex-wrap gap-1.5">{i.downstream_affected.length ? i.downstream_affected.map((s) => <Link key={s} href={`/services?s=${s}`} className="rounded-md bg-warn-soft px-2 py-0.5 text-[13px] text-warn hover:underline">{s}</Link>) : <span className="text-[14px] text-dim">None found</span>}</dd></div>
              <div><dt className="text-[13px] text-dim">Alerts · open for</dt><dd className="num mt-1 text-[14px]">{i.alert_count} · {span(i.first_detected_at, isActive(i) ? null : i.last_updated_at)}</dd></div>
              <div><dt className="text-[13px] text-dim">Recovery</dt><dd className="mt-1 text-[14px] capitalize">{i.recovery_status.replace(/_/g, " ")}</dd></div>
            </dl>
            </Card>
            </div>
            {linked.length > 0 && <div className="mt-4"><Notice tone="accent" icon={FlaskConical}>
              <span className="font-medium text-fg">{linked.length === 1 ? "A planned experiment" : `${linked.length} planned experiments`} ran while this incident was open.</span> Some of its alerts may come from those tests rather than a real outage.{" "}
              <Link href="/admin?tab=history" className="text-accent hover:underline">See them in the control center</Link>
              <details className="mt-2"><summary className="cursor-pointer text-[13px] text-accent">Which ones</summary>
                <ul className="mt-1.5 space-y-0.5 text-[13.5px]">{linked.map((e) => <li key={e.id}><span className="id">{e.id}</span> {e.label.toLowerCase()} on {e.target}</li>)}</ul></details></Notice></div>}
            <div className="mt-4"><Lifecycle id={id} /></div>
            <Section plain={false} title="Alerts in this incident" hint={`${i.alerts.length} grouped here`} className="mt-4"><Alerts alerts={i.alerts} /></Section>
          </>
        )}
        {tab === "timeline" && <Timeline id={id} />}
        {tab === "evidence" && <EvidenceExplorer incidentId={id} cited={cited} />}
        {tab === "response" && (
          <div className="space-y-4">
            <Section plain={false} title="Your decision"><DecisionPanel id={id} current={i.engineer_decision} decisions={dec.data} hasDiagnosis={iv?.status === "completed"} /></Section>
            <Section plain={false} title="Proposed fix"><RemediationPanel id={id} items={rem.data} decided={decided} /></Section>
            <Section plain={false} title="Recovery check" hint="Checked against the normal range learned before the incident."><RecoveryPanel id={id} rec={rec.data} /></Section>
          </div>
        )}
      </div>
    </>
  );
}
