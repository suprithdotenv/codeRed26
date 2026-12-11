"use client";
import { Check, CircleDashed, ShieldOff } from "lucide-react";
import { Card, Problem, Skeleton } from "@/components/ui/primitives";
import { useLifecycle } from "@/lib/hooks";
import type { LifecycleStage, StageState } from "@/lib/types";
import { cn, fmtTime } from "@/lib/utils";

/** "15 s", "1 min 32 s". */
export function fmtDur(s: number) {
  if (s < 60) return `${Number.isInteger(s) ? s : s.toFixed(1)} s`;
  const m = Math.floor(s / 60), r = Math.round(s - m * 60);
  return r ? `${m} min ${r} s` : `${m} min`;
}
const clock = (iso: string) => { const d = new Date(iso); return `${d.toISOString().slice(11, 19)}.${String(d.getUTCMilliseconds()).padStart(3, "0")}`; };

const DOT: Record<StageState, string> = {
  recorded: "bg-ok-bright text-white", computed: "bg-accent text-white", blocked: "bg-warn-bright text-white", failed: "bg-crit text-white",
  not_started: "bg-tint text-dim ring-1 ring-line", not_recorded: "bg-tint text-dim ring-1 ring-line", not_applicable: "bg-tint text-dim ring-1 ring-line",
  unavailable: "bg-tint text-dim ring-1 ring-line", not_determinable: "bg-tint text-dim ring-1 ring-line", not_found: "bg-tint text-dim ring-1 ring-line",
};
const BADGE: Partial<Record<StageState, string>> = { computed: "computed", blocked: "blocked", failed: "failed", not_recorded: "not recorded", not_applicable: "does not apply", unavailable: "unavailable", not_determinable: "cannot be determined", not_found: "not found" };

function Stage({ x, anchor }: { x: LifecycleStage; anchor: string | null }) {
  const has = !!x.at;
  const Icon = x.state === "blocked" ? ShieldOff : has ? Check : CircleDashed;
  return (
    <li className="relative pb-5 pl-10 last:pb-0" data-testid="lifecycle-stage" data-stage={x.id} data-state={x.state}>
      <span className={cn("absolute left-0 top-0 grid size-7 place-items-center rounded-full", DOT[x.state])}><Icon className="size-3.5" strokeWidth={2.6} /></span>
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
        <span className={cn("text-[14.5px] font-semibold", !has && "text-muted")}>{x.label}</span>
        {has && <span className="num text-[13.5px] text-fg" data-testid="stage-time">{clock(x.at!)} UTC</span>}
        {BADGE[x.state] && <span className="rounded-full bg-tint px-2 py-0.5 text-[11.5px] font-medium text-muted">{BADGE[x.state]}</span>}
      </div>
      {has && (x.since_start_s !== null || x.since_previous_s !== null) && (
        <div className="num mt-0.5 text-[12.5px] text-dim" data-testid="stage-gap">
          {x.since_start_s !== null && x.since_start_s > 0 && <span>{fmtDur(x.since_start_s)} after the {anchor === "fault_injected" ? "fault" : "first abnormal sample"}</span>}
          {x.since_start_s !== null && x.since_start_s > 0 && x.since_previous_s !== null && x.since_previous_s > 0 && x.since_previous_s !== x.since_start_s && <span> · </span>}
          {x.since_previous_s !== null && x.since_previous_s > 0 && x.since_previous_s !== x.since_start_s && <span>{fmtDur(x.since_previous_s)} after the stage above</span>}
        </div>
      )}
      {x.note && <p className={cn("mt-0.5 text-[13px]", x.state === "blocked" ? "text-warn" : "text-muted")}>{x.note}</p>}
      <p className="t-meta mt-0.5">Source: {x.source}</p>
    </li>
  );
}

/** Fault to verified recovery, with the real time of every stage. A stage with no time says why; nothing is estimated. */
export function Lifecycle({ id }: { id: string }) {
  const q = useLifecycle(id);
  if (q.isError) return <Problem title="Could not load the lifecycle" error={q.error} />;
  if (!q.data) return <Card title="Lifecycle"><Skeleton className="h-72" /></Card>;
  const d = q.data;
  const st = Object.fromEntries(d.stages.map((x) => [x.id, x]));
  const key: [string, string][] = [["first_abnormal", "First abnormal metric"], ["alert_fired", "Prometheus alert fired"], ["alert_received", "Received by TRACE"], ["incident_created", "Incident created"]];
  const strip = key.filter(([k]) => st[k]?.since_start_s != null && st[k].since_start_s! >= 0 && st[k].at);
  const i = d.intervals;
  return (
    <Card title="Lifecycle: from fault to recovery" hint="UTC. Every time is recorded by TRACE or computed from Prometheus data. A stage without a time says why." label="Incident lifecycle">
      {strip.length > 0 && (
        <ul className="mb-5 grid grid-cols-2 gap-3 sm:grid-cols-4" aria-label="Key timings" data-testid="lifecycle-strip">
          {strip.map(([k, label]) => <li key={k} className="rounded-xl bg-tint px-3.5 py-2.5"><div className="num text-[18px] font-bold leading-tight">+{fmtDur(st[k].since_start_s!)}</div><div className="text-[12px] text-muted">{label}</div></li>)}
        </ul>
      )}
      <ol className="relative before:absolute before:bottom-3 before:left-[13px] before:top-3 before:w-px before:bg-line" aria-label="Lifecycle stages">
        {d.stages.map((x) => <Stage key={x.id} x={x} anchor={d.anchor} />)}
      </ol>
      <p className="t-meta mt-5 border-t border-line pt-3" data-testid="lifecycle-intervals">
        Where the time goes: Prometheus scrapes every {i.scrape_interval_s ?? "?"} s and evaluates its alert rules every {i.evaluation_interval_s ?? "?"} s; error rate is a {i.rate_window_s} s rate, so it needs failed requests to build up
        (the rule also needs at least 3 failed calls in that minute, so a service that receives few requests takes longer); TRACE asks Prometheus for firing alerts every {i.worker_alert_poll_s} s and runs its statistical checks every {i.worker_poll_s} s. No delay is added on purpose.
        Recovery is never assumed: an approved action is applied (by an engineer, or by TRACE only if an engineer explicitly executed it), then TRACE verifies it from telemetry. Generated {fmtTime(d.generated_at)}.
      </p>
    </Card>
  );
}
