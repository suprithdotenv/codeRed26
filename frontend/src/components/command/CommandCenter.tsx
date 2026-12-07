"use client";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { AlertTriangle, ArrowRight, Check, CheckCircle2, Loader2, Search, Sparkles, ShieldCheck, Telescope } from "lucide-react";
import { useCallback, useMemo } from "react";
import { useEdgeCheck, useEvidence, useIncident, useIncidents, useInvestigation, useMedia, useTopology } from "@/lib/hooks";
import { headline, incidentMembers, SOURCE_LABEL, SOURCES } from "@/lib/graph";
import { bySeverityThenRecent, isActive, SEV_BAR } from "@/lib/incident";
import type { IncidentDetail, InvestigationView, ServiceNode } from "@/lib/types";
import { ago, cn, fmtTime, span } from "@/lib/utils";
import { IncidentState, Problem, SeverityStatus, Skeleton } from "@/components/ui/primitives";
import { IncidentMap, shortName, type Role } from "./IncidentMap";
import { LAYER_INFO, layerOf, type Layer } from "./serviceMeta";
import { ServiceIcon } from "./ServiceIcon";

function useIncidentParam() {
  const q = useSearchParams(); const router = useRouter(); const path = usePathname();
  const set = useCallback((id: string | null) => { router.replace(id ? `${path}?i=${id}` : path, { scroll: false }); }, [router, path]);
  return { i: q.get("i"), set };
}

type StepState = "done" | "current" | "blocked" | "waiting";
function Step({ n, icon: Icon, title, state, children }: { n: number; icon: typeof Check; title: string; state: StepState; children: React.ReactNode }) {
  const ring = state === "done" ? "bg-[#22b573] text-white" : state === "current" ? "bg-accent text-white" : state === "blocked" ? "bg-[#f59e0b] text-white" : "bg-tint text-dim";
  return (
    <li className="relative flex min-w-0 gap-3" data-step={n} data-state={state}>
      <span className={cn("relative z-10 grid size-9 shrink-0 place-items-center rounded-full", ring)}>{state === "done" ? <Check className="size-[18px]" strokeWidth={3} /> : state === "current" ? <Loader2 className="size-[18px] animate-spin" /> : state === "blocked" ? <AlertTriangle className="size-[17px]" strokeWidth={2.4} /> : <Icon className="size-[17px]" />}</span>
      <span className="min-w-0 pr-2 leading-snug"><span className="block text-[14px] font-semibold text-fg">{title}</span><span className={cn("block text-[13px]", state === "waiting" ? "text-dim" : state === "blocked" ? "text-warn" : "text-muted")}>{children}</span></span>
    </li>
  );
}

/** The story TRACE tells for one incident, built only from what the API says has happened so far. */
function Pipeline({ inc, evCount, evSources, inv }: { inc?: IncidentDetail; evCount: number; evSources: number; inv?: InvestigationView }) {
  if (!inc) return null;
  const aiOn = inv?.ai.available;
  const vs = inv?.verification_summary;
  const invState: StepState = inv?.status === "completed" ? "done" : inv?.status === "running" ? "current" : aiOn === false ? "blocked" : "waiting";
  const verifyState: StepState = vs && vs.fact_claims > 0 ? "done" : "waiting";
  return (
    <ol aria-label="How TRACE handled this incident" className="grid gap-x-4 gap-y-4 sm:grid-cols-2 xl:grid-cols-4">
      <Step n={1} icon={Telescope} title="Detected" state="done">{inc.alert_count} alert{inc.alert_count === 1 ? "" : "s"} grouped, first {ago(inc.first_detected_at)}</Step>
      <Step n={2} icon={Search} title="Evidence collected" state={evCount ? "done" : "waiting"}>{evCount ? `${evCount} records from ${evSources} source${evSources === 1 ? "" : "s"}` : "Not collected yet"}</Step>
      <Step n={3} icon={Sparkles} title="Investigation" state={invState}>{!inv ? "Checking…" : inv.status === "completed" ? `${inv.hypotheses.length} hypotheses written` : inv.status === "running" ? "Running now" : aiOn === false ? "Needs an AI model; none is configured" : "Not started"}</Step>
      <Step n={4} icon={ShieldCheck} title="Verification" state={verifyState}>{vs && vs.fact_claims > 0 ? `${vs.verified} of ${vs.fact_claims} claims verified against evidence` : "Waits for the investigation"}</Step>
    </ol>
  );
}

function Legend() {
  const sw = (c: string) => <span className="inline-block size-2.5 rounded-full" style={{ background: c }} />;
  const line = (extra: React.ReactNode) => <svg width="30" height="10" aria-hidden className="inline-block">{extra}</svg>;
  return (
    <ul className="flex flex-wrap items-center gap-x-5 gap-y-1.5 text-[12.5px] text-muted" aria-label="Legend">
      <li className="flex items-center gap-1.5">{sw("#22b573")}Healthy</li>
      <li className="flex items-center gap-1.5">{sw("#f59e0b")}Affected</li>
      <li className="flex items-center gap-1.5">{sw("#ef4444")}Failing</li>
      <li className="flex items-center gap-1.5">{line(<path d="M1 5H29" stroke="#a39ecf" strokeWidth="1.6" />)}Calls</li>
      <li className="flex items-center gap-1.5">{line(<path d="M1 5H29" stroke="#a39ecf" strokeWidth="1.6" strokeDasharray="2 5" />)}Declared, never seen in traces</li>
      <li className="flex items-center gap-1.5">{line(<path d="M1 5H29" stroke="#ef4444" strokeWidth="2.6" />)}Alerts on both ends</li>
    </ul>
  );
}

function ServiceChip({ n, role, href }: { n: ServiceNode; role?: Role; href: string }) {
  return <Link href={href} className={cn("inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[13px] font-semibold hover:shadow-card", role === "origin" ? "border-[#f1a0a0] bg-[#fff3f3] text-crit" : "border-[#efcb86] bg-[#fffaf0] text-warn")}>{shortName(n)}{role === "origin" && <span className="text-[11px] font-medium">failing</span>}</Link>;
}

export function CommandCenter() {
  const { i: urlInc, set } = useIncidentParam();
  const phone = useMedia("(max-width: 639px)");
  const topo = useTopology(); const edgeCheck = useEdgeCheck(); const incidents = useIncidents();
  const all = useMemo(() => incidents.data?.items ?? [], [incidents.data]);
  const active = useMemo(() => all.filter(isActive).sort(bySeverityThenRecent), [all]);
  const incId = urlInc ?? active[0]?.id ?? null;
  const incQ = useIncident(incId ?? ""); const evQ = useEvidence(incId); const invQ = useInvestigation(incId ?? "");
  const inc = incId ? incQ.data : undefined;
  const nodes = useMemo(() => topo.data?.nodes ?? [], [topo.data]);
  const byId = useMemo(() => Object.fromEntries(nodes.map((n) => [n.id, n])), [nodes]);
  const observed = useMemo(() => (edgeCheck.data?.state === "OK" || edgeCheck.data?.state === "SAMPLED" ? Object.fromEntries(edgeCheck.data.edges.map((e) => [`${e.source}->${e.target}`, e.observed])) : undefined), [edgeCheck.data]);

  const roles = useMemo(() => {
    const r: Record<string, Role> = {};
    if (inc) for (const m of incidentMembers(inc)) if (byId[m]) r[m] = m === inc.service ? "origin" : "affected";
    return r;
  }, [inc, byId]);
  const evidence = useMemo(() => evQ.data?.evidence ?? [], [evQ.data]);
  const evBySource = useMemo(() => SOURCES.map((s) => [s, evidence.filter((e) => e.source === s).length] as const).filter(([, n]) => n), [evidence]);
  const href = (id: string) => `/services/${id}${incId ? `?i=${incId}` : ""}`;
  const count = (h: string) => nodes.filter((n) => n.health === h).length;
  const origin = inc ? byId[inc.service] : undefined;
  const affected = Object.entries(roles).filter(([, v]) => v === "affected").map(([k]) => byId[k]);
  const ai = invQ.data?.ai.available ? invQ.data : undefined;
  const topHyp = ai?.hypotheses[0];
  const healthy = !active.length && !nodes.some((n) => n.health === "failing" || n.health === "degraded");

  if (topo.isError) return <div className="p-8"><Problem title="Could not load the system" error={topo.error}>The Command Center needs the topology from the TRACE API.</Problem></div>;

  const h = headline(nodes);
  const title = !topo.data ? "" : inc && origin ? `${origin.label} is failing${affected.length ? `, and ${affected.length} other service${affected.length === 1 ? " is" : "s are"} affected` : ""}.` : healthy ? `All ${nodes.length} services are healthy.` : h.text;

  const hero = (
    <section className="card p-5 sm:p-6" aria-label="System status">
      <div className="flex flex-wrap items-start justify-between gap-x-8 gap-y-4">
        <div className="flex min-w-0 max-w-[820px] items-start gap-4">
          <span className={cn("grid size-12 shrink-0 place-items-center rounded-2xl", healthy ? "bg-ok-soft text-[#22b573]" : "bg-crit-soft text-crit")}>{healthy ? <CheckCircle2 className="size-6" /> : <AlertTriangle className="size-6" />}</span>
          <div className="min-w-0">
            <div className="text-[13px] font-semibold text-muted">{healthy ? "System healthy" : inc ? `Active incident ${inc.id}` : "System needs attention"}</div>
            {!topo.data ? <Skeleton className="mt-1 h-8 w-96 max-w-full" /> : <h1 className="mt-0.5 text-[24px] font-bold leading-tight tracking-tight sm:text-[28px]">{title}</h1>}
            <p className="mt-1.5 text-[14px] text-muted">
              {inc ? <><SeverityInline s={inc.severity} /> · detected {fmtTime(inc.first_detected_at)} ({ago(inc.first_detected_at)}) · open for {span(inc.first_detected_at, inc.status === "resolved" ? inc.last_updated_at : null)}</> : topo.data ? "No incident is open." : " "}
            </p>
            {topo.data && <p className="mt-1 text-[13px] text-dim"><b className="font-semibold text-ok">{count("healthy")}</b> healthy · <b className="font-semibold text-warn">{count("degraded")}</b> degraded · <b className="font-semibold text-crit">{count("failing")}</b> failing of {nodes.length} services</p>}
          </div>
        </div>
        {inc && (
          <div className="flex w-full shrink-0 flex-wrap items-center gap-2.5 sm:w-auto">
            <Link href={`/incidents/${inc.id}?tab=investigation`} className="btn btn-primary h-11 flex-1 justify-center rounded-xl px-5 text-[14.5px] font-semibold sm:flex-none"><Sparkles className="size-4" />Investigate incident</Link>
            <Link href={`/incidents/${inc.id}`} className="btn btn-secondary h-11 flex-1 justify-center rounded-xl px-4 text-[14px] sm:flex-none">Open incident</Link>
          </div>
        )}
      </div>
      {inc && <div className="mt-5 border-t border-line pt-5"><Pipeline inc={inc} evCount={evidence.length} evSources={evBySource.length} inv={invQ.data} /></div>}
    </section>
  );

  const layers: Layer[] = ["entry", "application", "supporting"];
  const phoneMap = (
    <section className="card p-4" aria-label="Services by layer">
      <h2 className="text-[16px] font-bold">Services</h2><p className="mb-3 text-[13px] text-muted">Select a service to open its details.</p>
      {layers.map((l) => { const ns = nodes.filter((n) => layerOf(n) === l); return ns.length ? (
        <div key={l} className="mb-3 last:mb-0"><div className="mb-1.5 text-[12px] font-semibold text-dim">{LAYER_INFO[l].title}</div>
          <ul className="space-y-1.5">{ns.map((n) => { const r = roles[n.id]; const word = r === "origin" ? "Failing" : r === "affected" ? "Affected" : n.health === "healthy" ? "Healthy" : n.health === "unknown" ? "No data" : n.health[0].toUpperCase() + n.health.slice(1);
            return <li key={n.id}><Link href={href(n.id)} className={cn("flex items-center gap-3 rounded-xl border px-3 py-2.5", r === "origin" ? "border-[#f1a0a0] bg-[#fff3f3]" : r === "affected" ? "border-[#efcb86] bg-[#fffaf0]" : "border-line bg-white")}><ServiceIcon node={n} className="size-5 text-accent" /><span className="flex-1 font-semibold">{shortName(n)}</span><span className={cn("text-[13px] font-medium", r === "origin" ? "text-crit" : r === "affected" ? "text-warn" : n.health === "healthy" ? "text-ok" : n.health === "failing" ? "text-crit" : "text-warn")}>{word}</span></Link></li>; })}</ul></div>) : null; })}
    </section>
  );

  const map = (
    <section className="card p-4 sm:p-5" aria-label="Service topology">
      <div className="mb-3 flex flex-wrap items-end justify-between gap-x-6 gap-y-2">
        <div><h2 className="text-[17px] font-bold">How the system is connected</h2><p className="text-[13px] text-muted">Arrows point from the caller to the service it calls. Select a service to open its details.</p></div>
        <Legend />
      </div>
      {!topo.data ? <Skeleton className="h-[440px]" /> : <div className="overflow-x-auto"><div className="min-w-[640px]"><IncidentMap topology={topo.data} observed={observed} roles={roles} hrefFor={href} /></div></div>}
    </section>
  );

  const incidentCard = (
    <section className="card p-5" aria-label="Incident details">
      {!inc ? (
        <div><h2 className="text-[17px] font-bold">Incident</h2><p className="mt-2 text-[14px] text-muted">{incidents.isLoading ? "Loading…" : "No active incident. TRACE is watching 12 services for anomalies and will open one when an alert fires."}</p></div>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2"><SeverityStatus severity={inc.severity} /><span className="id rounded-full bg-tint px-2.5 py-0.5 text-muted">{inc.id}</span><IncidentState status={inc.status} /></div>
          <h2 className="mt-2 text-[19px] font-bold leading-snug">{inc.title}</h2>
          <dl className="mt-4 space-y-3.5 text-[14px]">
            <Row label="Where">{origin && <ServiceChip n={origin} role="origin" href={href(origin.id)} />}{affected.map((n) => <ServiceChip key={n.id} n={n} role="affected" href={href(n.id)} />)}</Row>
            <Row label="Suspected cause">
              {topHyp ? <span><b className="font-semibold">{topHyp.cause}</b> <Tag tone="ai">AI hypothesis, not verified</Tag></span>
                : <span>{origin ? `${origin.label} is the deepest alerting service in the call chain.` : "Unknown."} <Tag tone="warn">Structural guess, not proven</Tag></span>}
            </Row>
            <Row label="Evidence">{evBySource.length ? <span className="flex flex-wrap gap-2">{evBySource.map(([s, n]) => <Link key={s} href={`/incidents/${inc.id}?tab=evidence`} className="rounded-full border border-evid/30 bg-evid-soft px-2.5 py-0.5 text-[13px] font-semibold text-evid hover:shadow-card">{SOURCE_LABEL[s].short} {n}</Link>)}</span> : <span className="text-muted">None collected yet. Opening the investigation collects it.</span>}</Row>
            <Row label="Investigation">{invQ.data ? (invQ.data.status === "completed" ? `Completed, ${invQ.data.hypotheses.length} hypotheses` : invQ.data.status === "running" ? "Running" : !invQ.data.ai.available ? "Not started. No AI model is configured, so nothing is simulated." : "Not started") : "Checking…"}</Row>
            <Row label="Verification">{invQ.data?.verification_summary && invQ.data.verification_summary.fact_claims > 0 ? `${invQ.data.verification_summary.verified} of ${invQ.data.verification_summary.fact_claims} claims verified` : "Nothing to verify yet"}</Row>
          </dl>
          <h3 className="mb-2 mt-5 text-[13px] font-semibold text-muted">What happened (UTC)</h3>
          <ol className="space-y-1.5 text-[13.5px]">
            {[...inc.alerts].sort((a, b) => b.detected_at.localeCompare(a.detected_at)).slice(0, 4).map((a) => (
              <li key={a.id} className="flex gap-3"><span className="num w-11 shrink-0 text-muted">{fmtTime(a.detected_at).slice(0, 5)}</span><span className="min-w-0 truncate" title={a.description ?? ""}>{a.description ?? `${byId[a.service]?.label ?? a.service}: ${a.metric.replace(/_/g, " ")} alert`}</span></li>))}
            <li className="flex gap-3"><span className="num w-11 shrink-0 text-muted">{fmtTime(inc.first_detected_at).slice(0, 5)}</span><span>Incident opened</span></li>
          </ol>
        </>
      )}
    </section>
  );

  const others = (
    <section className="card p-5" aria-label="Active incidents">
      <div className="mb-2 flex items-center justify-between"><h2 className="text-[17px] font-bold">Active incidents <span className="font-medium text-dim">{active.length}</span></h2><Link href="/incidents" className="flex items-center gap-1 text-[13px] font-semibold text-accent hover:underline">All incidents<ArrowRight className="size-3.5" /></Link></div>
      {!incidents.data ? <Skeleton className="h-32" /> : !active.length ? <p className="text-[14px] text-muted">Nothing is open.</p> : (
        <ul className="divide-y divide-line">{active.slice(0, 6).map((i) => (
          <li key={i.id}><button type="button" aria-pressed={i.id === incId} onClick={() => set(i.id === active[0]?.id ? null : i.id)} className={cn("flex w-full items-center gap-3 rounded-lg px-2 py-2.5 text-left hover:bg-tint", i.id === incId && "bg-accent-soft")}>
            <span className={cn("h-9 w-1 shrink-0 rounded", SEV_BAR[i.severity])} /><span className="min-w-0 flex-1"><span className="block truncate text-[14px] font-semibold">{i.title}</span><span className="text-[12.5px] text-dim"><span className="id">{i.id}</span> · {ago(i.first_detected_at)}</span></span>
            {i.id === incId && <span className="text-[12px] font-semibold text-accent">On the map</span>}</button></li>))}</ul>)}
      <p className="mt-3 text-[12.5px] text-dim">Choose an incident to see it on the map.</p>
    </section>
  );

  return (
    <div className="space-y-4 bg-bg p-4 lg:p-6">
      {hero}
      {phone ? phoneMap : map}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">{incidentCard}{others}</div>
    </div>
  );
}

const SEVERITY_WORD = { critical: "Critical", high: "High", medium: "Medium", low: "Low" } as const;
function SeverityInline({ s }: { s: keyof typeof SEVERITY_WORD }) { return <b className={cn("font-semibold", s === "critical" ? "text-crit" : s === "high" ? "text-warn" : "text-muted")}>{SEVERITY_WORD[s]}</b>; }
function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return <div className="grid gap-1 sm:grid-cols-[130px_1fr] sm:gap-4"><dt className="text-[13px] font-semibold text-muted">{label}</dt><dd className="flex min-w-0 flex-wrap items-center gap-2">{children}</dd></div>;
}
function Tag({ tone, children }: { tone: "ai" | "warn"; children: React.ReactNode }) {
  return <span className={cn("rounded-md px-1.5 py-0.5 text-[11.5px] font-semibold", tone === "ai" ? "bg-ai-soft text-ai" : "bg-warn-soft text-warn")}>{children}</span>;
}
