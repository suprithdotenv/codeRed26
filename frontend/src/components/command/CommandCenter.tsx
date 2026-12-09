"use client";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Activity, AlertTriangle, ArrowRight, Boxes, Check, CheckCircle2, CircleDashed, Loader2, Search, Siren, Sparkles, ShieldAlert, ShieldCheck, Telescope, TriangleAlert } from "lucide-react";
import { useCallback, useMemo } from "react";
import { useEvidence, useIncident, useIncidents, useInvestigation, useMedia, useOverview, useTopology } from "@/lib/hooks";
import { headline, incidentMembers, SOURCE_LABEL, SOURCES } from "@/lib/graph";
import { bySeverityThenRecent, isActive, SEV_BAR } from "@/lib/incident";
import { C } from "@/lib/palette";
import type { IncidentDetail, InvestigationView, ServiceNode } from "@/lib/types";
import { ago, cn, fmtTime, span } from "@/lib/utils";
import { Card, IncidentState, Problem, SeverityStatus, Skeleton, StatTile } from "@/components/ui/primitives";
import { Donut } from "@/components/charts/Donut";
import { KeyMetrics } from "@/components/graph/widgets";
import { shortName, type Role } from "./IncidentMap";
import { LAYER_INFO, layerOf, type Layer } from "./serviceMeta";
import { ServiceIcon } from "./ServiceIcon";
import { ActivityFeed, ExperimentsFeed, RecoveryCard, SourcesCard } from "./feeds";
import { AlertBell } from "@/components/layout/status";
import { TopologyMap } from "@/components/domain/TopologyMap";
import { PageHead, Status } from "@/components/ui/primitives";

function useIncidentParam() {
  const q = useSearchParams(); const router = useRouter(); const path = usePathname();
  const set = useCallback((id: string | null) => { router.replace(id ? `${path}?i=${id}` : path, { scroll: false }); }, [router, path]);
  return { i: q.get("i"), set };
}

type StepState = "done" | "current" | "blocked" | "waiting";
function Step({ n, icon: Icon, title, state, children }: { n: number; icon: typeof Check; title: string; state: StepState; children: React.ReactNode }) {
  const ring = state === "done" ? "bg-ok-bright text-white" : state === "current" ? "bg-accent text-white" : state === "blocked" ? "bg-warn-bright text-white" : "bg-tint text-dim";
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

function ServiceChip({ n, role, href }: { n: ServiceNode; role?: Role; href: string }) {
  return <Link href={href} className={cn("inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[13px] font-semibold hover:shadow-card", role === "origin" ? "border-[#f1a0a0] bg-[#fff3f3] text-crit" : "border-[#efcb86] bg-[#fffaf0] text-warn")}>{shortName(n)}{role === "origin" && <span className="text-[11px] font-medium">failing</span>}</Link>;
}

/** Overview: the former Command Center and Overview pages in one. Health figures, the system status, the dependency
 *  map (the Overview map, with a service icon on each node), the selected incident, feeds and key metrics. */
export function CommandCenter() {
  const router = useRouter();
  const { i: urlInc, set } = useIncidentParam();
  const phone = useMedia("(max-width: 639px)");
  const topo = useTopology(); const incidents = useIncidents(); const ov = useOverview();
  const all = useMemo(() => incidents.data?.items ?? [], [incidents.data]);
  const active = useMemo(() => all.filter(isActive).sort(bySeverityThenRecent), [all]);
  const incId = urlInc ?? active[0]?.id ?? null;
  const incQ = useIncident(incId ?? ""); const evQ = useEvidence(incId); const invQ = useInvestigation(incId ?? "");
  const inc = incId ? incQ.data : undefined;
  const nodes = useMemo(() => topo.data?.nodes ?? [], [topo.data]);
  const byId = useMemo(() => Object.fromEntries(nodes.map((n) => [n.id, n])), [nodes]);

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
  const unknownAll = nodes.length > 0 && count("unknown") === nodes.length;
  const healthy = !active.length && nodes.length > 0 && count("healthy") === nodes.length;

  if (topo.isError) return <Problem title="Could not load the system" error={topo.error}>The Command Center needs the topology from the TRACE API.</Problem>;

  const h = headline(nodes);
  const title = !topo.data ? "" : inc && origin ? `${origin.label} is failing${affected.length ? `, and ${affected.length} other service${affected.length === 1 ? " is" : "s are"} affected` : ""}.`
    : healthy ? `All ${nodes.length} services are healthy.` : unknownAll ? "No telemetry is arriving, so service health is unknown." : h.text;
  const o = ov.data;

  const kpis = (
    <section aria-label="Key figures" className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
      <StatTile dark icon={Boxes} label="Services monitored" value={nodes.length || "—"} sub="in the live topology" loading={topo.isLoading} href="/services" />
      <StatTile icon={CheckCircle2} tone="ok" label="Healthy" value={count("healthy")} sub={`of ${nodes.length || "—"} services`} loading={topo.isLoading} href="/services?health=healthy" />
      <StatTile icon={TriangleAlert} tone="warn" label="Degraded" value={count("degraded")} sub="slower or erroring" loading={topo.isLoading} href="/services?health=degraded" />
      <StatTile icon={Siren} tone="crit" label="Failing" value={count("failing")} sub={count("unknown") ? `${count("unknown")} without telemetry` : "with open alerts"} loading={topo.isLoading} href="/services?health=failing" />
      <StatTile icon={ShieldAlert} tone={active.length ? "crit" : "neutral"} label="Active incidents" value={incidents.data ? active.length : "—"} sub={o ? `${o.incidents.critical} critical` : " "} loading={incidents.isLoading} href="/incidents" />
      <StatTile icon={Activity} tone="accent" label="Alerts today" value={o ? o.incidents.alerts_today : "—"} sub={o ? `worker ${o.worker.state.replace("_", " ")}` : " "} loading={ov.isLoading} href="/monitoring" />
    </section>
  );

  const hero = (
    <section className="card overflow-hidden" aria-label="System status">
      <div className={cn("h-1", healthy ? "bg-ok-bright" : inc ? "bg-crit" : unknownAll ? "bg-line-strong" : "bg-warn-bright")} aria-hidden />
      <div className="p-5 sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-x-8 gap-y-4">
          <div className="flex min-w-0 max-w-[860px] items-start gap-4">
            <span className={cn("grid size-12 shrink-0 place-items-center rounded-2xl", healthy ? "bg-ok-soft text-ok" : unknownAll && !inc ? "bg-tint text-muted" : "bg-crit-soft text-crit")}>{healthy ? <CheckCircle2 className="size-6" /> : unknownAll && !inc ? <CircleDashed className="size-6" /> : <AlertTriangle className="size-6" />}</span>
            <div className="min-w-0">
              <div className="t-kicker">{healthy ? "System healthy" : inc ? `Active incident ${inc.id}` : "System needs attention"}</div>
              {!topo.data ? <Skeleton className="mt-1 h-8 w-96 max-w-full" /> : <h2 className="mt-1 text-[22px] font-bold leading-tight tracking-tight sm:text-[26px]">{title}</h2>}
              <p className="mt-1.5 text-[14px] text-muted">
                {inc ? <><SeverityInline s={inc.severity} /> · detected {fmtTime(inc.first_detected_at)} ({ago(inc.first_detected_at)}) · open for {span(inc.first_detected_at, inc.status === "resolved" ? inc.last_updated_at : null)}</> : topo.data ? (unknownAll ? "Services are shown as unknown, never as healthy, until their telemetry arrives. See System health for what is unreachable." : "No incident is open.") : " "}
              </p>
              {topo.data && <p className="mt-1 text-[13px] text-dim"><b className="font-semibold text-ok">{count("healthy")}</b> healthy · <b className="font-semibold text-warn">{count("degraded")}</b> degraded · <b className="font-semibold text-crit">{count("failing")}</b> failing of {nodes.length} services</p>}
            </div>
          </div>
          {inc ? (
            <div className="flex w-full shrink-0 flex-wrap items-center gap-2.5 sm:w-auto">
              <Link href={`/incidents/${inc.id}?tab=investigation`} className="btn btn-primary h-11 flex-1 justify-center rounded-xl px-5 text-[14.5px] font-semibold sm:flex-none"><Sparkles className="size-4" />Investigate incident</Link>
              <Link href={`/incidents/${inc.id}`} className="btn btn-secondary h-11 flex-1 justify-center rounded-xl px-4 text-[14px] sm:flex-none">Open incident</Link>
            </div>
          ) : unknownAll ? <Link href="/system" className="btn btn-secondary h-11 rounded-xl px-4">Open System health</Link> : null}
        </div>
        {inc && <div className="mt-5 border-t border-line pt-5"><Pipeline inc={inc} evCount={evidence.length} evSources={evBySource.length} inv={invQ.data} /></div>}
      </div>
    </section>
  );

  const layers: Layer[] = ["entry", "application", "supporting"];
  const phoneMap = (
    <Card title="Services" hint="Select a service to open its details.">
      {layers.map((l) => { const ns = nodes.filter((n) => layerOf(n) === l); return ns.length ? (
        <div key={l} className="mb-3 last:mb-0"><div className="t-kicker mb-1.5">{LAYER_INFO[l].title}</div>
          <ul className="space-y-1.5">{ns.map((n) => { const r = roles[n.id]; const word = r === "origin" ? "Failing" : r === "affected" ? "Affected" : n.health === "healthy" ? "Healthy" : n.health === "unknown" ? "No data" : n.health[0].toUpperCase() + n.health.slice(1);
            return <li key={n.id}><Link href={href(n.id)} className={cn("flex items-center gap-3 rounded-xl border px-3 py-2.5", r === "origin" ? "border-[#f1a0a0] bg-[#fff3f3]" : r === "affected" ? "border-[#efcb86] bg-[#fffaf0]" : "border-line bg-surface")}><ServiceIcon node={n} className="size-5 text-accent" /><span className="flex-1 font-semibold">{shortName(n)}</span><span className={cn("text-[13px] font-medium", r === "origin" ? "text-crit" : r === "affected" ? "text-warn" : n.health === "healthy" ? "text-ok" : n.health === "failing" ? "text-crit" : n.health === "unknown" ? "text-dim" : "text-warn")}>{word}</span></Link></li>; })}</ul></div>) : null; })}
    </Card>
  );

  const map = (
    <Card title="How services depend on each other" hint="Hover a service to trace its callers and callees. Select one to open it.">
      <div className="overflow-hidden rounded-xl border border-line">
        {!topo.data ? <Skeleton className="m-4 h-[400px]" /> : <TopologyMap topology={topo.data} height={460} onSelect={(id) => router.push(href(id))} />}
      </div>
      <ul className="t-meta mt-3 flex flex-wrap gap-x-5 gap-y-1" aria-label="Map legend">
        <li><Status tone="ok">Healthy</Status></li><li><Status tone="warn">Degraded</Status></li><li><Status tone="crit">Failing</Status></li><li><Status tone="neutral">No telemetry</Status></li>
      </ul>
    </Card>
  );

  const healthCard = (
    <Card title="Service health" hint="One count per service, from the live topology." action={<Link href="/services" className="inline-flex items-center gap-1 text-[13px] font-semibold text-accent hover:underline">Services<ArrowRight className="size-3.5" /></Link>}>
      {!topo.data ? <Skeleton className="h-44" /> : (
        <Donut label="Service health" size={150} thickness={20} parts={[
          { key: "healthy", label: "Healthy", n: count("healthy"), color: C.ok }, { key: "degraded", label: "Degraded", n: count("degraded"), color: C.warn },
          { key: "failing", label: "Failing", n: count("failing"), color: C.crit }, { key: "unknown", label: "No telemetry", n: count("unknown"), color: C.unknown }]}
          center={<div><div className="num text-[26px] font-bold leading-none">{nodes.length}</div><div className="t-meta mt-1">services</div></div>} />
      )}
      {topo.data && <p className="t-meta mt-3">{topo.data.verified ? "Dependencies verified against traces." : "Some dependencies come from the declared architecture and are not yet seen in traces."}</p>}
    </Card>
  );

  const incidentCard = (
    <Card title={inc ? undefined : "Incident"} label="Incident details">
      {!inc ? (
        <p className="text-[14px] text-muted">{incidents.isLoading ? "Loading…" : incidents.isError ? "Incidents could not be read from the API." : `No active incident. TRACE is watching ${nodes.length || "every"} services and opens one when an alert fires.`}</p>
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
          <h3 className="t-kicker mb-2 mt-5">What happened (UTC)</h3>
          <ol className="space-y-1.5 text-[13.5px]">
            {[...inc.alerts].sort((a, b) => b.detected_at.localeCompare(a.detected_at)).slice(0, 4).map((a) => (
              <li key={a.id} className="flex gap-3"><span className="num w-11 shrink-0 text-muted">{fmtTime(a.detected_at).slice(0, 5)}</span><span className="min-w-0 truncate" title={a.description ?? ""}>{a.description ?? `${byId[a.service]?.label ?? a.service}: ${a.metric.replace(/_/g, " ")} alert`}</span></li>))}
            <li className="flex gap-3"><span className="num w-11 shrink-0 text-muted">{fmtTime(inc.first_detected_at).slice(0, 5)}</span><span>Incident opened</span></li>
          </ol>
        </>
      )}
    </Card>
  );

  const others = (
    <Card title={<>Active incidents <span className="num font-medium text-dim">{active.length}</span></>} label="Active incidents" action={<Link href="/incidents" className="inline-flex items-center gap-1 text-[13px] font-semibold text-accent hover:underline">All incidents<ArrowRight className="size-3.5" /></Link>}>
      {!incidents.data ? (incidents.isError ? <p className="text-[14px] text-dim">Unavailable: incidents could not be read.</p> : <Skeleton className="h-32" />) : !active.length ? <p className="text-[14px] text-muted">Nothing is open.</p> : (
        <ul className="divide-y divide-line">{active.slice(0, 6).map((i) => (
          <li key={i.id}><button type="button" aria-pressed={i.id === incId} onClick={() => set(i.id === active[0]?.id ? null : i.id)} className={cn("flex w-full items-center gap-3 rounded-lg px-2 py-2.5 text-left hover:bg-tint", i.id === incId && "bg-mint")}>
            <span className={cn("h-9 w-1 shrink-0 rounded", SEV_BAR[i.severity])} /><span className="min-w-0 flex-1"><span className="block truncate text-[14px] font-semibold">{i.title}</span><span className="text-[12.5px] text-dim"><span className="id">{i.id}</span> · {ago(i.first_detected_at)}</span></span>
            {i.id === incId && <span className="text-[12px] font-semibold text-accent">Shown</span>}</button></li>))}</ul>)}
      {active.length > 1 && <p className="t-meta mt-3">Choose an incident to see its details.</p>}
    </Card>
  );

  return (
    <div className="space-y-4">
      <PageHead title="Overview" lede="Service health, open incidents and how services depend on each other, from live telemetry." actions={<AlertBell />} />
      {kpis}
      {hero}
      {phone ? phoneMap : map}
      <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">{incidentCard}{others}</div>
      <div className="grid grid-cols-1 items-start gap-4 md:grid-cols-2 xl:grid-cols-3">{healthCard}<SourcesCard /><ActivityFeed /></div>
      <KeyMetrics minutes={60} />
      <div className="grid grid-cols-1 items-start gap-4 md:grid-cols-2"><ExperimentsFeed /><RecoveryCard incidents={all} loading={incidents.isLoading} /></div>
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
