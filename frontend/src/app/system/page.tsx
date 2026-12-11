"use client";
import { SourcesCard } from "@/components/command/feeds";
import { useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useState } from "react";
import { Activity, Boxes, Cpu, RefreshCw, Server, ShieldCheck } from "lucide-react";
import { Card, DistributionBar, Notice, PageHead, Problem, Skeleton, StatTile, type Tone } from "@/components/ui/primitives";
import { CheckList, ComponentCard, CoverageCell, StateChip, fromSource, stateWord, type CompState } from "@/components/system/health";
import { api } from "@/lib/api";
import { useApiHealth, useOverview, useTelemetryHealth, useWorkloads } from "@/lib/hooks";
import { C } from "@/lib/palette";
import type { TelemetrySource, TelemetrySourceHealth } from "@/lib/types";
import { ago, cn, fmtTime } from "@/lib/utils";

const TONE_OF: Record<CompState, Tone> = { ok: "ok", partial: "warn", nodata: "neutral", error: "crit", unknown: "neutral" };

export default function SystemPage() {
  const qc = useQueryClient();
  const th = useTelemetryHealth(); const wl = useWorkloads(); const ov = useOverview(); const apiH = useApiHealth();
  const [refreshing, setRefreshing] = useState(false);
  const [refreshError, setRefreshError] = useState<unknown>(null);

  const refresh = async () => {
    setRefreshing(true); setRefreshError(null);
    try {
      qc.setQueryData(["telemetry-health"], await api.telemetryHealth(true));
      await Promise.all([qc.invalidateQueries({ queryKey: ["workloads"] }), qc.invalidateQueries({ queryKey: ["overview"] }), qc.invalidateQueries({ queryKey: ["api-health"] })]);
    } catch (e) { setRefreshError(e); } finally { setRefreshing(false); }
  };

  const src = (s: TelemetrySource): TelemetrySourceHealth | undefined => th.data?.sources.find((x) => x.source === s);
  const summary = (s?: TelemetrySourceHealth) => !s ? (th.isError ? "The telemetry health report could not be read." : "Checking…") : s.checks.filter((c) => !c.informational).map((c) => c.detail)[0] ?? s.checks[0]?.detail ?? "No checks reported.";

  // kube-state-metrics has no source of its own: it is one of the observability pods the pipeline check reads.
  const pipe = src("pipeline");
  const ksmCheck = pipe?.checks.find((c) => c.name.includes("kube-state-metrics"));
  const ksmReady = pipe?.checks.find((c) => c.name === "ready" && c.detail.includes("kube-state-metrics"));
  const ksm: { state: CompState; text: string } = ksmCheck ? { state: fromSource(ksmCheck.state), text: ksmCheck.detail }
    : ksmReady ? { state: "ok", text: "Pod is ready with no recent restart." }
      : pipe?.state === "ERROR" ? { state: "error", text: `Its pod could not be checked: ${pipe.checks[0]?.detail ?? "pipeline check failed"}.` }
        : { state: "unknown", text: pipe ? "Not listed among the observability pods." : "Checking…" };

  const w = wl.data; const deps = w?.deployments ?? [];
  const depReady = deps.filter((d) => d.healthy).length;
  const k8sState: CompState = !w ? (wl.isError ? "error" : "unknown") : w.state !== "OK" ? fromSource(w.state) : w.nodes.every((n) => n.ready) ? "ok" : "partial";
  const appState: CompState = !w ? (wl.isError ? "error" : "unknown") : w.state !== "OK" ? fromSource(w.state) : !deps.length ? "nodata" : depReady === deps.length ? "ok" : depReady === 0 ? "error" : "partial";
  const worker = ov.data?.worker;
  const workerState: CompState = !worker ? (ov.isError ? "error" : "unknown") : worker.state === "running" ? "ok" : worker.state === "stale" ? "error" : "nodata";
  const apiState: CompState = apiH.data?.status === "ok" ? "ok" : apiH.isError ? "error" : "unknown";

  const comps: { name: string; role: string; state: CompState; summary: string; endpoint?: string | null; source?: TelemetrySourceHealth }[] = [
    { name: "Kubernetes cluster", role: "kind cluster · read-only API", state: k8sState, summary: w ? (w.state === "OK" ? `${w.nodes.filter((n) => n.ready).length} of ${w.nodes.length} nodes ready in namespace ${w.namespace}.` : w.detail) : wl.isError ? "The workloads report could not be read." : "Checking…", source: src("kubernetes") },
    { name: "Online Boutique", role: "the monitored application", state: appState, summary: w?.state === "OK" ? `${depReady} of ${deps.length} deployments fully available.` : w ? "Deployments could not be read, so their state is unknown." : "Checking…" },
    { name: "Prometheus", role: "metrics store", state: fromSource(src("prometheus")?.state), summary: summary(src("prometheus")), endpoint: src("prometheus")?.endpoint, source: src("prometheus") },
    { name: "Loki", role: "log store", state: fromSource(src("loki")?.state), summary: summary(src("loki")), endpoint: src("loki")?.endpoint, source: src("loki") },
    { name: "Jaeger", role: "trace store", state: fromSource(src("jaeger")?.state), summary: summary(src("jaeger")), endpoint: src("jaeger")?.endpoint, source: src("jaeger") },
    { name: "OpenTelemetry Collector", role: "receives and routes telemetry", state: fromSource(src("otel-collector")?.state), summary: summary(src("otel-collector")), endpoint: src("otel-collector")?.endpoint, source: src("otel-collector") },
    { name: "kube-state-metrics", role: "pod and deployment state", state: ksm.state, summary: ksm.text },
    { name: "Kubernetes events collector", role: "cluster events into Loki", state: fromSource(src("k8s-events")?.state), summary: summary(src("k8s-events")), endpoint: src("k8s-events")?.endpoint, source: src("k8s-events") },
    { name: "TRACE backend API", role: "FastAPI · /api/v1", state: apiState, summary: apiH.data ? `Answering. Last reply ${fmtTime(apiH.data.time)} UTC.` : apiH.isError ? "Not answering. Every page depends on it." : "Checking…" },
    { name: "Monitoring worker", role: `detection every ${worker?.interval_seconds ?? 30} s`, state: workerState, summary: !worker ? "Checking…" : worker.state === "running" ? `Last successful check ${ago(worker.last_success_at)}.` : worker.state === "stale" ? `Stopped reporting. Last success ${ago(worker.last_success_at)}${worker.last_error ? `: ${worker.last_error}` : ""}.` : "Has never reported. Start it with python -m app.worker; until then nothing new is detected." },
  ];
  const counts = (["ok", "partial", "nodata", "error", "unknown"] as CompState[]).map((s) => ({ s, n: comps.filter((c) => c.state === s).length }));
  const healthyN = counts[0].n;
  const allChecks = th.data?.sources.flatMap((s) => s.checks.filter((c) => !c.informational)) ?? [];

  return (
    <>
      <PageHead title="System health" lede="Every part TRACE depends on, checked live. A component that cannot be reached is shown as unavailable, never as healthy."
        meta={th.data ? `Telemetry report generated ${fmtTime(th.data.generated_at, true)}` : undefined}
        actions={<button onClick={refresh} disabled={refreshing} className="btn btn-secondary"><RefreshCw className={cn("size-4", refreshing && "animate-spin")} />{refreshing ? "Re-checking…" : "Re-check now"}</button>} />
      {refreshError != null && <div className="mb-4"><Problem title="The re-check failed" error={refreshError} /></div>}

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatTile dark icon={ShieldCheck} label="Components healthy" value={`${healthyN}/${comps.length}`} sub={healthyN === comps.length ? "Everything answers" : `${comps.length - healthyN} need attention or cannot be checked`} />
        <StatTile icon={Activity} tone={TONE_OF[fromSource(th.data?.overall)]} label="Telemetry pipeline" value={th.data ? stateWord(fromSource(th.data.overall)) : "—"} sub={th.data ? `${th.data.problems.length} problem${th.data.problems.length === 1 ? "" : "s"} reported` : th.isError ? "Report unavailable" : "Checking…"} loading={th.isLoading} />
        <StatTile icon={Boxes} tone={TONE_OF[appState]} label="Deployments available" value={w?.state === "OK" ? `${depReady}/${deps.length}` : "—"} sub={w ? (w.state === "OK" ? `namespace ${w.namespace}` : "Kubernetes not readable") : "Checking…"} loading={wl.isLoading} />
        <StatTile icon={Cpu} tone={TONE_OF[workerState]} label="Detection worker" value={worker ? stateWord(workerState) : "—"} sub={worker?.last_success_at ? `last check ${ago(worker.last_success_at)}` : worker ? worker.state.replace("_", " ") : "Checking…"} loading={ov.isLoading} />
      </div>

      <div className="mt-4 grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,420px)]">
        <Card title="Component state" hint="How many parts of the platform are in each state right now.">
          <DistributionBar label="Component state" parts={[
            { key: "ok", label: "Healthy", n: counts[0].n, color: C.ok }, { key: "partial", label: "Partial", n: counts[1].n, color: C.warn },
            { key: "nodata", label: "No data", n: counts[2].n, color: C.unknown }, { key: "error", label: "Unavailable", n: counts[3].n, color: C.crit },
            { key: "unknown", label: "Not reported", n: counts[4].n, color: C.line }]} />
          {allChecks.length > 0 && <p className="t-meta mt-3">{allChecks.filter((c) => c.state === "OK").length} of {allChecks.length} individual telemetry checks passed.</p>}
        </Card>
        <Card title="Reported problems" hint={th.data ? `From the telemetry report, ${ago(th.data.generated_at)}` : undefined}>
          {th.isError ? <Problem title="Telemetry report unavailable" error={th.error} /> : !th.data ? <Skeleton className="h-20" /> : !th.data.problems.length ? <p className="text-[13.5px] text-muted">None. Every telemetry check passed.</p> : (
            <ul className="max-h-56 space-y-1.5 overflow-y-auto text-[13px] text-muted">{th.data.problems.map((p) => <li key={p} className="flex gap-2"><span className="mt-[7px] size-1.5 shrink-0 rounded-full bg-crit" />{p}</li>)}</ul>
          )}
        </Card>
      </div>

      <h2 className="t-h2 mb-3 mt-7">Components</h2>
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-5">
        {comps.map((c) => <ComponentCard key={c.name} name={c.name} role={c.role} state={c.state} summary={c.summary} endpoint={c.endpoint}>{c.source && <CheckList checks={c.source.checks} />}</ComponentCard>)}
      </div>

      <div className="mt-7 grid gap-4">
        <Card title="Signal coverage per service" hint="Which signals arrive for each service. “Unknown” means the source failed, so nothing can be concluded." flush>
          {!th.data ? <div className="p-4"><Skeleton className="h-48" /></div> : (
            <div className="overflow-x-auto p-3">
              <table className="tbl min-w-[600px]">
                <thead><tr><th>Service</th><th>Container metrics</th><th>Pod state</th><th>Span metrics</th><th>Traces</th><th>Logs</th></tr></thead>
                <tbody>{th.data.services.map((s) => (
                  <tr key={s.service}><td className="font-medium"><Link href={`/services/${s.service}`} className="hover:text-accent">{s.service}</Link>{s.notes.length > 0 && <div className="t-meta">{s.notes.join(" ")}</div>}</td>
                    <td><CoverageCell c={s.container_metrics} /></td><td><CoverageCell c={s.pod_state} /></td><td><CoverageCell c={s.span_metrics} /></td><td><CoverageCell c={s.traces} /></td><td><CoverageCell c={s.logs} /></td></tr>))}</tbody>
              </table>
            </div>
          )}
        </Card>
        <Card title="Deployments" hint={w ? `Namespace ${w.namespace}, read ${ago(w.generated_at)}` : undefined} flush>
          {!w ? (wl.isError ? <div className="p-4"><Problem error={wl.error} /></div> : <div className="p-4"><Skeleton className="h-48" /></div>) : w.state !== "OK" ? (
            <div className="p-4"><Notice icon={Server}><b className="font-medium text-fg">Kubernetes is not readable.</b> {w.detail}</Notice></div>
          ) : (
            <div className="overflow-x-auto p-3">
              <table className="tbl min-w-[520px]">
                <thead><tr><th>Deployment</th><th>State</th><th className="text-right">Ready</th><th className="text-right">Updated</th><th>Revision</th></tr></thead>
                <tbody>{deps.map((d) => (
                  <tr key={d.name}><td className="id">{d.name}{d.conditions.length > 0 && !d.healthy && <div className="t-meta font-sans">{d.conditions.join("; ")}</div>}</td>
                    <td><StateChip state={d.healthy ? "ok" : d.available === 0 ? "error" : "partial"}>{d.healthy ? "Available" : d.available === 0 ? "Unavailable" : "Degraded"}</StateChip></td>
                    <td className="num text-right">{d.ready}/{d.desired}</td><td className="num text-right text-muted">{d.updated}</td><td className="num text-muted">{d.revision ?? "—"}</td></tr>))}</tbody>
              </table>
            </div>
          )}
        </Card>
      </div>

      {w?.state === "OK" && (
        <Card title="Recent warning events" hint="Kubernetes warnings in the monitored namespace." className="mt-4">
          {!w.warning_events.length ? <p className="text-[13.5px] text-muted">No warning events.</p> : (
            <ul className="divide-y divide-line">{w.warning_events.slice(0, 12).map((e, i) => (
              <li key={i} className="flex flex-wrap gap-x-3 gap-y-0.5 py-2.5 text-[13px]"><span className="num w-[70px] shrink-0 text-dim">{fmtTime(e.at)}</span><span className="font-semibold text-warn">{e.reason}</span><span className="id text-muted">{e.object}</span>{e.count > 1 && <span className="text-dim">×{e.count}</span>}<span className="basis-full text-muted sm:basis-auto">{e.message}</span></li>))}</ul>
          )}
        </Card>
      )}
      <div className="mt-4 max-w-2xl"><SourcesCard /></div>
    </>
  );
}
