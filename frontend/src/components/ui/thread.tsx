import type { ReactNode } from "react";
import { Check, X } from "lucide-react";
import { cn } from "@/lib/utils";

export type StepState = "done" | "current" | "todo" | "fail" | "skipped";
export interface Step { id: string; label: string; note?: ReactNode; state: StepState }

/** The thread: a line with nodes. Used for incident stages, experiment phases and activity timelines. */
export function Node({ state, className }: { state: StepState; className?: string }) {
  const base = "relative z-10 grid size-[18px] shrink-0 place-items-center rounded-full border-2 bg-bg";
  if (state === "done") return <span className={cn(base, "border-accent bg-accent text-white", className)}><Check className="size-2.5" strokeWidth={3.5} /></span>;
  if (state === "fail") return <span className={cn(base, "border-crit bg-crit text-white", className)}><X className="size-2.5" strokeWidth={3.5} /></span>;
  if (state === "current") return <span className={cn(base, "border-accent", className)}><span className="size-2 rounded-full bg-accent pulse text-accent" /></span>;
  if (state === "skipped") return <span className={cn(base, "border-dashed border-line-strong", className)} />;
  return <span className={cn(base, "border-line-strong", className)} />;
}

export function StepTrack({ steps, label }: { steps: Step[]; label: string }) {
  return (
    <>
      {/* Wide screens: one horizontal line */}
      <ol aria-label={label} className="hidden sm:grid" style={{ gridTemplateColumns: `repeat(${steps.length}, minmax(0, 1fr))` }}>
        {steps.map((s, i) => (
          <li key={s.id} className="relative pr-3" aria-current={s.state === "current" ? "step" : undefined}>
            <div className="flex items-center">
              <Node state={s.state} />
              {i < steps.length - 1 && <span className={cn("mx-1 h-0.5 flex-1 rounded", s.state === "done" ? "bg-accent" : "bg-line-strong")} />}
            </div>
            <div className={cn("mt-2 text-[13.5px] font-medium", s.state === "todo" || s.state === "skipped" ? "text-dim" : "text-fg")}>{s.label}</div>
            {s.note && <div className="mt-0.5 text-[12.5px] text-dim">{s.note}</div>}
          </li>
        ))}
      </ol>
      {/* Phones: the same steps stacked, so no label is ever cut off */}
      <ol aria-label={label} className="sm:hidden">
        {steps.map((s, i) => (
          <li key={s.id} className="relative flex gap-3 pb-4 last:pb-0" aria-current={s.state === "current" ? "step" : undefined}>
            {i < steps.length - 1 && <span className={cn("absolute left-[8px] top-[18px] bottom-0 w-0.5", s.state === "done" ? "bg-accent" : "bg-line-strong")} />}
            <Node state={s.state} />
            <div className="min-w-0 leading-tight">
              <span className={cn("text-[14px] font-medium", s.state === "todo" || s.state === "skipped" ? "text-dim" : "text-fg")}>{s.label}</span>
              {s.note && <span className="ml-2 text-[12.5px] text-dim">{s.note}</span>}
            </div>
          </li>
        ))}
      </ol>
    </>
  );
}

/** Vertical timeline rail. Children are the entries; each supplies its own node. */
export function Rail({ children, className }: { children: ReactNode; className?: string }) {
  return <ol className={cn("relative space-y-5 before:absolute before:bottom-1 before:left-[8px] before:top-2 before:w-px before:bg-line-strong", className)}>{children}</ol>;
}
export function RailItem({ state = "todo", dot, children }: { state?: StepState; dot?: "crit" | "quiet"; children: ReactNode }) {
  return (
    <li className="relative flex gap-3.5">
      {dot ? <span className="relative z-10 mt-0.5 grid size-[18px] shrink-0 place-items-center"><span className={cn("size-2.5 rounded-full ring-4 ring-bg", dot === "crit" ? "bg-crit" : "bg-line-strong")} /></span> : <Node state={state} className="mt-0.5" />}
      <div className="min-w-0 flex-1">{children}</div>
    </li>
  );
}
