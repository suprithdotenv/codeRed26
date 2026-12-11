"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState } from "react";
import { AlertTriangle, Check, CircleDashed, Loader2, ShieldCheck, Siren, X } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { useNow } from "@/lib/hooks";
import { useLive } from "@/lib/live";
import { cn } from "@/lib/utils";
import type { InjectionProgress } from "@/lib/types";

const SCENARIO: Record<string, string> = { cpu_stress: "CPU stress", memory_stress: "Memory stress", network_latency: "Network latency", pod_kill: "Pod kill", scale_zero: "Scale to zero", bad_rollout: "Bad rollout" };
const mmss = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

/** The live state of the newest fault experiment. Every stage is read from the backend (experiment row, stored alerts and incidents, the published
 *  incident event); nothing here advances on a timer. Only the elapsed clock ticks. Recovered from the server, so it survives navigation and reload. */
export function useInjection() {
  const live = useLive();
  return live.state?.injection ?? null;
}

export function InjectionProgressView({ p, pending = false, onClose, compact = false }: { p: InjectionProgress | null; pending?: boolean; onClose?: () => void; compact?: boolean }) {
  const qc = useQueryClient();
  const [busy, setBusy] = useState<string | null>(null); const [err, setErr] = useState<string | null>(null);
  const running = !!p && (p.outcome === "running" || ["injecting", "running", "rolling_back"].includes(p.status));
  const now = useNow(1000);
  const elapsed = p ? (p.ended_at ? p.elapsed_s : Math.max(p.elapsed_s, (now - new Date(p.created_at).getTime()) / 1000)) : 0;
  const act = async (kind: "stop" | "rollback") => {
    if (!p) return; setBusy(kind); setErr(null);
    try { await (kind === "stop" ? api.adminStop(p.experiment_id) : api.adminRollback(p.experiment_id)); qc.invalidateQueries({ queryKey: ["live"] }); qc.invalidateQueries({ queryKey: ["admin"] }); }
    catch (e) { setErr(e instanceof Error ? e.message : "The request failed."); } finally { setBusy(null); }
  };
  if (!p && !pending) return null;
  const stages = p?.stages ?? [
    { id: "prepare", label: "Preparing experiment", state: "current" }, { id: "inject", label: "Injecting fault into the selected service", state: "pending" },
    { id: "telemetry", label: "Waiting for telemetry", state: "pending" }, { id: "alert", label: "Detecting the alert", state: "pending" },
    { id: "incident", label: "Creating or updating the TRACE incident", state: "pending" }, { id: "publish", label: "Publishing the live incident update", state: "pending" },
  ] as InjectionProgress["stages"];
  const done = stages.filter((s) => s.state === "done").length;
  const tone = p?.outcome === "failed" || p?.outcome === "no_detection" ? "crit" : p?.outcome === "detected" ? "ok" : "accent";
  const headline = !p ? "Preparing experiment…" : p.outcome === "failed" ? "Injection failed" : p.outcome === "detected" ? "Incident detected" : p.outcome === "no_detection" ? "No alert was raised" : (stages.find((s) => s.state === "current")?.label ?? "Running") + "…";
  return (
    <section className={cn("overflow-hidden rounded-2xl border bg-white shadow-lift", tone === "crit" ? "border-crit/40" : tone === "ok" ? "border-ok/40" : "border-line")} aria-label="Fault injection progress" data-testid="inject-progress" data-outcome={p?.outcome ?? "starting"} data-experiment={p?.experiment_id ?? ""} aria-live="polite">
      <div className="h-1 bg-tint" aria-hidden><div className={cn("h-full transition-[width] duration-500", tone === "crit" ? "bg-crit" : tone === "ok" ? "bg-ok-bright" : "bg-accent")} style={{ width: `${(done / stages.length) * 100}%` }} /></div>
      <div className="flex flex-wrap items-start justify-between gap-3 px-5 pt-4">
        <div className="min-w-0">
          <h3 className="flex items-center gap-2 text-[16px] font-semibold" data-testid="inject-headline">
            {running || pending ? <Loader2 className="size-4 animate-spin text-accent" /> : p?.outcome === "detected" ? <ShieldCheck className="size-4 text-ok" /> : <AlertTriangle className="size-4 text-crit" />}{headline}
          </h3>
          {p && <p className="t-meta mt-0.5"><span className="id">{p.experiment_id}</span> · {SCENARIO[p.scenario] ?? p.scenario} on <span className="id">{p.target}</span> · {mmss(p.duration_s)} · backend status <b className="font-medium text-fg" data-testid="inject-status">{p.status.replace("_", " ")}</b> · elapsed <span className="num" data-testid="inject-elapsed">{mmss(elapsed)}</span></p>}
        </div>
        {onClose && <button className="btn btn-quiet h-8 px-2" onClick={onClose} aria-label="Close"><X className="size-4" /></button>}
      </div>
      <ol className={cn("grid gap-x-2 gap-y-3 px-5 py-4", compact ? "grid-cols-1" : "sm:grid-cols-2 lg:grid-cols-6")} data-testid="inject-stages">
        {stages.map((s, k) => (
          <li key={s.id} data-stage={s.id} data-state={s.state} className="flex items-start gap-2.5 lg:flex-col lg:gap-1.5">
            <span className="flex items-center gap-2 lg:w-full">
              <span className={cn("grid size-6 shrink-0 place-items-center rounded-full border text-[11px] font-semibold", s.state === "done" ? "border-ok bg-ok text-white" : s.state === "current" ? "border-accent bg-accent-soft text-accent" : s.state === "failed" ? "border-crit bg-crit text-white" : "border-line bg-tint text-dim")}>
                {s.state === "done" ? <Check className="size-3.5" strokeWidth={3} /> : s.state === "current" ? <Loader2 className="size-3.5 animate-spin" /> : s.state === "failed" ? <X className="size-3.5" strokeWidth={3} /> : <CircleDashed className="size-3.5" />}
              </span>
              {k < stages.length - 1 && <span className={cn("hidden h-0.5 flex-1 rounded lg:block", s.state === "done" ? "bg-ok" : "bg-line")} aria-hidden />}
            </span>
            <span className={cn("text-[13px] leading-snug", s.state === "pending" ? "text-dim" : s.state === "failed" ? "font-medium text-crit" : "text-fg")}>{s.label}</span>
          </li>
        ))}
      </ol>
      {p?.outcome === "running" && p.waiting_for_alert_s != null && p.waiting_for_alert_s > 20 && !p.incident && (
        <p className="mx-5 mb-4 rounded-lg bg-tint px-3.5 py-2.5 text-[13.5px] text-muted" data-testid="inject-waiting">Fault applied {mmss(p.waiting_for_alert_s)} ago. Waiting for a real alert: TRACE’s rules need the condition to hold before they fire, and nothing is shown as detected until one does.</p>
      )}
      {p?.error && <p role="alert" className="mx-5 mb-4 rounded-lg bg-crit-soft px-3.5 py-2.5 text-[13.5px] text-crit" data-testid="inject-error">{p.error}</p>}
      {p?.outcome === "no_detection" && p.reason && <p className="mx-5 mb-4 rounded-lg bg-warn-soft px-3.5 py-2.5 text-[13.5px] text-muted" data-testid="inject-nodetect">{p.reason}</p>}
      {p?.incident && (
        <div className="mx-5 mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-crit/30 bg-crit-soft/50 px-4 py-3" data-testid="inject-incident">
          <div className="min-w-0 text-[14px]">
            <p className="flex items-center gap-2 font-semibold"><Siren className="size-4 text-crit" /><span className="id">{p.incident.id}</span><span className="rounded-full bg-white px-2 py-0.5 text-[12px] font-medium capitalize text-crit">{p.incident.severity}</span></p>
            <p className="mt-1 text-muted">{p.incident.alert ? <>Alert <b className="font-medium text-fg">{p.incident.alert.name}</b> on <span className="id">{p.incident.alert.service}</span>{p.incident.alert.delay_s != null && <> · {p.incident.alert.delay_s}s after injection</>}</> : p.incident.title}</p>
            {p.incident.alerting_services.length > 1 && <p className="t-meta">Alerting: {p.incident.alerting_services.join(", ")}</p>}
          </div>
          <div className="flex gap-2"><Link href={`/?i=${p.incident.id}`} className="btn btn-secondary h-10">View on Overview</Link>
            <Link href={`/incidents/${p.incident.id}#investigation`} onClick={() => api.incidentAction(p.incident!.id, "acknowledge", { actor: "engineer" }).catch(() => {})} className="btn btn-primary h-10" data-testid="inject-investigate">Investigate</Link></div>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2 border-t border-line bg-tint/50 px-5 py-3 text-[13px]">
        {p && <span className="text-muted">Rollback: <b className="font-medium text-fg">{p.rollback_status.replace("_", " ")}</b> · recovery: <b className="font-medium text-fg">{p.recovery_status}</b></span>}
        <span className="ml-auto flex gap-2">
          {p?.can_stop && <button className="btn btn-danger h-9" disabled={!!busy} onClick={() => act("stop")} data-testid="inject-stop">{busy === "stop" && <Loader2 className="size-4 animate-spin" />}Stop and roll back now</button>}
          {p?.can_rollback && <button className="btn btn-danger h-9" disabled={!!busy} onClick={() => act("rollback")} data-testid="inject-rollback">{busy === "rollback" && <Loader2 className="size-4 animate-spin" />}Retry rollback</button>}
        </span>
        {err && <span role="alert" className="w-full text-crit">{err}</span>}
      </div>
    </section>
  );
}

/** A compact copy that follows the engineer to any page while a run is in progress or has just produced an incident. Closing it hides that run only. */
export function InjectionDock() {
  const p = useInjection(); const path = usePathname();
  const [closed, setClosed] = useState<string | null>(() => (typeof window === "undefined" ? null : window.sessionStorage.getItem("trace.inject.closed")));
  if (path.startsWith("/admin")) return null;     // the Experiments page shows the full view
  if (!p || closed === p.experiment_id) return null;
  return (
    <div className="fixed bottom-4 right-4 z-40 w-[min(440px,calc(100vw-2rem))]" data-testid="inject-dock">
      <InjectionProgressView p={p} compact onClose={() => { window.sessionStorage.setItem("trace.inject.closed", p.experiment_id); setClosed(p.experiment_id); }} />
    </div>
  );
}
