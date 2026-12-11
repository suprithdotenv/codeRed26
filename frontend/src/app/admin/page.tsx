"use client";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useState } from "react";
import { Cpu, FlaskConical, Loader2, MemoryStick, Power, Radar, ShieldAlert, ShieldCheck, Timer, Undo2, Wrench, type LucideIcon } from "lucide-react";
import { Modal } from "@/components/ui/overlay";
import { Card, DistributionBar, Empty, Notice, PageHead, Problem, Section, Sheet, Skeleton, StatTile, Status, Tabs, Tag, type Tone } from "@/components/ui/primitives";
import { C } from "@/lib/palette";
import { Rail, RailItem, StepTrack, type Step } from "@/components/ui/thread";
import { api, ApiError } from "@/lib/api";
import { InjectionProgressView, useInjection } from "@/components/domain/InjectionProgress";
import { useAdminAudit, useAdminCluster, useAdminExperiments, useAdminMutation, useAdminScenarios, useAdminStatus } from "@/lib/hooks";
import type { ClusterService, Experiment, ScenarioDef } from "@/lib/types";
import { cn, fmtDur, fmtTime } from "@/lib/utils";

type Tab = "run" | "history" | "cluster" | "audit";
const ACTIVE = new Set(["injecting", "running", "rolling_back", "rollback_failed"]);
const msg = (e: unknown) => (e instanceof ApiError ? e.message : e instanceof Error ? e.message : String(e));
/** Controller messages carry full ISO timestamps; show just the time. */
const tidy = (m: string) => m.replace(/\d{4}-\d{2}-\d{2}T(\d{2}:\d{2}:\d{2})[.\d]*\+00:00/g, "$1Z");
const SVC_TONE: Record<ClusterService["state"], Tone> = { healthy: "ok", degraded: "warn", failing: "crit" };

/** What TRACE actually did about an experiment, in one honest sentence. */
function detectionLine(e: Experiment) {
  const d = e.detection;
  if (!e.started_at) return "The fault was never applied.";
  if (d.detected_new) return `TRACE raised a new alert after ${d.first_alert_delay_s} s`;
  if (d.detected) return `TRACE re-fired an already-open alert after ${d.first_alert_delay_s} s`;
  return "TRACE raised no alert";
}
function outcome(e: Experiment): { tone: Tone; text: string } {
  if (e.status === "rollback_failed") return { tone: "crit", text: "Rollback failed" };
  if (e.status === "failed") return { tone: "crit", text: "Failed to start" };
  if (e.status === "injecting" || e.status === "running") return { tone: "warn", text: "Fault is active" };
  if (e.status === "rolling_back") return { tone: "accent", text: "Rolling back" };
  if (e.recovery_status === "verified") return { tone: "ok", text: "Rolled back, recovery verified" };
  if (e.recovery_status === "unverified") return { tone: "crit", text: "Rolled back, recovery not verified" };
  return { tone: "neutral", text: "Rolled back" };
}

export default function AdminPage() {
  const router = useRouter();
  const path = usePathname();
  const sp = useSearchParams();
  const tab = (["run", "history", "cluster", "audit"].includes(sp.get("tab") ?? "") ? sp.get("tab") : "run") as Tab;
  const setTab = (t: Tab) => router.replace(`${path}?tab=${t}`, { scroll: false });

  const status = useAdminStatus();
  const cluster = useAdminCluster();
  const scen = useAdminScenarios();
  const hist = useAdminExperiments();
  const active = hist.data?.items.find((e) => ACTIVE.has(e.status));
  const enabled = status.data?.chaos_enabled === true;
  const d = cluster.data;
  const healthy = d?.services.filter((s) => s.state === "healthy").length ?? 0;
  const items = hist.data?.items ?? [];
  const inj = useInjection();
  const ran = items.filter((e) => e.started_at);

  return (
    <>
      <PageHead title="Experiments"
        lede="Run a predefined, reversible fault against one healthy service, watch TRACE detect it, then restore the cluster. Nothing here accepts commands or YAML."
        meta={d ? <span className="inline-flex flex-wrap items-center gap-x-4 gap-y-1">
          <Status tone={d.nodes.every((n) => n.ready) ? "ok" : "crit"}>{d.nodes.filter((n) => n.ready).length} of {d.nodes.length} {d.nodes.length === 1 ? "node" : "nodes"} ready</Status>
          <Status tone={healthy === d.services.length ? "ok" : "warn"}>{healthy} of {d.services.length} services healthy</Status>
          <Status tone={enabled ? "warn" : "neutral"}>Fault injection {enabled ? "enabled" : "disabled"}</Status></span> : cluster.error ? undefined : "Reading the cluster"} />
      {cluster.error && <div className="mb-6"><Problem title="The cluster is unavailable" error={cluster.error}>
        <p className="mt-1 text-muted">Experiments cannot start until the Kubernetes API answers again. Check that <span className="id">infra/run-proxy.sh</span> is running.</p></Problem></div>}
      {status.data && !enabled && <div className="mb-6"><Notice icon={ShieldAlert}>{status.data.note} The cluster and history stay visible. Turn injection on in the backend with <span className="id">TRACE_CHAOS_ENABLED=true</span>.</Notice></div>}
      {active && tab !== "run" && <div className="mb-6"><Notice tone="warn"><b className="font-medium text-fg">{active.id} is {active.status.replace("_", " ")}.</b>{" "}<button className="text-accent hover:underline" onClick={() => setTab("run")}>Go to the live run</button></Notice></div>}

      <section aria-label="Experiment figures" className="mb-6 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatTile dark icon={FlaskConical} label="Experiments run" value={hist.data ? ran.length : "—"} sub={hist.data ? `${items.length} recorded, ${items.length - ran.length} never started` : " "} loading={hist.isLoading} />
        <StatTile icon={Radar} tone="accent" label="Detected by TRACE" value={hist.data ? ran.filter((e) => e.detection.detected).length : "—"} sub={hist.data ? `${ran.filter((e) => e.detection.detected_new).length} with a new alert` : " "} loading={hist.isLoading} />
        <StatTile icon={Undo2} tone="ok" label="Rolled back" value={hist.data ? items.filter((e) => e.rollback_status === "done").length : "—"} sub={hist.data ? `${items.filter((e) => e.status === "rollback_failed").length} rollback failures` : " "} loading={hist.isLoading} />
        <StatTile icon={ShieldCheck} tone="ok" label="Recovery verified" value={hist.data ? items.filter((e) => e.recovery_status === "verified").length : "—"} sub={hist.data ? `${items.filter((e) => e.recovery_status === "unverified").length} not verified` : " "} loading={hist.isLoading} />
      </section>

      <Tabs label="Control center sections" value={tab} onChange={setTab} tabs={[
        { id: "run", label: active ? "Live run" : "Run an experiment" }, { id: "history", label: "History", count: hist.data?.items.length },
        { id: "cluster", label: "Cluster" }, { id: "audit", label: "Audit log" }]} />
      {inj && <div className="pt-6" data-testid="inject-panel"><InjectionProgressView p={inj} /></div>}
      <div className="pt-6">
        {tab === "run" && (active ? <LiveRun exp={active} /> : (
          <>
            <Configure scenarios={scen.data?.scenarios} loading={scen.isLoading} error={scen.error} enabled={enabled} services={d?.services} />
            <LastResult last={hist.data?.items[0]} onHistory={() => setTab("history")} />
          </>
        ))}
        {tab === "history" && <History items={hist.data?.items} loading={hist.isLoading} error={hist.error} />}
        {tab === "cluster" && <Cluster cluster={cluster} />}
        {tab === "audit" && <Audit />}
      </div>
    </>
  );
}

/* ------------------------------------------------------------------ live run */
function phases(e: Experiment): Step[] {
  const rb = e.rollback_status;
  const finished = e.status === "completed" || e.status === "stopped";
  const injected = e.status !== "injecting" && e.status !== "failed";
  return [
    { id: "inject", label: "Inject the fault", state: e.status === "injecting" ? "current" : e.status === "failed" ? "fail" : "done", note: e.started_at ? fmtTime(e.started_at) : undefined },
    { id: "observe", label: "Watch TRACE", state: e.status === "running" ? "current" : injected ? "done" : "todo", note: e.status === "running" && e.remaining_s != null ? `${fmtDur(e.remaining_s)} left` : undefined },
    { id: "rollback", label: "Roll back", state: e.status === "rollback_failed" ? "fail" : rb === "done" ? "done" : e.status === "rolling_back" ? "current" : "todo", note: e.status === "rollback_failed" ? `${e.rollback_attempts} attempts failed` : undefined },
    { id: "verify", label: "Verify recovery", state: e.recovery_status === "verified" ? "done" : e.recovery_status === "unverified" ? "fail" : rb === "done" && !finished ? "current" : finished ? "done" : "todo" },
  ];
}

function LiveRun({ exp }: { exp: Experiment }) {
  const stop = useAdminMutation(() => api.adminStop(exp.id));
  const rb = useAdminMutation(() => api.adminRollback(exp.id));
  const total = exp.planned_duration_s;
  const elapsed = exp.remaining_s != null ? total - exp.remaining_s : exp.status === "running" ? 0 : total;
  const pct = Math.max(2, Math.min(100, (elapsed / total) * 100));
  const stuck = exp.status === "rollback_failed";
  const o = outcome(exp);
  const seen = exp.detection.alerts.filter((a) => !a.side_effect);
  return (
    <div className="space-y-4">
      <Sheet className={cn("p-6 sm:p-8", stuck && "border-crit/40")}>
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <div className="t-meta"><span className="id">{exp.id}</span>, started by {exp.triggered_by}</div>
            <h2 className="font-display mt-1 text-[24px] font-semibold leading-tight tracking-tight">{exp.label} on {exp.target}</h2>
            <div className="mt-2 text-[14px]"><Status tone={o.tone} pulse={exp.status === "running"}>{o.text}</Status></div>
          </div>
          <div className="flex flex-wrap gap-2">
            {exp.status === "running" && <button onClick={() => stop.mutate(undefined)} disabled={stop.isPending} className="btn btn-danger">Stop and roll back now</button>}
            {stuck && <button onClick={() => rb.mutate(undefined)} disabled={rb.isPending} className="btn btn-danger">{rb.isPending && <Loader2 className="size-4 animate-spin" />}Retry rollback</button>}
          </div>
        </div>
        <div className="mt-8"><StepTrack label="Experiment phases" steps={phases(exp)} /></div>
        {exp.status === "running" && (
          <div className="mt-7">
            <div className="h-1.5 overflow-hidden rounded-full bg-tint" role="progressbar" aria-valuenow={Math.round(pct)} aria-valuemin={0} aria-valuemax={100} aria-label="Time until automatic rollback">
              <div className="h-full rounded-full bg-warn transition-[width] duration-700" style={{ width: `${pct}%` }} /></div>
            <p className="t-meta mt-1.5">It rolls back by itself in <span className="num font-medium text-fg">{fmtDur(exp.remaining_s)}</span>. You can stop it at any time.</p>
          </div>
        )}
        {exp.status === "rolling_back" && <p className="mt-6 flex items-center gap-2 text-[14px] text-muted"><Loader2 className="size-4 animate-spin text-accent" />Restoring the original configuration and checking that the service is fully back.</p>}
        {stuck && <div className="mt-6"><Problem title="Rollback did not complete"><p className="mt-0.5 text-muted">The fault may still be in the cluster, so new experiments are blocked until it is rolled back. {exp.error}</p></Problem></div>}
        {(stop.error || rb.error) && <p role="alert" className="mt-4 text-[13.5px] text-crit">{msg(stop.error ?? rb.error)}</p>}
      </Sheet>

      <div className="grid items-start gap-4 lg:grid-cols-2">
        <Section plain={false} title="What TRACE has noticed" hint="Read live from stored alerts. Nothing is simulated.">
          {seen.length ? <ul className="divide-y divide-line border-y border-line">{seen.map((a, i) => (
            <li key={i} className="flex items-baseline justify-between gap-4 py-3 text-[14px]">
              <span><Link href={`/incidents/${a.incident_id}`} className="id text-accent hover:underline">{a.incident_id}</Link> <span className="font-medium">{a.service}</span> <span className="text-muted">{a.metric}</span></span>
              <span className="num shrink-0 text-muted">{a.kind === "new" ? "new" : "re-fired"} after {a.delay_s} s</span></li>))}</ul>
            : <p className="text-[14px] text-muted">TRACE has not raised an alert yet. Detection normally takes one to two minutes, because it needs three unusual checks in a row.</p>}
        </Section>
        <Section plain={false} title="What has happened" hint="Each step the controller took."><Rail>{exp.steps.slice(-6).map((s, i, arr) => <RailItem key={i} state={i === arr.length - 1 && exp.status !== "completed" ? "current" : "done"}><div className="text-[14px]">{tidy(s.msg)}</div><div className="t-meta num">{fmtTime(s.t)}</div></RailItem>)}</Rail></Section>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ configure */
const SCEN_ICON: Record<string, LucideIcon> = { cpu_stress: Cpu, memory_stress: MemoryStick, network_latency: Timer, pod_failure: Power, config_failure: Wrench };
const FALLBACK_ICON = FlaskConical;
const DURATIONS = [60, 120, 180, 300, 600];

function Configure({ scenarios, loading, error, enabled, services }: { scenarios?: ScenarioDef[]; loading: boolean; error: unknown; enabled: boolean; services?: ClusterService[] }) {
  const [sid, setSid] = useState("cpu_stress");
  const sc = scenarios?.find((s) => s.id === sid);
  if (error) return <Problem error={error} />;
  if (loading || !scenarios) return <Skeleton className="h-80" />;
  return (
    <div className="space-y-6">
      <div>
        <h2 className="t-h2 mb-3">1. Choose a fault</h2>
        <div role="radiogroup" aria-label="Fault scenario" className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3" data-testid="scenario-cards">
          {scenarios.map((s) => { const Icon = SCEN_ICON[s.id] ?? FALLBACK_ICON; const on = s.id === sid; return (
            <button key={s.id} role="radio" aria-checked={on} onClick={() => setSid(s.id)} data-testid="scenario-card" data-scenario={s.id}
              className={cn("card flex flex-col gap-2 p-4 text-left transition-shadow hover:shadow-lift", on && "border-aqua ring-2 ring-aqua/30")}>
              <span className="flex items-center gap-3"><span className={cn("grid size-10 place-items-center rounded-xl", on ? "bg-accent text-white" : "bg-accent-soft text-accent")}><Icon className="size-5" /></span>
                <span className="text-[15px] font-semibold">{s.label}</span>
                <span className="ml-auto text-[12px] font-medium text-ok">{enabled ? "Ready" : "Disabled"}</span></span>
              <span className="text-[13px] text-muted">{s.summary}</span>
              <span className="text-[12.5px]"><b className="font-semibold text-warn">Expected effect:</b> <span className="text-muted">{s.risk}</span></span>
              <span className="text-[12.5px]"><b className="font-semibold text-ok">Safety:</b> <span className="text-muted">{s.rollback}</span></span>
            </button>); })}
        </div>
      </div>
      {sc && <ScenarioForm key={sc.id} sc={sc} enabled={enabled} services={services} />}
    </div>
  );
}

/** Remounted per scenario, so its fields start from that scenario's defaults without any effect. */
function ScenarioForm({ sc, enabled, services }: { sc: ScenarioDef; enabled: boolean; services?: ClusterService[] }) {
  const [target, setTarget] = useState(sc.targets.includes("frontend") ? "frontend" : sc.targets[0]);
  const [dur, setDur] = useState(sc.default_duration_s);
  const [ints, setInts] = useState<Record<string, number>>(Object.fromEntries(sc.params.filter((p) => p.type === "int").map((p) => [p.name, p.default as number])));
  const [down, setDown] = useState("");
  const [confirming, setConfirming] = useState(false);

  const downs = sc.downstream_options?.[target] ?? [];
  const downstream = downs.includes(down) ? down : downs[0];
  const vals: Record<string, number | string> = { ...ints, ...(sc.params.some((p) => p.type === "downstream") && downstream ? { downstream } : {}) };
  const svcState = services?.find((s) => s.service === target)?.state;
  const invalid = dur < sc.min_duration_s || dur > sc.max_duration_s
    || sc.params.some((p) => p.type === "int" && (typeof ints[p.name] !== "number" || ints[p.name] < (p.min ?? 0) || ints[p.name] > (p.max ?? 0)));
  const blocked = !enabled || svcState !== "healthy";
  const why = !enabled ? "Fault injection is turned off on the backend." : svcState !== "healthy" ? `${target} is ${svcState ?? "not reporting"}. Faults are only injected into healthy services.` : invalid ? "One of the values is outside its allowed range." : null;
  const presets = DURATIONS.filter((d) => d >= sc.min_duration_s && d <= sc.max_duration_s);
  const chip = (on: boolean) => cn("rounded-xl border px-3 py-2 text-left text-[13.5px] transition-colors hover:bg-tint", on ? "border-accent bg-accent-soft font-semibold text-accent" : "border-line");

  return (
    <div data-testid="scenario-config">
      <h2 className="t-h2 mb-3">2. Set it up</h2>
      <Sheet className="p-5 sm:p-6">
        <div className="space-y-6">
          <div>
            <span className="field-label">Target service</span>
            <div role="radiogroup" aria-label="Target service" className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4" data-testid="target-cards">
              {sc.targets.map((t) => { const st = services?.find((x) => x.service === t)?.state; return (
                <button key={t} type="button" role="radio" aria-checked={t === target} onClick={() => setTarget(t)} data-testid="target-card" data-target={t} className={chip(t === target)}>
                  <span className="block truncate">{t}</span>
                  <span className={cn("mt-0.5 flex items-center gap-1.5 text-[11.5px] font-medium", st === "healthy" ? "text-ok" : st ? "text-warn" : "text-dim")}><span className={cn("size-2 rounded-full", st === "healthy" ? "bg-[#22b573]" : st ? "bg-[#f59e0b]" : "bg-line-strong")} />{st ?? "unknown"}</span>
                </button>); })}
            </div>
            {sc.id === "config_failure" && sc.config_faults?.[target] && <span className="t-meta mt-2 block">Breaks <span className="id">{sc.config_faults[target]}</span>, restored afterwards</span>}
          </div>

          <div>
            <label className="field-label" htmlFor="dur">How long: <b className="num font-semibold text-fg">{fmtDur(dur)}</b> <span className="font-normal text-dim">({sc.min_duration_s} to {sc.max_duration_s} s)</span></label>
            <div className="mt-2 flex flex-wrap items-center gap-2" role="group" aria-label="Duration presets">
              {presets.map((d) => <button key={d} type="button" aria-pressed={dur === d} onClick={() => setDur(d)} className={chip(dur === d)} data-testid="duration-preset">{fmtDur(d)}</button>)}
            </div>
            <input id="dur" aria-label="Duration in seconds" type="range" className="mt-3 w-full accent-[var(--color-accent)]" value={dur} min={sc.min_duration_s} max={sc.max_duration_s} step={5} onChange={(e) => setDur(Number(e.target.value))} />
          </div>

          {sc.params.map((p) => p.type === "int" ? (
            <div key={p.name}>
              <label className="field-label" htmlFor={`p-${p.name}`}>{p.label}: <b className="num font-semibold text-fg">{ints[p.name]}</b> <span className="font-normal text-dim">({p.min} to {p.max})</span></label>
              <input id={`p-${p.name}`} aria-label={p.label} type="range" className="mt-2 w-full accent-[var(--color-accent)]" value={ints[p.name] ?? p.default} min={p.min} max={p.max} step={1} onChange={(e) => setInts({ ...ints, [p.name]: Number(e.target.value) })} />
            </div>
          ) : (
            <div key={p.name}>
              <span className="field-label">{p.label}</span>
              <div role="radiogroup" aria-label={p.label} className="mt-2 flex flex-wrap gap-2">
                {downs.map((t) => <button key={t} type="button" role="radio" aria-checked={t === downstream} onClick={() => setDown(t)} className={chip(t === downstream)}>{t}</button>)}
              </div>
            </div>))}
        </div>

        <div className="mt-6 rounded-xl bg-tint px-4 py-3 text-[13.5px]" data-testid="config-summary" aria-live="polite">
          <b className="font-semibold">{sc.label}</b> on <span className="id">{target}</span> for <b className="num font-semibold">{fmtDur(dur)}</b>
          {Object.entries(vals).map(([k, v]) => <span key={k}>, {k.replace(/_/g, " ")} <span className="id">{String(v)}</span></span>)}. It rolls back automatically afterwards, and recovery is then verified from live telemetry.
        </div>
        <dl className="mt-5 grid gap-5 border-t border-line pt-5 sm:grid-cols-2">
          <div><dt className="text-[13px] font-medium text-warn">What it will do</dt><dd className="mt-1 text-[14px] text-muted">{sc.risk}</dd></div>
          <div><dt className="text-[13px] font-medium text-ok">How it is undone</dt><dd className="mt-1 text-[14px] text-muted">{sc.rollback}</dd></div>
        </dl>
        <div className="mt-6 flex flex-wrap items-center gap-4">
          <button onClick={() => setConfirming(true)} disabled={blocked || invalid} className="btn btn-danger-quiet">Review and inject</button>
          <span className="text-[13.5px] text-muted">{why ?? `Nothing is changed until you confirm. Stop and roll back are available while it runs.`}</span>
        </div>
      </Sheet>
      {confirming && <ConfirmDialog sc={sc} target={target} dur={dur} vals={vals} onClose={() => setConfirming(false)} />}
    </div>
  );
}

function ConfirmDialog({ sc, target, dur, vals, onClose }: { sc: ScenarioDef; target: string; dur: number; vals: Record<string, number | string>; onClose: () => void }) {
  const [typed, setTyped] = useState("");
  const [ack, setAck] = useState(false);
  const start = useAdminMutation(() => api.adminStart({ scenario: sc.id, target, duration_s: dur, params: vals, confirm: true, confirm_target: typed }));
  const ok = typed === target && ack;
  const inj = useInjection();
  const mine = start.data as Experiment | undefined;
  const p = start.isSuccess && inj && (!mine || inj.experiment_id === mine.id) ? inj : null;
  const submitted = start.isPending || start.isSuccess;
  // The click closes the confirmation and turns this dialog into the progress view immediately; the button cannot be pressed twice.
  return (
    <Modal title={submitted ? "Fault injection" : "Inject a real fault?"} tone="danger" onClose={onClose}
      footer={submitted ? <><button className="btn btn-quiet" onClick={onClose} data-testid="inject-close">{p?.outcome === "running" || start.isPending ? "Continue in background" : "Close"}</button></>
        : <><button className="btn btn-quiet" onClick={onClose}>Cancel</button>
        <button disabled={!ok} onClick={() => start.mutate(undefined)} className="btn btn-danger" data-testid="inject-submit">Inject fault</button></>}>
      {submitted && <div className="-mx-1 mb-4"><InjectionProgressView p={p} pending={start.isPending || !p} compact /></div>}
      {start.error && <p role="alert" className="mb-3 rounded-lg bg-crit-soft px-3 py-2 text-[13.5px] text-crit">{msg(start.error)}</p>}
      {!submitted && <>
      <dl className="space-y-1.5 rounded-lg bg-tint px-4 py-3 text-[14px]">
        <div className="flex justify-between gap-4"><dt className="text-muted">Fault</dt><dd>{sc.label}</dd></div>
        <div className="flex justify-between gap-4"><dt className="text-muted">Target</dt><dd className="id">{target}</dd></div>
        <div className="flex justify-between gap-4"><dt className="text-muted">Duration</dt><dd>{fmtDur(dur)}, then automatic rollback</dd></div>
        {Object.entries(vals).map(([k, v]) => <div key={k} className="flex justify-between gap-4"><dt className="text-muted">{k.replace(/_/g, " ")}</dt><dd className="id">{String(v)}</dd></div>)}
      </dl>
      <p className="mt-4 text-[14px] text-muted">This changes the live cluster: {sc.risk} You can stop and roll back at any time.</p>
      <label className="mt-4 block"><span className="field-label">Type <span className="id text-fg">{target}</span> to confirm</span>
        <input aria-label="Type the service name to confirm" autoFocus className="input id" value={typed} onChange={(e) => setTyped(e.target.value)} /></label>
      <label className="mt-3 flex items-start gap-2.5 text-[13.5px] text-muted"><input type="checkbox" className="mt-1" checked={ack} onChange={(e) => setAck(e.target.checked)} /><span>I understand this will degrade <span className="id">{target}</span> on the running cluster.</span></label>
      </>}
    </Modal>
  );
}

function LastResult({ last, onHistory }: { last?: Experiment; onHistory: () => void }) {
  if (!last) return null;
  const o = outcome(last);
  return (
    <Section plain={false} title="Last experiment" className="mt-4" action={<button onClick={onHistory} className="text-[13.5px] font-semibold text-accent hover:underline">All history</button>}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-8 gap-y-2">
        <div><div className="text-[15px] font-medium">{last.label} on {last.target}</div><div className="t-meta"><span className="id">{last.id}</span>, {last.started_at ? fmtTime(last.started_at, true) : "not started"}, ran {fmtDur(last.actual_duration_s)}</div></div>
        <div className="text-[14px]"><div><Status tone={o.tone}>{o.text}</Status></div><div className="mt-0.5 text-muted">{detectionLine(last)}</div></div>
      </div>
    </Section>
  );
}

/* ------------------------------------------------------------------ history */
function History({ items, loading, error }: { items?: Experiment[]; loading: boolean; error: unknown }) {
  const [open, setOpen] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  if (error) return <Problem error={error} />;
  if (loading) return <Skeleton className="h-48" />;
  if (!items?.length) return <Empty title="No experiments yet">Experiments you run appear here with how they were rolled back, whether recovery was verified, and what TRACE detected.</Empty>;
  const outs = items.map(outcome);
  const bucket = (t: Tone) => outs.filter((o) => o.tone === t).length;
  return (
    <div className="space-y-4">
    <Card title="Outcomes" hint="Every recorded experiment, by how it ended.">
      <DistributionBar label="Experiment outcomes" parts={[
        { key: "ok", label: "Recovery verified", n: bucket("ok"), color: C.ok }, { key: "neutral", label: "Rolled back", n: bucket("neutral"), color: C.unknown },
        { key: "live", label: "Active", n: bucket("warn") + bucket("accent"), color: C.warn }, { key: "crit", label: "Failed or unverified", n: bucket("crit"), color: C.crit }]} />
    </Card>
    <Card flush label="Experiment history">
    <ul className="divide-y divide-line">
      {(all ? items : items.slice(0, 8)).map((e) => {
        const o = outcome(e);
        const isOpen = open === e.id;
        return (
          <li key={e.id}>
            <button onClick={() => setOpen(isOpen ? null : e.id)} aria-expanded={isOpen} className="grid w-full grid-cols-1 gap-x-6 gap-y-1 px-4 py-4 text-left sm:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)] hover:bg-tint/60">
              <span><span className="block text-[14.5px] font-medium">{e.label} on {e.target}</span>
                <span className="t-meta block"><span className="id whitespace-nowrap">{e.id}</span>, {e.started_at ? fmtTime(e.started_at, true) : "never started"}, ran {fmtDur(e.actual_duration_s)} of {fmtDur(e.planned_duration_s)}, by {e.triggered_by}</span></span>
              <span className="text-[14px]"><Status tone={o.tone}>{o.text}</Status><span className="mt-0.5 block text-muted">{detectionLine(e)}</span></span>
            </button>
            {isOpen && <HistoryDetail e={e} />}
          </li>);
      })}
    </ul>
    {items.length > 8 && <div className="border-t border-line px-4 py-3"><button onClick={() => setAll(!all)} className="text-[13.5px] font-semibold text-accent hover:underline">{all ? "Show only the latest 8" : `Show all ${items.length} experiments`}</button></div>}
    </Card>
    </div>
  );
}

function HistoryDetail({ e }: { e: Experiment }) {
  const det = e.detection;
  const kv = { ...Object.fromEntries(Object.entries(e.params)), ...Object.fromEntries(Object.entries(e.applied)) };
  return (
    <div className="mx-4 mb-4 grid gap-8 rounded-xl bg-tint/70 p-5 lg:grid-cols-3">
      <div className="lg:col-span-3 text-[14px] text-muted">{e.result ?? "Still in progress."}{e.error && <span className="text-crit"> {e.error}</span>}</div>
      <div>
        <h3 className="t-h2 mb-2">What was changed</h3>
        {Object.keys(kv).length ? <dl className="space-y-1 text-[13.5px]">{Object.entries(kv).map(([k, v]) => <div key={k} className="flex justify-between gap-3"><dt className="text-muted">{k.replace(/_/g, " ")}</dt><dd className="id break-all text-right">{String(v)}</dd></div>)}</dl> : <p className="text-[13.5px] text-dim">Nothing was applied.</p>}
        <h3 className="t-h2 mb-2 mt-6">Timeline</h3>
        <Rail className="space-y-3">{e.steps.map((s, i) => <RailItem key={i} state="done"><div className="text-[13.5px]">{tidy(s.msg)}</div><div className="t-meta num">{fmtTime(s.t)}</div></RailItem>)}</Rail>
      </div>
      <div>
        <h3 className="t-h2 mb-2">What TRACE detected</h3>
        {det.alerts.length ? <ul className="space-y-2 text-[13.5px]">{det.alerts.map((a, i) => (
          <li key={i} className={cn(a.side_effect && "text-dim")}><Link href={`/incidents/${a.incident_id}`} className="id text-accent hover:underline">{a.incident_id}</Link> <span className="font-medium">{a.service}</span> {a.metric}
            <div className="t-meta">{a.side_effect ? "Accompanies any pod replacement, so it is not counted as detection" : a.kind === "new" ? `A new alert, ${a.delay_s} s after injection` : `An already-open alert re-fired after ${a.delay_s} s`}</div></li>))}</ul>
          : <p className="text-[13.5px] text-muted">{det.reason}</p>}
        {det.alerts.length > 0 && det.reason && <p className="t-meta mt-2">{det.reason}</p>}
        {!!det.preexisting_open?.length && <p className="t-meta mt-2">Already open when it started: {det.preexisting_open.join(", ")}</p>}
      </div>
      <div>
        <h3 className="t-h2 mb-2">Kubernetes events <span className="num font-normal text-dim">{e.k8s_events.length}</span></h3>
        {e.k8s_events.length ? <ul className="max-h-64 space-y-2 overflow-y-auto text-[13px]">{e.k8s_events.map((k, i) => (
          <li key={i}><span className="num text-dim">{fmtTime(k.at)}</span> <span className={k.type === "Warning" ? "font-medium text-warn" : "font-medium text-muted"}>{k.reason}</span> <span className="text-dim">{k.object}</span>{k.message && <div className="text-dim">{k.message.slice(0, 110)}</div>}</li>))}</ul>
          : <p className="text-[13.5px] text-muted">No events were recorded for the target in this window.</p>}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ cluster & audit */
function Cluster({ cluster }: { cluster: ReturnType<typeof useAdminCluster> }) {
  const d = cluster.data;
  if (cluster.error) return <Problem title="The cluster is unavailable" error={cluster.error} />;
  if (!d) return <Skeleton className="h-72" />;
  return (
    <>
      <p className="mb-5 max-w-2xl text-[14.5px] text-muted">{d.pods.running} of {d.pods.total} pods are running and {d.pods.ready} are ready. {d.pods.restarts} container {d.pods.restarts === 1 ? "restart" : "restarts"} since the pods started.{d.pods.failed.length > 0 && <span className="text-crit"> {d.pods.failed.length} {d.pods.failed.length === 1 ? "pod is" : "pods are"} not ready.</span>}</p>
      <div className="card overflow-x-auto p-3">
        <table className="tbl min-w-[520px]">
          <thead><tr><th>Service</th><th>State</th><th className="text-right">Ready</th><th className="text-right">Restarts</th></tr></thead>
          <tbody>{d.services.map((s) => (
            <tr key={s.service}>
              <td><span className="id text-[13px]">{s.service}</span>{!s.faultable && <span className="t-meta ml-2" title="Never offered as a fault target">protected</span>}
                {s.pods.some((p) => p.reason) && <div className="text-[12.5px] text-warn">{s.pods.filter((p) => p.reason).map((p) => p.reason).join(", ")}</div>}</td>
              <td><Status tone={SVC_TONE[s.state]} className="capitalize">{s.state}</Status></td>
              <td className="num text-right">{s.available}/{s.desired}</td><td className="num text-right text-muted">{s.restarts}</td></tr>))}</tbody>
        </table>
      </div>
    </>
  );
}

function Audit() {
  const a = useAdminAudit();
  if (a.error) return <Problem error={a.error} />;
  if (!a.data) return <Skeleton className="h-48" />;
  const detail = (r: (typeof a.data.items)[number]) => { const x = r.detail as Record<string, unknown>; return String(x.reason ?? x.error ?? x.scenario ?? ""); };
  return (
    <>
      <p className="mb-5 max-w-2xl text-[14.5px] text-muted">Every start, refusal, rollback and result is recorded, including requests that were turned down.</p>
      <div className="card overflow-x-auto p-3">
        <table className="tbl min-w-[680px]">
          <thead><tr><th>Time (UTC)</th><th>Experiment</th><th>Who</th><th>Action</th><th>Outcome</th><th>Detail</th></tr></thead>
          <tbody>{a.data.items.map((r) => (
            <tr key={r.id}><td className="num whitespace-nowrap text-muted">{fmtTime(r.at, true)}</td><td className="id">{r.experiment_id ?? "none"}</td><td>{r.actor}</td><td>{r.action}</td>
              <td>{r.outcome === "accepted" ? <Tag tone="ok">Accepted</Tag> : r.outcome === "rejected" ? <Tag tone="warn">Refused</Tag> : <Tag tone="crit">{r.outcome}</Tag>}</td><td className="text-muted">{detail(r)}</td></tr>))}</tbody>
        </table>
      </div>
    </>
  );
}
