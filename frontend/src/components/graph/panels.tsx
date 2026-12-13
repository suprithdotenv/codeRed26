"use client";
import Link from "next/link";
import { ArrowRight, ChevronRight, Clock, Crosshair, ShieldAlert, Sparkles, TrendingUp, TriangleAlert, X, type LucideIcon } from "lucide-react";
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { createContext, useContext, useState, type ReactNode } from "react";
import { useAdminCluster, useService, useSeries } from "@/lib/hooks";
import { SOURCE_LABEL } from "@/lib/graph";
import type { EvidenceItem, IncidentSummary, InvestigationView, ServiceNode, SourceName, Topology } from "@/lib/types";
import { ago, cn, fmtNum, fmtTime, istIso, istText } from "@/lib/utils";
import { Skeleton } from "@/components/ui/primitives";
import { Delta } from "./widgets";

/** True when a panel is shown inside a Drawer, which already has its own close button. */
export const InDrawer = createContext(false);
const H = ({ children }: { children: ReactNode }) => <h3 className="mb-2 text-[12.5px] font-medium text-dim">{children}</h3>;

function Spark({ points, label }: { points: { v: number }[]; label: string }) {
  if (points.length < 2) return null;
  const vs = points.map((p) => p.v); const lo = Math.min(...vs), hi = Math.max(...vs); const r = hi - lo || 1;
  const d = points.map((p, i) => `${(i / (points.length - 1)) * 84},${18 - ((p.v - lo) / r) * 16}`).join(" ");
  return <svg role="img" aria-label={label} viewBox="0 0 84 20" className="h-5 w-[84px] shrink-0"><polyline points={d} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" strokeLinecap="round" /></svg>;
}

function MetricRow({ service, id, label, value, baseline, unit, reason, minutes }: { service: string; id: string | null; label: string; value: number | null; baseline: number | null; unit: string; reason: string | null; minutes: number }) {
  const s = useSeries(service, id ?? "", minutes);
  const spark = id && s.data?.points?.length ? s.data.points.map((p) => ({ v: p.v })) : [];
  return (
    <li className="flex items-center justify-between gap-3 py-2">
      <span className="min-w-0 text-[13.5px]">{label}</span>
      <span className="flex items-center gap-3 text-right">
        <span className="text-muted"><Spark points={spark} label={`${label}, last hour`} /></span>
        <span className="min-w-[96px] text-[13.5px]">{value === null ? <span className="text-dim">{reason ?? "no data"}</span> : <><b className="num font-medium">{fmtNum(value, value < 1 ? 3 : 1)} {unit}</b>{baseline !== null && <span className="block text-[12px] text-dim">normally {fmtNum(baseline, baseline < 1 ? 3 : 1)}</span>}</>}</span>
      </span>
    </li>
  );
}

export function EvidenceList({ items }: { items: EvidenceItem[] }) {
  const [open, setOpen] = useState<string | null>(null);
  if (!items.length) return <p className="text-[13px] text-muted">No records.</p>;
  return (
    <ul className="divide-y divide-line border-y border-line">
      {items.slice(0, 40).map((e) => {
        const on = open === e.evidence_id;
        return (
          <li key={e.evidence_id}>
            <button type="button" aria-expanded={on} onClick={() => setOpen(on ? null : e.evidence_id)} className="flex w-full items-start gap-2 py-2.5 text-left">
              <ChevronRight className={cn("mt-0.5 size-3.5 shrink-0 text-dim transition-transform", on && "rotate-90")} />
              <span className="min-w-0 flex-1"><span className="t-meta num block">{fmtTime(e.timestamp)} · {SOURCE_LABEL[e.source].short}</span>
                <span className={cn("block text-[13.5px] [overflow-wrap:anywhere]", !on && "line-clamp-2")}>{istText(e.content)}</span></span>
            </button>
            {on && (
              <div className="space-y-1.5 pb-3 pl-[22px] text-[12.5px] text-muted">
                <div>Retrieval relevance {fmtNum(e.relevance, 2)}{e.metric ? ` · ${e.metric}` : ""}{e.trace_id ? ` · trace ${e.trace_id.slice(0, 12)}` : ""}</div>
                <details><summary className="cursor-pointer text-accent">Show the query</summary><code className="id mt-1 block whitespace-pre-wrap break-all text-muted">{e.query}</code></details>
                <div className="t-meta">{e.evidence_id}</div>
              </div>
            )}
          </li>
        );
      })}
      {items.length > 40 && <li className="py-2 text-[12.5px] text-dim">Showing 40 of {items.length}. The incident’s Evidence tab has them all.</li>}
    </ul>
  );
}

export const METRIC_ID: Record<string, string> = { "Error rate": "error_rate", "Latency p95": "latency_p95", Throughput: "throughput", CPU: "cpu", "Memory (% of limit)": "memory_pct" };
type Tab = "overview" | "metrics" | "logs" | "traces" | "cluster";
const TABS: { id: Tab; label: string }[] = [{ id: "overview", label: "Overview" }, { id: "metrics", label: "Metrics" }, { id: "logs", label: "Logs" }, { id: "traces", label: "Traces" }, { id: "cluster", label: "Cluster" }];
const TAB_OF: Record<SourceName, Tab> = { prometheus: "metrics", loki: "logs", jaeger: "traces", kubernetes: "cluster" };

function Kpi({ icon: Icon, tint, label, children }: { icon: LucideIcon; tint: string; label: string; children: ReactNode }) {
  return <div className="flex min-w-0 items-start gap-1.5"><span className={cn("mt-0.5 grid size-7 shrink-0 place-items-center rounded-full", tint)}><Icon className="size-3.5" strokeWidth={2} /></span><div className="min-w-0 whitespace-nowrap leading-tight"><div className="text-[12px] text-muted">{label}</div>{children}</div></div>;
}

/** The contextual panel: one service, in the context of an incident when there is one. Every number is read from the API; nothing is placeholder. */
export function ContextPanel(p: {
  svc: ServiceNode; topology: Topology; observed?: Record<string, boolean>; incident: IncidentSummary | null; incidentIsOrigin: boolean; investigation?: InvestigationView;
  evidence: EvidenceItem[]; openSource: SourceName | null; minutes: number; focused: boolean;
  onSelect: (id: string) => void; onFocus: () => void; onClose: () => void; onSource: (s: SourceName | null) => void;
}) {
  const { svc, incident } = p;
  const bare = useContext(InDrawer);
  const detail = useService(svc.id);
  const cluster = useAdminCluster();
  const sm = Math.min(p.minutes, 120);   // per-service history is limited to two hours by the API
  const span = sm >= 120 ? "2 hours" : "hour";
  const err = useSeries(svc.id, "error_rate", sm);
  const k = cluster.data?.services.find((s) => s.service === svc.id);
  const [tabState, setTab] = useState<{ key: string; tab: Tab }>({ key: "", tab: "overview" });
  const sourceTab = p.openSource ? TAB_OF[p.openSource] : null;
  const key = `${svc.id}|${p.openSource ?? ""}`;
  const tab: Tab = tabState.key === key ? tabState.tab : sourceTab ?? "overview";
  const metric = (n: string) => detail.data?.metrics.find((m) => m.name === n);
  const er = metric("Error rate"), lat = metric("Latency p95"), thr = metric("Throughput");
  const label = (id: string) => p.topology.nodes.find((n) => n.id === id)?.label ?? id;
  const mine = p.evidence.filter((e) => e.service === svc.id);
  const bySource = (s: SourceName) => mine.filter((e) => e.source === s);
  const worse = (v: number | null | undefined, b: number | null | undefined, tol: number) => v != null && b != null && v > b * (1 + tol) && v - b > 1e-6;
  const valClass = (bad: boolean) => cn("num text-[18px] font-bold", bad ? "text-crit" : "text-fg");
  const pts = (err.data?.points ?? []).map((q) => ({ t: q.t, v: q.v }));
  const ai = p.investigation?.ai.available ? p.investigation : undefined;
  const top = ai?.hypotheses[0];
  const verdict = top && ai ? (() => { const cs = ai.claims.filter((c) => c.hypothesis_rank === top.rank); return cs.some((c) => c.outcome === "CONTRADICTED") ? "Contradicted" : cs.length && cs.every((c) => c.outcome === "VERIFIED") ? "Verified" : "Not verified"; })() : null;
  const title = incident && p.incidentIsOrigin ? incident.title : svc.label;
  const hl = svc.health === "failing" ? "Failing" : svc.health === "degraded" ? "Degraded" : svc.health === "healthy" ? "Healthy" : "No telemetry";
  const hlTone = svc.health === "failing" ? "bg-crit-soft text-crit" : svc.health === "degraded" ? "bg-warn-soft text-warn" : svc.health === "healthy" ? "bg-ok-soft text-ok" : "bg-tint text-muted";

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="shrink-0 px-4 pt-4">
        <div className="flex items-center gap-2 whitespace-nowrap text-[12.5px] font-semibold">
          {incident ? <span className="inline-flex items-center gap-1 rounded-full bg-crit-soft px-2.5 py-1 text-crit"><ShieldAlert className="size-3.5" strokeWidth={2.4} />Incident</span> : <span className={cn("rounded-full px-2.5 py-1", hlTone)}>{hl}</span>}
          {incident ? <span className="id rounded-full bg-tint px-2.5 py-1 text-muted">#{incident.id}</span> : <span className="rounded-full bg-tint px-2.5 py-1 text-muted">Service</span>}
          <span className="ml-auto flex items-center gap-2">
            {incident ? <Link href={`/incidents/${incident.id}`} className="flex items-center gap-1 text-accent hover:underline">View details<ArrowRight className="size-3.5" /></Link> : <Link href={`/services?s=${svc.id}`} className="flex items-center gap-1 text-accent hover:underline">Service page<ArrowRight className="size-3.5" /></Link>}
            {!bare && <button type="button" className="grid size-7 place-items-center rounded-lg text-dim hover:bg-tint hover:text-fg" onClick={p.onClose} aria-label="Close panel"><X className="size-4" /></button>}
          </span>
        </div>
        <h2 className="mt-3 text-[20px] font-bold leading-tight tracking-tight">{title}</h2>
        <p className="mt-0.5 line-clamp-1 text-[13px] leading-snug text-muted" title={svc.health_reason}>{incident ? `${hl === "Healthy" ? "Healthy now" : hl} · ${p.incidentIsOrigin ? "" : `part of ${incident.id} · `}${incident.alert_count} alert${incident.alert_count === 1 ? "" : "s"} · first seen ${ago(incident.first_detected_at)}` : svc.health_reason}</p>

        <div className="mt-3 grid grid-cols-3 gap-2" title="Change is against this service’s own usual level">
          <Kpi icon={TriangleAlert} tint="bg-crit-soft text-crit" label="Error rate">{!er ? <Skeleton className="mt-1 h-5 w-14" /> : er.value === null ? <div className="text-[13px] text-dim">no data</div> : <><div className={valClass(worse(er.value, er.baseline, 0.2))}>{fmtNum(er.value, er.value < 1 ? 2 : 1)}%</div><Delta now={er.value} base={er.baseline} goodWhen="down" /></>}</Kpi>
          <Kpi icon={Clock} tint="bg-accent-soft text-accent" label="Latency">{!lat ? <Skeleton className="mt-1 h-5 w-14" /> : lat.value === null ? <div className="text-[13px] text-dim">no data</div> : <><div className={valClass(worse(lat.value, lat.baseline, 0.5))}>{fmtNum(lat.value, 0)}ms</div><Delta now={lat.value} base={lat.baseline} goodWhen="down" /></>}</Kpi>
          <Kpi icon={TrendingUp} tint="bg-tint text-muted" label="Traffic">{!thr ? <Skeleton className="mt-1 h-5 w-14" /> : thr.value === null ? <div className="text-[13px] text-dim">no data</div> : <><div className="num text-[18px] font-bold">{fmtNum(thr.value, thr.value < 1 ? 2 : 1)}<span className="text-[12px] font-semibold text-muted"> /s</span></div><Delta now={thr.value} base={thr.baseline} goodWhen="neutral" /></>}</Kpi>
        </div>

        <div role="tablist" aria-label="Service telemetry" className="mt-2.5 flex gap-3 border-b border-line">
          {TABS.map((t) => {
            const n = t.id === "logs" ? bySource("loki").length : t.id === "traces" ? bySource("jaeger").length : t.id === "cluster" ? bySource("kubernetes").length : t.id === "metrics" ? bySource("prometheus").length : 0;
            return <button key={t.id} role="tab" type="button" aria-selected={tab === t.id} onClick={() => setTab({ key, tab: t.id })}
              className={cn("-mb-px whitespace-nowrap border-b-2 pb-2 text-[12.5px] font-semibold transition-colors", tab === t.id ? "border-accent text-accent" : "border-transparent text-muted hover:text-fg")}>{t.label}{n > 0 && <span className="ml-1 text-[11px] font-bold text-evid">{n}</span>}</button>;
          })}
        </div>
      </div>

      <div role="tabpanel" className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
        {tab === "overview" && (
          <div className="space-y-4">
            <div>
              <div className="h-[100px]" role="img" title={`Error rate from Prometheus span metrics, last ${span}, IST${p.minutes > 120 ? ". Per-service history is limited to two hours." : ""}`} aria-label={`Error rate for ${svc.label}, last ${span}`}>
                {err.isLoading ? <Skeleton className="h-full" /> : err.data?.state === "OK" && pts.length > 1 ? (
                  <ResponsiveContainer width="100%" height="100%">
                    <AreaChart data={pts} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
                      <defs><linearGradient id="errfill" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor="#ef4444" stopOpacity={0.3} /><stop offset="100%" stopColor="#ef4444" stopOpacity={0.03} /></linearGradient></defs>
                      <CartesianGrid stroke="#e0e8ea" vertical={false} />
                      <XAxis dataKey="t" tickFormatter={(t: string) => istIso(t).slice(11, 16)} tick={{ fontSize: 11, fill: "#54686e" }} axisLine={false} tickLine={false} minTickGap={36} />
                      <YAxis tickFormatter={(v: number) => `${+v.toFixed(v < 1 ? 2 : 1)}%`} tick={{ fontSize: 11, fill: "#54686e" }} axisLine={false} tickLine={false} width={48} tickCount={3} domain={[0, (m: number) => Math.max(0.1, m)]} />
                      <Tooltip formatter={(v) => [`${fmtNum(Number(v), 2)}%`, "Error rate"]} labelFormatter={(t) => `${istIso(String(t)).slice(11, 16)} IST`} contentStyle={{ borderRadius: 10, border: "1px solid #e0e8ea", fontSize: 12 }} />
                      <Area type="monotone" dataKey="v" stroke="#ef4444" strokeWidth={2} fill="url(#errfill)" isAnimationActive={false} dot={false} />
                    </AreaChart>
                  </ResponsiveContainer>
                ) : <div className="grid h-full place-items-center rounded-xl bg-tint px-4 text-center text-[13px] text-muted">{err.data?.reason ?? "No error-rate samples for this service."}</div>}
              </div>
            </div>
            <div className="space-y-2 text-[13.5px]">
              {([["Called by", svc.callers], ["Calls", svc.callees]] as const).map(([w, ids]) => (
                <div key={w} className="flex items-baseline gap-3"><span className="w-[64px] shrink-0 text-dim">{w}</span>
                  <span className="flex flex-wrap gap-x-3 gap-y-1">{ids.length ? ids.map((id) => {
                    const seen = w === "Called by" ? p.observed?.[`${id}->${svc.id}`] : p.observed?.[`${svc.id}->${id}`];
                    return <button key={id} type="button" onClick={() => p.onSelect(id)} title={seen === false ? "Declared in the architecture; no trace has seen this call" : seen ? "Seen in traces" : undefined}
                      className={cn("font-semibold text-accent hover:underline", seen === false && "border-b border-dotted border-accent")}>{label(id)}</button>;
                  }) : <span className="text-dim">nothing</span>}</span></div>))}
              <button type="button" className="btn btn-secondary btn-sm !mt-3" onClick={p.onFocus}><Crosshair className="size-3.5" />{p.focused ? "Show whole system" : `Focus on ${svc.label}`}</button>
            </div>
          </div>
        )}
        {tab === "metrics" && (
          <div>
            {!detail.data ? <Skeleton className="h-32" /> : <ul className="divide-y divide-line">{detail.data.metrics.map((m) => <MetricRow key={m.name} service={svc.id} id={METRIC_ID[m.name] ?? null} label={m.name} value={m.value} baseline={m.baseline} unit={m.unit} reason={m.unavailable_reason} minutes={sm} />)}</ul>}
            {bySource("prometheus").length > 0 && <div className="mt-4"><H>Retrieved for {incident?.id}</H><EvidenceList items={bySource("prometheus")} /></div>}
          </div>
        )}
        {(tab === "logs" || tab === "traces") && (() => {
          const src: SourceName = tab === "logs" ? "loki" : "jaeger"; const items = bySource(src);
          return items.length ? <div><H>{SOURCE_LABEL[src].long} retrieved for {incident?.id}</H><EvidenceList items={items} /></div>
            : <p className="rounded-xl bg-tint p-4 text-[13.5px] leading-relaxed text-muted">{incident ? `No ${SOURCE_LABEL[src].short.toLowerCase()} were retrieved for ${svc.label} in ${incident.id}.` : `${SOURCE_LABEL[src].short} appear here once an incident involving this service has evidence.`} <Link href={incident ? `/incidents/${incident.id}?tab=evidence` : "/evidence"} className="font-semibold text-accent hover:underline">Open evidence</Link></p>;
        })()}
        {tab === "cluster" && (
          <div className="space-y-4">
            {!k ? <Skeleton className="h-20" /> : (
              <div>
                <H>Kubernetes</H>
                <p className="mb-2 text-[13.5px]"><b>{k.available} of {k.desired}</b> pods ready, {k.restarts ? `${k.restarts} restart${k.restarts === 1 ? "" : "s"}` : "no restarts"}.</p>
                <ul className="divide-y divide-line rounded-xl border border-line">{k.pods.map((x) => (
                  <li key={x.name} className="flex items-center gap-2 px-3 py-2 text-[13px]"><span className={cn("size-2 shrink-0 rounded-full", x.ready ? "bg-ok" : "bg-crit")} /><span className="id min-w-0 flex-1 truncate" title={x.name}>{x.name}</span><span className="shrink-0 text-dim">{x.reason ?? x.phase}{x.restarts ? ` · ${x.restarts} restarts` : ""}</span></li>))}</ul>
              </div>
            )}
            {bySource("kubernetes").length > 0 && <div><H>Cluster events retrieved for {incident?.id}</H><EvidenceList items={bySource("kubernetes")} /></div>}
          </div>
        )}
      </div>

      <div className="shrink-0 space-y-2.5 border-t border-line px-4 py-3">
        <div className="rounded-2xl border border-[#e2d6f7] bg-ai-soft p-3">
          <div className="flex items-center gap-2"><Sparkles className="size-4 text-ai" strokeWidth={2.2} />
            <b className="whitespace-nowrap text-[13.5px]">{top ? "AI Insights" : "Suspected cause"}</b>
            <span className="rounded-md bg-white/70 px-1.5 py-0.5 text-[10.5px] font-semibold text-ai" title={top ? undefined : ("Derived from alerts and the dependency map; not an AI result. " + (p.investigation && !p.investigation.ai.available ? "No model is configured, so ORBIT proposes no AI causes and simulates none." : "No investigation has run for this incident yet."))}>{top ? (verdict ?? "Not verified") : "Structural"}</span>
            {incident && <Link href={`/incidents/${incident.id}?tab=investigation`} className="ml-auto rounded-lg bg-[#0e7570] px-3 py-1 text-[12px] font-semibold text-white hover:bg-[#0a5c58]">Investigate</Link>}</div>
          <p className="mt-1.5 line-clamp-2 text-[12.5px] leading-snug text-fg" title={top ? top.cause : undefined}>{top ? top.cause : incident ? (p.incidentIsOrigin ? `${svc.label} is the deepest alerting service in the call chain of ${incident.id}, so it is the structural suspect. This comes from alerts and the dependency map, not proof.` : `${svc.label} is alerting alongside ${incident.id}. The structural suspect for it is ${label(incident.service)}, from alerts and the dependency map, not proof.`) : svc.health === "healthy" ? `${svc.label} is healthy. No alert is open on it.` : svc.health_reason}</p>
          
        </div>
      </div>
    </div>
  );
}

/** Shown when nothing is open and nothing is alerting. */
export function CalmPanel({ nodes }: { nodes: ServiceNode[] }) {
  return (
    <div className="space-y-3 p-5">
      <h2 className="text-[20px] font-bold tracking-tight">Select a service</h2>
      <p className="text-[13.5px] leading-relaxed text-muted">{nodes.length ? `Nothing is alerting across ${nodes.length} services.` : "Loading the system."} Choose a service on the graph to see its health, dependencies, metrics, logs, traces and pods.</p>
      <ul className="space-y-2 text-[13.5px] text-muted">
        <li><b className="text-fg">Click</b> a service to open it here.</li>
        <li><b className="text-fg">Hover</b> to highlight what it calls and who calls it.</li>
        <li><b className="text-fg">Pick an incident</b> in the timeline below to see where it spread.</li>
      </ul>
    </div>
  );
}
