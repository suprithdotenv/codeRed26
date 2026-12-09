"use client";
import { CheckCircle2, CircleDashed, CircleSlash, TriangleAlert, XCircle, type LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import type { Coverage, SourceState, TelemetryCheck } from "@/lib/types";
import { cn, fmtNum } from "@/lib/utils";

/** A component's state as the System page shows it. "unknown" means TRACE could not find out; it is never drawn as healthy. */
export type CompState = "ok" | "partial" | "nodata" | "error" | "unknown";
export const fromSource = (s: SourceState | undefined): CompState => (s === "OK" ? "ok" : s === "SAMPLED" ? "partial" : s === "EMPTY" ? "nodata" : s === "ERROR" ? "error" : "unknown");

const LOOK: Record<CompState, { word: string; icon: LucideIcon; chip: string; bar: string }> = {
  ok: { word: "Healthy", icon: CheckCircle2, chip: "bg-ok-soft text-ok", bar: "bg-ok-bright" },
  partial: { word: "Partial", icon: TriangleAlert, chip: "bg-warn-soft text-warn", bar: "bg-warn-bright" },
  nodata: { word: "No data", icon: CircleDashed, chip: "bg-tint text-muted", bar: "bg-line-strong" },
  error: { word: "Unavailable", icon: XCircle, chip: "bg-crit-soft text-crit", bar: "bg-crit" },
  unknown: { word: "Not reported", icon: CircleSlash, chip: "bg-tint text-muted", bar: "bg-line-strong" },
};
export const stateWord = (s: CompState) => LOOK[s].word;

export function StateChip({ state, children }: { state: CompState; children?: ReactNode }) {
  const L = LOOK[state]; const Icon = L.icon;
  return <span className={cn("inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 py-0.5 text-[12.5px] font-semibold", L.chip)}><Icon className="size-3.5" strokeWidth={2.3} />{children ?? L.word}</span>;
}

const CHECK_LABEL: Record<string, string> = {
  ready: "Ready", pods: "Pods", scrape_targets: "Scrape targets", spans_received: "Spans received", spans_refused: "Spans refused", export_failures: "Export failures",
  redaction: "Redaction", collector: "Collector", collector_counters: "Collector counters", stored_events: "Stored events", services: "Services reporting",
  recent_traces: "Recent traces", api: "API server",
};
export const checkLabel = (n: string) => CHECK_LABEL[n] ?? n.replace(/[_-]/g, " ");

export function CheckList({ checks }: { checks: TelemetryCheck[] }) {
  if (!checks.length) return <p className="text-[13px] text-dim">No checks reported.</p>;
  return (
    <ul className="space-y-2">
      {checks.map((c, i) => {
        const st = fromSource(c.state);
        return (
          <li key={`${c.name}-${i}`} className="flex gap-2.5 text-[13px]">
            <span className={cn("mt-[5px] size-2 shrink-0 rounded-full", c.informational ? "bg-line-strong" : LOOK[st].bar)} aria-hidden />
            <span className="min-w-0">
              <span className="font-semibold text-fg">{checkLabel(c.name)}</span>
              <span className="text-dim"> · {c.informational ? "information" : stateWord(st).toLowerCase()}{c.latency_ms != null ? ` · ${fmtNum(c.latency_ms, 0)} ms` : ""}</span>
              <span className="block break-words text-muted">{c.detail}</span>
            </span>
          </li>
        );
      })}
    </ul>
  );
}

/** One component of the platform: its state, one line of what that means, and the checks behind it. */
export function ComponentCard({ name, role, state, summary, endpoint, children }: { name: string; role: string; state: CompState; summary: ReactNode; endpoint?: string | null; children?: ReactNode }) {
  return (
    <article className="card flex min-w-0 flex-col overflow-hidden" data-component={name} data-state={state}>
      <div className={cn("h-1", LOOK[state].bar)} aria-hidden />
      <div className="flex flex-1 flex-col p-4">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0"><h3 className="text-[15px] font-bold leading-tight">{name}</h3><p className="t-meta mt-0.5">{role}</p></div>
          <StateChip state={state} />
        </div>
        <p className="mt-2.5 text-[13.5px] text-muted">{summary}</p>
        {endpoint && <p className="id mt-1.5 truncate text-dim" title={endpoint}>{endpoint}</p>}
        {children && <details className="mt-3 border-t border-line pt-2.5 text-[13px]"><summary className="cursor-pointer font-semibold text-accent">Checks</summary><div className="mt-2.5">{children}</div></details>}
      </div>
    </article>
  );
}

const COV: Record<Coverage, { word: string; cls: string }> = {
  ok: { word: "Arriving", cls: "bg-ok-soft text-ok" },
  missing: { word: "Missing", cls: "bg-crit-soft text-crit" },
  expected_missing: { word: "Not emitted", cls: "bg-tint text-muted" },
  unknown: { word: "Unknown", cls: "bg-tint text-dim" },
};
export function CoverageCell({ c }: { c: Coverage }) {
  return <span title={c === "expected_missing" ? "This service does not emit this signal by design" : c === "unknown" ? "The source itself failed, so nothing can be said" : undefined}
    className={cn("inline-block rounded-md px-2 py-0.5 text-[12px] font-semibold", COV[c].cls)}>{COV[c].word}</span>;
}
