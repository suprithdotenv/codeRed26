"use client";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { ArrowRight, Boxes, CheckCircle2, ShieldAlert, Siren, Sparkles, TriangleAlert, Activity } from "lucide-react";
import { useCallback, useMemo } from "react";
import { useEdgeCheck, useEvidenceSources, useIncident, useIncidents, useInvestigation, useOverview, useTopology } from "@/lib/hooks";
import { rolesFromInvestigation, SOURCE_LABEL } from "@/lib/graph";
import { isActive, isLive, isQuiet, liveThenSeverity, SEV_BAR } from "@/lib/incident";
import { useNewIds } from "@/lib/useNewIds";
import { ago, cn, fmtTime } from "@/lib/utils";
import { ActivityTag, Card, IncidentState, PageHead, Problem, SeverityStatus, Skeleton, StatTile } from "@/components/ui/primitives";
import { AlertBell } from "@/components/layout/status";
import { DependencyFacts, DependencyMap, type MapRole } from "./DependencyMap";
import { sourceChipText } from "@/lib/types";

function useIncidentParam() {
  const q = useSearchParams(); const router = useRouter(); const path = usePathname();
  const set = useCallback((id: string | null) => { router.replace(id ? `${path}?i=${id}` : path, { scroll: false }); }, [router, path]);
  return { i: q.get("i"), set };
}

/** Overview: overall health, the incident that needs attention, the dependency map, and recent alerts. Nothing else.
 *  Detail lives on its own page: the incident page (investigation, evidence, recovery), Monitoring (metrics, detection activity), System (sources). */
export function CommandCenter() {
  const { i: urlInc, set } = useIncidentParam();
  const topo = useTopology(); const incidents = useIncidents(); const ov = useOverview(); const edgeCheck = useEdgeCheck();
  const observed = useMemo(() => Object.fromEntries((edgeCheck.data?.edges ?? []).map((e) => [`${e.source}->${e.target}`, e.observed])), [edgeCheck.data]);
  const all = useMemo(() => incidents.data?.items ?? [], [incidents.data]);
  const active = useMemo(() => all.filter(isActive).sort(liveThenSeverity), [all]);
  const liveList = useMemo(() => active.filter(isLive), [active]);
  const quietList = useMemo(() => active.filter(isQuiet), [active]);
  const incId = (urlInc && active.some((i) => i.id === urlInc) ? urlInc : null) ?? active[0]?.id ?? null;
  const incQ = useIncident(incId ?? ""); const invQ = useInvestigation(incId ?? ""); const srcQ = useEvidenceSources(incId);
  const inc = incId ? incQ.data : undefined;
  const nodes = useMemo(() => topo.data?.nodes ?? [], [topo.data]);
  const ids = useMemo(() => new Set(nodes.map((n) => n.id)), [nodes]);
  const count = (h: string) => nodes.filter((n) => n.health === h).length;

  // Cause marks on the map come ONLY from a completed, validated Gemini investigation of the incident being shown (see rolesFromInvestigation).
  // And only when that incident is alerting now, or the engineer picked it on purpose. Otherwise the default pick (the newest quiet incident) would
  // paint an OLD fault's conclusion onto live health, which is exactly what a new fault looks like before its own incident exists.
  const explicit = !!urlInc && active.some((i) => i.id === urlInc);
  const overlayOn = !!inc && (inc.activity === "live" || explicit);
  const mr = useMemo(() => (overlayOn ? rolesFromInvestigation(invQ.data, ids, incId) : rolesFromInvestigation(undefined, ids, null)), [overlayOn, invQ.data, ids, incId]);
  const roles = useMemo(() => {
    const r: Record<string, MapRole> = {};
    if (mr.origin) r[mr.origin] = "origin";
    for (const a of mr.affected) r[a] = "affected";
    return r;
  }, [mr]);
  const pastIncident = inc && !overlayOn && invQ.data?.status === "completed" ? inc.id : null;

  const alerts = useMemo(() => (ov.data?.recent_activity ?? []).slice(0, 6).map((a) => ({ ...a, key: `${a.incident_id}|${a.at}|${a.title}` })), [ov.data]);
  const newAlerts = useNewIds(ov.data ? alerts.map((a) => a.key) : undefined);
  const newIncidents = useNewIds(incidents.data ? active.map((i) => i.id) : undefined);

  if (topo.isError) return <Problem title="Could not load the system" error={topo.error}>The Overview needs the topology from the TRACE API.</Problem>;

  const o = ov.data;
  const unknownAll = nodes.length > 0 && count("unknown") === nodes.length;
  const bad = count("degraded") + count("failing");
  const health = !nodes.length ? "—" : unknownAll ? "Unknown" : bad ? `${bad} need${bad === 1 ? "s" : ""} attention` : "Healthy";
  const href = (id: string) => `/services/${id}${incId ? `?i=${incId}` : ""}`;
  const incLive = inc?.activity === "live";
  const first = inc ? [...inc.alerts].sort((a, b) => a.detected_at.localeCompare(b.detected_at))[0] : undefined;
  const top = invQ.data?.status === "completed" ? invQ.data.hypotheses[0] : undefined;
  const srcs = srcQ.data?.sources ?? [];

  const kpis = (
    <section aria-label="Key figures" className="grid grid-cols-2 gap-3 xl:grid-cols-4">
      <StatTile dark icon={unknownAll || bad ? TriangleAlert : CheckCircle2} label="System health" value={health} sub={nodes.length ? `${count("healthy")} healthy · ${count("degraded")} degraded · ${count("failing")} failing` : " "} loading={topo.isLoading} href="/services" />
      <StatTile icon={ShieldAlert} tone={liveList.length ? "crit" : active.length ? "warn" : "neutral"} label="Active incidents" value={incidents.data ? active.length : "—"} sub={incidents.data ? `${liveList.length} alerting now · ${quietList.length} quiet` : " "} loading={incidents.isLoading} href="/incidents" />
      <StatTile icon={Siren} tone="accent" label="Alerts today" value={o ? o.incidents.alerts_today : "—"} sub={o ? `detection worker ${o.worker.state.replace("_", " ")}` : " "} loading={ov.isLoading} href="/monitoring" />
      <StatTile icon={Boxes} label="Services monitored" value={nodes.length || "—"} sub="in the live topology" loading={topo.isLoading} href="/services" />
    </section>
  );

  const incidentCard = (
    <section className={cn("card overflow-hidden", inc && newIncidents.has(inc.id) && "alert-shake")} aria-label="Incident needing attention" data-testid="main-incident" data-incident={inc?.id ?? ""}>
      <div className={cn("h-1", incLive ? "bg-crit" : inc ? "bg-warn-bright" : "bg-ok-bright")} aria-hidden />
      <div className="p-5">
        {!incidents.data ? (incidents.isError ? <p className="text-[14px] text-dim">Incidents could not be read from the API.</p> : <Skeleton className="h-28" />) : !inc ? (
          <p className="text-[14.5px] text-muted" data-testid="no-incident">{incId ? "Loading…" : `No open incident. TRACE is watching ${nodes.length || "every"} services and opens one when an alert arrives.`}</p>
        ) : (
          <div className="flex flex-wrap items-start justify-between gap-x-8 gap-y-4">
            <div className="min-w-0 max-w-[820px]">
              <div className="flex flex-wrap items-center gap-2"><SeverityStatus severity={inc.severity} /><span className="id rounded-full bg-tint px-2.5 py-0.5 text-muted">{inc.id}</span><IncidentState status={inc.status} /><ActivityTag activity={inc.activity} /></div>
              <h2 className="mt-2 text-[21px] font-bold leading-snug tracking-tight">{inc.title}</h2>
              <dl className="mt-3 grid gap-x-8 gap-y-1.5 text-[13.5px] sm:grid-cols-2">
                <div className="flex gap-2"><dt className="w-28 shrink-0 text-dim">Alert</dt><dd className="min-w-0 truncate">{first ? `${first.prometheus_alert ?? first.rule ?? first.metric}` : "—"}</dd></div>
                <div className="flex gap-2"><dt className="w-28 shrink-0 text-dim">Alerting service</dt><dd><Link href={href(inc.service)} className="font-medium hover:text-accent">{nodes.find((n) => n.id === inc.service)?.label ?? inc.service}</Link></dd></div>
                <div className="flex gap-2"><dt className="w-28 shrink-0 text-dim">Detected</dt><dd className="num">{fmtTime(inc.first_detected_at)} UTC <span className="text-dim">({ago(inc.first_detected_at)})</span></dd></div>
                <div className="flex gap-2"><dt className="w-28 shrink-0 text-dim">Alerts</dt><dd className="num">{inc.alert_count}</dd></div>
              </dl>
              <div className="mt-3 flex flex-wrap items-center gap-2 text-[13px]" data-testid="incident-sources">
                <span className="text-dim">Evidence:</span>
                {srcs.length ? srcs.map((s) => <span key={s.source} className={cn("rounded-full border px-2.5 py-0.5", s.records ? "border-evid/30 bg-evid-soft text-evid" : "border-line text-dim")}>{sourceChipText(s, SOURCE_LABEL[s.source].short)}</span>) : <span className="text-dim">{srcQ.isLoading ? "checking…" : "none collected"}</span>}
              </div>
              {top && <p className="mt-3 rounded-lg bg-ai-soft/60 px-3.5 py-2.5 text-[13.5px]" data-testid="main-conclusion"><b className="font-semibold text-ai">Gemini’s conclusion:</b> {top.cause} <span className="text-dim">(confidence {top.confidence}, a hypothesis)</span></p>}
            </div>
            <div className="flex w-full shrink-0 flex-wrap items-center gap-2.5 sm:w-auto">
              <Link href={`/incidents/${inc.id}#investigation`} className="btn btn-primary h-11 flex-1 justify-center rounded-xl px-5 text-[14.5px] font-semibold sm:flex-none" data-testid="investigate-link"><Sparkles className="size-4" />{invQ.data?.status === "completed" ? "Open investigation" : "Investigate with Gemini"}</Link>
              <Link href={`/incidents/${inc.id}`} className="btn btn-secondary h-11 flex-1 justify-center rounded-xl px-4 text-[14px] sm:flex-none">Open incident</Link>
            </div>
          </div>
        )}
        {active.length > 1 && (
          <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-line pt-3 text-[13px]" role="group" aria-label="Other open incidents">
            <span className="text-dim">Open incidents:</span>
            {active.slice(0, 6).map((i) => (
              <button key={i.id} type="button" aria-pressed={i.id === incId} onClick={() => set(i.id === active[0]?.id ? null : i.id)} data-testid="incident-chip" data-incident={i.id}
                className={cn("inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 hover:bg-tint", i.id === incId ? "border-accent bg-accent-soft text-accent" : "border-line text-muted", newIncidents.has(i.id) && "alert-shake")}>
                <span className={cn("size-2 rounded-full", SEV_BAR[i.severity])} />{i.id}</button>))}
            {active.length > 6 && <Link href="/incidents" className="text-accent hover:underline">+{active.length - 6} more</Link>}
          </div>
        )}
      </div>
    </section>
  );

  const map = (
    <Card title="How services depend on each other" hint="Left to right: a service calls the services to its right. Drag to pan, Ctrl and wheel to zoom, or use the buttons.">
      <div className="min-w-0">{!topo.data ? <Skeleton className="h-[460px]" /> : <DependencyMap topology={topo.data} roles={roles} observed={observed} flowing={!!incLive && !!mr.origin} investigated={mr.phase === "completed" && !!mr.origin} hrefFor={href} />}</div>
      {topo.data && <div className="mt-5"><DependencyFacts topology={topo.data} roles={roles} edgeCheck={edgeCheck.data} state={mr} incidentId={incId} quiet={!incLive} pastIncident={pastIncident} /></div>}
    </Card>
  );

  const recent = (
    <Card title="Recent alerts" hint={o ? `${o.incidents.alerts_today} alert${o.incidents.alerts_today === 1 ? "" : "s"} today` : undefined} action={<Link href="/incidents" className="inline-flex items-center gap-1 text-[13px] font-semibold text-accent hover:underline">All incidents<ArrowRight className="size-3.5" /></Link>}>
      {!o ? (ov.isError ? <p className="text-[13.5px] text-dim">Unavailable: the overview could not be read.</p> : <Skeleton className="h-32" />) : !alerts.length ? <p className="text-[13.5px] text-muted">No alerts have been recorded yet.</p> : (
        <ul className="divide-y divide-line" data-testid="recent-alerts">
          {alerts.map((a) => (
            <li key={a.key} data-testid="recent-alert" data-new={newAlerts.has(a.key)} className={cn("rounded-lg", newAlerts.has(a.key) && "alert-shake")}>
              <Link href={`/incidents/${a.incident_id}`} className="group flex items-center gap-3 px-1 py-2.5">
                <span className={cn("h-9 w-1 shrink-0 rounded", SEV_BAR[a.severity])} />
                <span className="min-w-0 flex-1"><span className="block truncate text-[14px] font-semibold group-hover:text-accent">{a.title}</span><span className="t-meta block truncate">{a.detail}</span></span>
                <span className="shrink-0 text-right"><span className="num block text-[12.5px] text-muted">{fmtTime(a.at)}</span><span className="id text-[12px] text-dim">{a.incident_id}</span></span>
              </Link></li>))}
        </ul>
      )}
    </Card>
  );

  return (
    <div className="space-y-4">
      <PageHead title="Overview" lede="Service health, the incident that needs attention, and how services depend on each other, from live telemetry." actions={<AlertBell />} />
      {kpis}
      {incidentCard}
      {map}
      {recent}
      <p className="t-meta"><Activity className="mr-1.5 inline size-3.5 align-[-2px]" />Metrics history, detection activity and recovery are on <Link href="/monitoring" className="text-accent hover:underline">Monitoring</Link>; telemetry sources are on <Link href="/system" className="text-accent hover:underline">System health</Link>; fault experiments have their own <Link href="/admin" className="text-accent hover:underline">workspace</Link>.</p>
    </div>
  );
}
