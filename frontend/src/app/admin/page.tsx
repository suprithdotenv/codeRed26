"use client";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { AlertTriangle, ChevronDown, ChevronRight, FlaskConical, Loader2, Octagon, RotateCcw, ShieldAlert, Syringe } from "lucide-react";
import { Badge, EmptyState, ErrorState, Mono, PageHeader, Panel, Skeleton, Stat, type Tone } from "@/components/ui/primitives";
import { api, ApiError } from "@/lib/api";
import { useAdminAudit, useAdminCluster, useAdminExperiments, useAdminMutation, useAdminScenarios, useAdminStatus } from "@/lib/hooks";
import type { ClusterService, Experiment, ScenarioDef } from "@/lib/types";
import { cn, fmtTime } from "@/lib/utils";

const STATUS_TONE: Record<Experiment["status"], Tone> = {
  injecting: "warn", running: "warn", rolling_back: "info", completed: "ok", stopped: "ok", failed: "crit", rollback_failed: "crit",
};
const SVC_TONE: Record<ClusterService["state"], Tone> = { healthy: "ok", degraded: "warn", failing: "crit" };
const msg = (e: unknown) => (e instanceof ApiError ? e.message : e instanceof Error ? e.message : String(e));
const fmtDur = (s: number | null) => (s == null ? "—" : s >= 60 ? `${Math.floor(s / 60)}m ${Math.round(s % 60)}s` : `${Math.round(s)}s`);
const ACTIVE = new Set(["injecting", "running", "rolling_back", "rollback_failed"]);

export default function AdminPage() {
  const status = useAdminStatus();
  const cluster = useAdminCluster();
  const scen = useAdminScenarios();
  const hist = useAdminExperiments();
  const active = hist.data?.items.find((e) => ACTIVE.has(e.status));
  const enabled = status.data?.chaos_enabled === true;

  return (
    <>
      <PageHeader title="Admin Control Center"
        subtitle="Run predefined, reversible faults against Online Boutique, watch TRACE react, and restore the cluster. Nothing here accepts commands or YAML."
        actions={status.data && <Badge tone={enabled ? "warn" : "neutral"} dot>{enabled ? "fault injection enabled" : "fault injection disabled"}</Badge>} />
      {status.data && !enabled && (
        <div className="mb-3 flex items-start gap-2 rounded-card border border-warn/25 bg-warn/[0.06] p-3 text-[12px] text-muted"><ShieldAlert className="mt-0.5 size-3.5 shrink-0 text-warn" />
          <span>{status.data.note} Cluster and history remain read-only visible. Enable it on the backend with <code className="font-mono text-[11px]">TRACE_CHAOS_ENABLED=true</code>.</span></div>
      )}

      <ClusterPanel cluster={cluster} />
      {active && <ActivePanel exp={active} />}
      <div className="mt-3 grid gap-3 xl:grid-cols-[1.25fr_1fr]">
        <Launcher scenarios={scen.data?.scenarios} loading={scen.isLoading} error={scen.error} enabled={enabled} busy={!!active} activeId={active?.id} services={cluster.data?.services} />
        <ServicesPanel cluster={cluster} />
      </div>
      <History items={hist.data?.items} loading={hist.isLoading} error={hist.error} />
      <Audit />
    </>
  );
}

/* ------------------------------------------------------------------ cluster */
function ClusterPanel({ cluster }: { cluster: ReturnType<typeof useAdminCluster> }) {
  const d = cluster.data;
  if (cluster.error) return <ErrorState title="Cluster unavailable" error={cluster.error} />;
  const nodesReady = d?.nodes.filter((n) => n.ready).length ?? 0;
  const healthySvc = d?.services.filter((s) => s.state === "healthy").length ?? 0;
  return (
    <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
      <Stat label="Nodes ready" value={d ? `${nodesReady}/${d.nodes.length}` : "—"} tone={d ? (nodesReady === d.nodes.length ? "ok" : "crit") : "neutral"} sub={d?.nodes[0]?.kubelet} loading={!d} />
      <Stat label="Pods running" value={d ? `${d.pods.running}/${d.pods.total}` : "—"} sub={d ? `${d.pods.ready} ready` : undefined} loading={!d} />
      <Stat label="Failed / not ready" value={d ? d.pods.failed.length : "—"} tone={d && d.pods.failed.length ? "crit" : "ok"} loading={!d} />
      <Stat label="Container restarts" value={d ? d.pods.restarts : "—"} sub="since pod start" loading={!d} />
      <Stat label="Services healthy" value={d ? `${healthySvc}/${d.services.length}` : "—"} tone={d ? (healthySvc === d.services.length ? "ok" : "warn") : "neutral"} loading={!d} />
      <Stat label="Active experiment" value={d ? (d.active_experiment?.id ?? "none") : "—"} tone={d?.active_experiment ? "warn" : "neutral"} sub={d?.active_experiment ? `${d.active_experiment.label} · ${d.active_experiment.target}` : undefined} loading={!d} />
    </div>
  );
}

function ServicesPanel({ cluster }: { cluster: ReturnType<typeof useAdminCluster> }) {
  const d = cluster.data;
  return (
    <Panel title="Service & pod status" bodyClassName="p-0" actions={d && <Badge>{d.services.length} deployments</Badge>}>
      {!d ? <div className="p-3.5"><Skeleton className="h-48" /></div> : (
        <table className="w-full text-[12px]">
          <thead><tr className="border-b border-line text-left"><th className="eyebrow px-3.5 py-2">Service</th><th className="eyebrow px-2 py-2">State</th><th className="eyebrow px-2 py-2 text-right">Ready</th><th className="eyebrow px-3.5 py-2 text-right">Restarts</th></tr></thead>
          <tbody className="divide-y divide-line">{d.services.map((s) => (
            <tr key={s.service}>
              <td className="px-3.5 py-1.5"><Mono>{s.service}</Mono>{!s.faultable && <span className="ml-1.5 text-[10.5px] text-dim" title="Never a fault target">protected</span>}
                {s.pods.some((p) => p.reason) && <div className="text-[10.5px] text-warn">{s.pods.filter((p) => p.reason).map((p) => p.reason).join(", ")}</div>}</td>
              <td className="px-2 py-1.5"><Badge tone={SVC_TONE[s.state]} dot>{s.state}</Badge></td>
              <td className="num px-2 py-1.5 text-right">{s.available}/{s.desired}</td>
              <td className="num px-3.5 py-1.5 text-right text-muted">{s.restarts}</td>
            </tr>))}</tbody>
        </table>
      )}
    </Panel>
  );
}

/* ------------------------------------------------------------------ active experiment */
function ActivePanel({ exp }: { exp: Experiment }) {
  const stop = useAdminMutation(() => api.adminStop(exp.id));
  const rb = useAdminMutation(() => api.adminRollback(exp.id));
  const total = exp.planned_duration_s;
  const elapsed = exp.remaining_s != null ? total - exp.remaining_s : exp.status === "running" ? 0 : total;
  const pct = Math.max(2, Math.min(100, (elapsed / total) * 100));
  const stuck = exp.status === "rollback_failed";
  return (
    <Panel className="mt-3" title={`Active experiment ${exp.id}`} icon={FlaskConical} tone={stuck ? "crit" : "warn"}
      actions={<Badge tone={STATUS_TONE[exp.status]} dot>{exp.status.replace("_", " ")}</Badge>}>
      <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1 text-[12.5px]">
        <span className="font-medium">{exp.label}</span><span>on <Mono>{exp.target}</Mono></span>
        <span className="text-dim">by {exp.triggered_by}</span>
        {exp.status === "running" && <span className="num ml-auto text-muted">auto-rollback in <b className="text-fg">{fmtDur(exp.remaining_s)}</b></span>}
      </div>
      <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-raised" role="progressbar" aria-valuenow={Math.round(pct)} aria-valuemin={0} aria-valuemax={100} aria-label="Experiment progress">
        <div className={cn("h-full rounded-full transition-all", stuck ? "bg-crit" : "bg-warn")} style={{ width: `${pct}%` }} /></div>
      {stuck && <p className="mt-2 text-[12px] text-crit">Rollback failed ({exp.rollback_attempts} attempts). The cluster may still hold the fault; new experiments are blocked until this is rolled back. {exp.error}</p>}
      <ol className="mt-3 max-h-32 space-y-0.5 overflow-y-auto text-[11.5px] text-muted">{exp.steps.map((s, i) => <li key={i}><Mono className="text-dim">{fmtTime(s.t)}</Mono> {s.msg}</li>)}</ol>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        {exp.status === "running" && <button onClick={() => stop.mutate(undefined)} disabled={stop.isPending} className="flex h-8 items-center gap-1.5 rounded-md border border-crit/30 bg-crit/10 px-3 text-[12.5px] text-crit hover:bg-crit/20 disabled:opacity-50"><Octagon className="size-3.5" />Stop &amp; roll back now</button>}
        {(stuck || exp.status === "running") && <button onClick={() => rb.mutate(undefined)} disabled={rb.isPending} className="flex h-8 items-center gap-1.5 rounded-md border border-line px-3 text-[12.5px] hover:bg-raised disabled:opacity-50"><RotateCcw className="size-3.5" />Roll back</button>}
        {exp.status === "rolling_back" && <span className="flex items-center gap-1.5 text-[12px] text-muted"><Loader2 className="size-3.5 animate-spin" />Restoring original configuration and verifying recovery…</span>}
        {(stop.error || rb.error) && <span className="text-[11.5px] text-crit">{msg(stop.error ?? rb.error)}</span>}
      </div>
    </Panel>
  );
}

/* ------------------------------------------------------------------ launcher */
function Launcher({ scenarios, loading, error, enabled, busy, activeId, services }: {
  scenarios?: ScenarioDef[]; loading: boolean; error: unknown; enabled: boolean; busy: boolean; activeId?: string; services?: ClusterService[];
}) {
  const [sid, setSid] = useState("cpu_stress");
  const sc = scenarios?.find((s) => s.id === sid);
  const [target, setTarget] = useState("frontend");
  const [dur, setDur] = useState(120);
  const [vals, setVals] = useState<Record<string, number | string>>({});
  const [confirming, setConfirming] = useState(false);

  useEffect(() => {
    if (!sc) return;
    setDur(sc.default_duration_s);
    setTarget((t) => (sc.targets.includes(t) ? t : sc.targets[0]));
    setVals(Object.fromEntries(sc.params.filter((p) => p.type === "int").map((p) => [p.name, p.default as number])));
  }, [sc?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const downs = sc?.downstream_options?.[target] ?? [];
  useEffect(() => { if (sc?.id === "network_latency") setVals((v) => ({ ...v, downstream: downs.includes(String(v.downstream)) ? v.downstream : downs[0] })); }, [target, sc?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const svcState = services?.find((s) => s.service === target)?.state;
  const invalid = !sc || dur < sc.min_duration_s || dur > sc.max_duration_s
    || sc.params.some((p) => p.type === "int" && (typeof vals[p.name] !== "number" || (vals[p.name] as number) < (p.min ?? 0) || (vals[p.name] as number) > (p.max ?? 0)));
  const blocked = !enabled || busy || svcState !== "healthy";

  return (
    <Panel title="Fault scenarios" icon={Syringe} actions={<Badge>{scenarios?.length ?? 0} predefined</Badge>}>
      {error ? <ErrorState error={error} /> : loading || !scenarios ? <Skeleton className="h-64" /> : (
        <>
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3" role="radiogroup" aria-label="Fault scenario">
            {scenarios.map((s) => (
              <button key={s.id} role="radio" aria-checked={s.id === sid} onClick={() => setSid(s.id)}
                className={cn("rounded-md border p-2.5 text-left text-[12px] transition-colors", s.id === sid ? "border-info/50 bg-info/[0.07]" : "border-line bg-raised/40 hover:bg-raised/70")}>
                <div className="font-medium">{s.label}</div><div className="mt-0.5 text-[11px] text-dim">max {fmtDur(s.max_duration_s)}</div></button>))}
          </div>
          {sc && (
            <div className="mt-3 space-y-3 border-t border-line pt-3">
              <p className="text-[12px] text-muted">{sc.summary}</p>
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="text-[11.5px] text-muted">Target service
                  <select aria-label="target service" value={target} onChange={(e) => setTarget(e.target.value)} className="mt-1 h-8 w-full rounded-md border border-line bg-raised px-2 text-[12.5px] text-fg outline-none">
                    {sc.targets.map((t) => <option key={t}>{t}</option>)}</select>
                  {sc.id === "config_failure" && sc.config_faults?.[target] && <span className="mt-1 block text-[10.5px] text-dim">Breaks <Mono>{sc.config_faults[target]}</Mono> (restored afterwards)</span>}</label>
                <label className="text-[11.5px] text-muted">Duration (seconds, {sc.min_duration_s}–{sc.max_duration_s})
                  <input aria-label="duration" type="number" value={dur} min={sc.min_duration_s} max={sc.max_duration_s} onChange={(e) => setDur(Number(e.target.value))}
                    className="mt-1 h-8 w-full rounded-md border border-line bg-raised px-2 text-[12.5px] text-fg outline-none" /></label>
                {sc.params.map((p) => p.type === "int" ? (
                  <label key={p.name} className="text-[11.5px] text-muted">{p.label} ({p.min}–{p.max})
                    <input aria-label={p.label} type="number" value={vals[p.name] ?? ""} min={p.min} max={p.max} onChange={(e) => setVals({ ...vals, [p.name]: Number(e.target.value) })}
                      className="mt-1 h-8 w-full rounded-md border border-line bg-raised px-2 text-[12.5px] text-fg outline-none" /></label>
                ) : (
                  <label key={p.name} className="text-[11.5px] text-muted">{p.label}
                    <select aria-label={p.label} value={String(vals.downstream ?? "")} onChange={(e) => setVals({ ...vals, downstream: e.target.value })} className="mt-1 h-8 w-full rounded-md border border-line bg-raised px-2 text-[12.5px] text-fg outline-none">
                      {downs.map((t) => <option key={t}>{t}</option>)}</select></label>))}
              </div>
              <dl className="grid gap-2 text-[11.5px] sm:grid-cols-2">
                <div><dt className="eyebrow">Expected impact</dt><dd className="mt-0.5 text-muted">{sc.risk}</dd></div>
                <div><dt className="eyebrow">Rollback</dt><dd className="mt-0.5 text-muted">{sc.rollback}</dd></div>
              </dl>
              <div className="flex flex-wrap items-center gap-3">
                <button onClick={() => setConfirming(true)} disabled={blocked || invalid} className="flex h-8 items-center gap-1.5 rounded-md border border-warn/40 bg-warn/10 px-3.5 text-[12.5px] font-medium text-warn hover:bg-warn/20 disabled:cursor-not-allowed disabled:opacity-40"><Syringe className="size-3.5" />Review &amp; inject…</button>
                <span className="text-[11.5px] text-dim">{!enabled ? "Disabled on the backend." : busy ? `Blocked: ${activeId} is still active (one experiment at a time).` : svcState !== "healthy" ? `${target} is ${svcState ?? "unknown"}; faults are only injected into healthy services.` : invalid ? "Fix the highlighted ranges." : "Nothing happens until you confirm."}</span>
              </div>
            </div>
          )}
          {confirming && sc && <ConfirmDialog sc={sc} target={target} dur={dur} vals={vals} onClose={() => setConfirming(false)} />}
        </>
      )}
    </Panel>
  );
}

function ConfirmDialog({ sc, target, dur, vals, onClose }: { sc: ScenarioDef; target: string; dur: number; vals: Record<string, number | string>; onClose: () => void }) {
  const [typed, setTyped] = useState("");
  const [ack, setAck] = useState(false);
  const start = useAdminMutation(() => api.adminStart({ scenario: sc.id, target, duration_s: dur, params: vals, confirm: true, confirm_target: typed }));
  useEffect(() => { const h = (e: KeyboardEvent) => e.key === "Escape" && onClose(); window.addEventListener("keydown", h); return () => window.removeEventListener("keydown", h); }, [onClose]);
  const ok = typed === target && ack;
  return (
    <div role="dialog" aria-modal="true" aria-labelledby="confirm-title" className="fixed inset-0 z-50 grid place-items-center bg-black/60 p-4" onClick={onClose}>
      <div className="w-full max-w-md rounded-card border border-line-strong bg-surface p-5 shadow-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center gap-2"><AlertTriangle className="size-4 text-warn" /><h2 id="confirm-title" className="text-[14px] font-semibold">Inject a real fault?</h2></div>
        <dl className="mt-3 space-y-1.5 rounded-md border border-line bg-raised/40 p-3 text-[12px]">
          <div className="flex justify-between"><dt className="text-muted">Scenario</dt><dd>{sc.label}</dd></div>
          <div className="flex justify-between"><dt className="text-muted">Target</dt><dd><Mono>{target}</Mono></dd></div>
          <div className="flex justify-between"><dt className="text-muted">Duration</dt><dd>{fmtDur(dur)} then automatic rollback</dd></div>
          {Object.entries(vals).map(([k, v]) => <div key={k} className="flex justify-between"><dt className="text-muted">{k}</dt><dd><Mono>{String(v)}</Mono></dd></div>)}
        </dl>
        <p className="mt-3 text-[12px] text-muted">This changes the live cluster: <span className="text-fg">{sc.risk}</span> You can stop and roll back at any time.</p>
        <label className="mt-3 block text-[11.5px] text-muted">Type <Mono className="text-fg">{target}</Mono> to confirm
          <input aria-label="type the service name to confirm" autoFocus value={typed} onChange={(e) => setTyped(e.target.value)} className="mt-1 h-8 w-full rounded-md border border-line bg-raised px-2 font-mono text-[12.5px] text-fg outline-none" /></label>
        <label className="mt-2 flex items-start gap-2 text-[11.5px] text-muted"><input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} className="mt-0.5" />I understand this will degrade <Mono>{target}</Mono> on the running cluster.</label>
        {start.error && <p className="mt-3 rounded-md bg-crit/10 p-2 text-[12px] text-crit">{msg(start.error)}</p>}
        <div className="mt-4 flex justify-end gap-2">
          <button onClick={onClose} className="h-8 rounded-md border border-line px-3 text-[12.5px] hover:bg-raised">Cancel</button>
          <button disabled={!ok || start.isPending} onClick={() => start.mutate(undefined, { onSuccess: onClose })} className="flex h-8 items-center gap-1.5 rounded-md border border-crit/40 bg-crit/15 px-3 text-[12.5px] font-medium text-crit hover:bg-crit/25 disabled:cursor-not-allowed disabled:opacity-40">
            {start.isPending && <Loader2 className="size-3.5 animate-spin" />}Inject fault</button>
        </div>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ history */
function History({ items, loading, error }: { items?: Experiment[]; loading: boolean; error: unknown }) {
  const [open, setOpen] = useState<string | null>(null);
  return (
    <Panel className="mt-3" title="Experiment history" bodyClassName="p-0" actions={<Badge>{items?.length ?? 0}</Badge>}>
      {error ? <div className="p-3.5"><ErrorState error={error} /></div> : loading ? <div className="p-3.5"><Skeleton className="h-24" /></div> : !items?.length ? (
        <EmptyState title="No experiments yet">Experiments you run appear here with their rollback, recovery and detection outcome.</EmptyState>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[860px] text-[12px]">
            <thead><tr className="border-b border-line text-left">{["", "ID", "Fault", "Target", "Started (UTC)", "Duration", "By", "Status", "Rollback", "Recovery", "TRACE"].map((h) => <th key={h} className="eyebrow px-2.5 py-2">{h}</th>)}</tr></thead>
            <tbody>{items.map((e) => {
              const isOpen = open === e.id;
              return (
                <HistoryRow key={e.id} e={e} isOpen={isOpen} toggle={() => setOpen(isOpen ? null : e.id)} />
              );
            })}</tbody>
          </table>
        </div>
      )}
    </Panel>
  );
}

function HistoryRow({ e, isOpen, toggle }: { e: Experiment; isOpen: boolean; toggle: () => void }) {
  const det = e.detection;
  const detLabel = !e.started_at ? "—" : det.detected_new ? `new alert +${det.first_alert_delay_s}s` : det.detected ? "re-observed" : "no alert";
  const detTone: Tone = det.detected_new ? "ok" : det.detected ? "info" : "neutral";
  return (
    <>
      <tr className="cursor-pointer border-b border-line hover:bg-raised/50" onClick={toggle} aria-expanded={isOpen}>
        <td className="px-2.5 py-2">{isOpen ? <ChevronDown className="size-3.5 text-dim" /> : <ChevronRight className="size-3.5 text-dim" />}</td>
        <td className="whitespace-nowrap px-2.5 py-2 font-mono text-info">{e.id}</td><td className="px-2.5 py-2">{e.label}</td><td className="px-2.5 py-2"><Mono>{e.target}</Mono></td>
        <td className="px-2.5 py-2"><Mono className="text-dim">{e.started_at ? fmtTime(e.started_at, true) : "—"}</Mono></td>
        <td className="num px-2.5 py-2">{fmtDur(e.actual_duration_s)}<span className="text-dim"> / {fmtDur(e.planned_duration_s)}</span></td>
        <td className="px-2.5 py-2 text-muted">{e.triggered_by}</td>
        <td className="px-2.5 py-2"><Badge tone={STATUS_TONE[e.status]} dot>{e.status.replace("_", " ")}</Badge></td>
        <td className="px-2.5 py-2"><Badge tone={e.rollback_status === "done" ? "ok" : e.rollback_status === "failed" ? "crit" : "neutral"}>{e.rollback_status.replace("_", " ")}</Badge></td>
        <td className="px-2.5 py-2"><Badge tone={e.recovery_status === "verified" ? "ok" : e.recovery_status === "unverified" ? "crit" : "neutral"}>{e.recovery_status}</Badge></td>
        <td className="px-2.5 py-2"><Badge tone={detTone}>{detLabel}</Badge></td>
      </tr>
      {isOpen && (
        <tr className="border-b border-line bg-raised/20"><td colSpan={11} className="px-4 py-3">
          <p className="text-[12px] text-muted">{e.result ?? "In progress."}{e.error && <span className="text-crit"> {e.error}</span>}</p>
          <div className="mt-3 grid gap-4 lg:grid-cols-3">
            <div><div className="eyebrow mb-1">Applied</div><pre className="overflow-x-auto rounded bg-bg/60 p-2 font-mono text-[11px] text-fg">{JSON.stringify({ params: e.params, applied: e.applied }, null, 1)}</pre>
              <div className="eyebrow mb-1 mt-3">Timeline</div><ol className="space-y-0.5 text-[11.5px] text-muted">{e.steps.map((s, i) => <li key={i}><Mono className="text-dim">{fmtTime(s.t)}</Mono> {s.msg}</li>)}</ol></div>
            <div><div className="eyebrow mb-1">TRACE detection</div>
              {det.alerts.length ? <ul className="space-y-1 text-[11.5px]">{det.alerts.map((a, i) => (
                <li key={i}><Link href={`/incidents/${a.incident_id}`} className="font-mono text-info hover:underline">{a.incident_id}</Link> <Mono>{a.service}</Mono> {a.metric}{" "}
                  <Badge tone={a.kind === "new" ? "ok" : "info"}>{a.kind === "new" ? `new +${a.delay_s}s` : "re-observed"}</Badge> <span className="text-dim">{a.trigger}</span></li>))}</ul>
                : <p className="text-[11.5px] text-muted">{det.reason}</p>}
              {det.alerts.length > 0 && det.reason && <p className="mt-1.5 text-[11px] text-dim">{det.reason}</p>}
              {!!det.preexisting_open?.length && <p className="mt-1.5 text-[11px] text-dim">Already open at start: {det.preexisting_open.join(", ")}</p>}</div>
            <div><div className="eyebrow mb-1">Kubernetes events ({e.k8s_events.length})</div>
              {e.k8s_events.length ? <ul className="max-h-48 space-y-0.5 overflow-y-auto text-[11px]">{e.k8s_events.map((k, i) => (
                <li key={i}><Mono className="text-dim">{fmtTime(k.at)}</Mono> <span className={k.type === "Warning" ? "text-warn" : "text-muted"}>{k.reason}</span> <span className="text-dim">{k.object}</span>{k.message && <span className="text-dim"> — {k.message.slice(0, 80)}</span>}</li>))}</ul>
                : <p className="text-[11.5px] text-muted">No Kubernetes events recorded for the target in this window.</p>}</div>
          </div>
        </td></tr>
      )}
    </>
  );
}

/* ------------------------------------------------------------------ audit */
function Audit() {
  const [show, setShow] = useState(false);
  const a = useAdminAudit();
  const rows = useMemo(() => a.data?.items ?? [], [a.data]);
  return (
    <Panel className="mt-3" title="Audit log" bodyClassName="p-0" actions={<button onClick={() => setShow(!show)} className="text-[11.5px] text-info hover:underline">{show ? "Hide" : `Show (${rows.length})`}</button>}>
      {show ? (
        <table className="w-full text-[11.5px]"><tbody className="divide-y divide-line">{rows.map((r) => (
          <tr key={r.id}><td className="px-3.5 py-1.5"><Mono className="text-dim">{fmtTime(r.at, true)}</Mono></td><td className="px-2 py-1.5 font-mono text-info">{r.experiment_id ?? "—"}</td>
            <td className="px-2 py-1.5">{r.actor}</td><td className="px-2 py-1.5">{r.action}</td>
            <td className="px-2 py-1.5"><Badge tone={r.outcome === "accepted" ? "ok" : r.outcome === "rejected" ? "warn" : "crit"}>{r.outcome}</Badge></td>
            <td className="px-3.5 py-1.5 text-muted">{String((r.detail as Record<string, unknown>).reason ?? (r.detail as Record<string, unknown>).error ?? (r.detail as Record<string, unknown>).scenario ?? "")}</td></tr>))}</tbody></table>
      ) : <p className="px-3.5 py-3 text-[12px] text-muted">Every start, rejection, rollback and finalization is recorded, including requests that were refused.</p>}
    </Panel>
  );
}
