import { AlertTriangle, Info, Inbox, type LucideIcon } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import type { IncidentStatus, ServiceHealth, Severity, SourceState } from "@/lib/types";

export type Tone = "ok" | "warn" | "crit" | "accent" | "ai" | "neutral";

export const TONE: Record<Tone, { text: string; bg: string; dot: string; edge: string }> = {
  ok: { text: "text-ok", bg: "bg-ok-soft", dot: "bg-ok", edge: "border-ok" },
  warn: { text: "text-warn", bg: "bg-warn-soft", dot: "bg-warn", edge: "border-warn" },
  crit: { text: "text-crit", bg: "bg-crit-soft", dot: "bg-crit", edge: "border-crit" },
  accent: { text: "text-accent", bg: "bg-accent-soft", dot: "bg-accent", edge: "border-accent" },
  ai: { text: "text-ai", bg: "bg-ai-soft", dot: "bg-ai", edge: "border-ai" },
  neutral: { text: "text-muted", bg: "bg-tint", dot: "bg-line-strong", edge: "border-line-strong" },
};
export const toneText = (t: Tone) => TONE[t].text;
export const toneDot = (t: Tone) => TONE[t].dot;

export function Dot({ tone, pulse, className }: { tone: Tone; pulse?: boolean; className?: string }) {
  return <span aria-hidden className={cn("inline-block size-2 shrink-0 rounded-full", TONE[tone].dot, TONE[tone].text, pulse && "pulse", className)} />;
}

/** A state is a dot and a word, not a pill. */
export function Status({ tone = "neutral", children, pulse, className }: { tone?: Tone; children: ReactNode; pulse?: boolean; className?: string }) {
  return <span className={cn("inline-flex items-center gap-1.5 whitespace-nowrap text-[13px]", className)}><Dot tone={tone} pulse={pulse} /><span className={cn(tone === "neutral" ? "text-muted" : TONE[tone].text)}>{children}</span></span>;
}

/** Reserved for the few places a tinted label carries meaning (a verdict, a role). */
export function Tag({ tone = "neutral", children, className }: { tone?: Tone; children: ReactNode; className?: string }) {
  return <span className={cn("inline-flex items-center whitespace-nowrap rounded-md px-1.5 py-0.5 text-[12px] font-medium", TONE[tone].bg, tone === "neutral" ? "text-muted" : TONE[tone].text, className)}>{children}</span>;
}

export const Id = ({ children, className }: { children: ReactNode; className?: string }) => <span className={cn("id", className)}>{children}</span>;

const SEV: Record<Severity, Tone> = { critical: "crit", high: "warn", medium: "accent", low: "neutral" };
export const sevTone = (s: Severity) => SEV[s];
export const SeverityStatus = ({ severity }: { severity: Severity }) => <Status tone={SEV[severity]} className="capitalize">{severity}</Status>;

const HEALTH: Record<ServiceHealth, Tone> = { healthy: "ok", degraded: "warn", failing: "crit", unknown: "neutral" };
export const healthTone = (h: ServiceHealth) => HEALTH[h];
export const HealthStatus = ({ health }: { health: ServiceHealth }) => <Status tone={HEALTH[health]} className="capitalize">{health}</Status>;

const SRC: Record<SourceState, Tone> = { OK: "ok", EMPTY: "accent", ERROR: "crit", SAMPLED: "warn" };
const SRC_WORD: Record<SourceState, string> = { OK: "Connected", EMPTY: "No records", ERROR: "Error", SAMPLED: "Partial" };
export const SourceStatus = ({ state }: { state: SourceState }) => <Status tone={SRC[state]}>{SRC_WORD[state]}</Status>;

const STATUS: Record<IncidentStatus, { tone: Tone; label: string }> = {
  open: { tone: "crit", label: "Open" },
  investigating: { tone: "ai", label: "Investigating" },
  awaiting_review: { tone: "warn", label: "Needs your review" },
  resolved: { tone: "ok", label: "Resolved" },
  rejected: { tone: "neutral", label: "Rejected" },
};
export const IncidentState = ({ status }: { status: IncidentStatus }) => <Status tone={STATUS[status].tone}>{STATUS[status].label}</Status>;
export const statusLabel = (s: IncidentStatus) => STATUS[s].label;

/* ------------------------------------------------------------------ structure */
export function PageHead({ title, lede, meta, actions, back }: { title: ReactNode; lede?: ReactNode; meta?: ReactNode; actions?: ReactNode; back?: { href: string; label: string } }) {
  return (
    <header className="mb-8">
      {back && <Link href={back.href} className="mb-3 inline-flex items-center gap-1 text-[13px] text-dim hover:text-fg">‹ {back.label}</Link>}
      {meta && <div className="t-meta mb-2">{meta}</div>}
      <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
        <div className="min-w-0 max-w-3xl">
          <h1 className="t-title">{title}</h1>
          {lede && <p className="t-lede mt-2.5">{lede}</p>}
        </div>
        {actions && <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
      </div>
    </header>
  );
}

export function Section({ title, hint, action, children, className }: { title?: ReactNode; hint?: ReactNode; action?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={cn("mt-10 first:mt-0 [.grid>&]:mt-0", className)}>
      {(title || action) && (
        <div className="mb-3.5 flex flex-wrap items-end justify-between gap-x-4 gap-y-3">
          <div className="min-w-0"><h2 className="t-h2">{title}</h2>{hint && <p className="t-meta mt-0.5">{hint}</p>}</div>
          {action}
        </div>
      )}
      {children}
    </section>
  );
}

/** A sheet lifts content off the paper. Use it when the content is a working surface (a form, a chart), not by default. */
export function Sheet({ children, className, as: As = "div" }: { children: ReactNode; className?: string; as?: "div" | "section" }) {
  return <As className={cn("rounded-card border border-line bg-surface", className)}>{children}</As>;
}

export function Skeleton({ className }: { className?: string }) { return <div className={cn("skeleton", className)} />; }

export function Empty({ icon: Icon = Inbox, title, children, action }: { icon?: LucideIcon; title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-start gap-1 py-8">
      <Icon className="mb-1 size-5 text-dim" strokeWidth={1.6} />
      <div className="text-[14px] font-medium">{title}</div>
      {children && <p className="max-w-md text-[13.5px] text-muted">{children}</p>}
      {action && <div className="mt-2">{action}</div>}
    </div>
  );
}

export function Problem({ title = "Could not load this", error, children }: { title?: string; error?: unknown; children?: ReactNode }) {
  const msg = error instanceof Error ? error.message : error ? String(error) : null;
  return (
    <div role="alert" className="flex items-start gap-3 rounded-card border border-crit/25 bg-crit-soft px-4 py-3">
      <AlertTriangle className="mt-0.5 size-4 shrink-0 text-crit" />
      <div className="text-[13.5px]"><div className="font-medium text-crit">{title}</div>{msg && <p className="mt-0.5 text-muted">{msg}</p>}{children}</div>
    </div>
  );
}

export function Notice({ tone = "warn", children, icon }: { tone?: "warn" | "ok" | "accent" | "ai"; children: ReactNode; icon?: LucideIcon }) {
  const Icon = icon ?? (tone === "warn" ? AlertTriangle : Info);
  return (
    <div className={cn("flex items-start gap-2.5 rounded-card px-4 py-3 text-[13.5px] text-muted", TONE[tone].bg)}>
      <Icon className={cn("mt-0.5 size-4 shrink-0", TONE[tone].text)} />
      <div className="min-w-0">{children}</div>
    </div>
  );
}

export function Tabs<T extends string>({ tabs, value, onChange, label }: { tabs: { id: T; label: string; count?: number }[]; value: T; onChange: (t: T) => void; label: string }) {
  return (
    <div role="tablist" aria-label={label} className="flex gap-6 overflow-x-auto border-b border-line">
      {tabs.map((t) => (
        <button key={t.id} role="tab" aria-selected={t.id === value} onClick={() => onChange(t.id)}
          className={cn("-mb-px whitespace-nowrap border-b-2 pb-2.5 pt-1 text-[14px] font-medium transition-colors", t.id === value ? "border-accent text-fg" : "border-transparent text-dim hover:text-fg")}>
          {t.label}{t.count != null && <span className="num ml-1.5 text-[12.5px] font-normal text-dim">{t.count}</span>}
        </button>
      ))}
    </div>
  );
}

/** Segmented control for a small set of mutually exclusive views or filters. */
export function Segmented<T extends string>({ options, value, onChange, label }: { options: { id: T; label: string }[]; value: T; onChange: (v: T) => void; label: string }) {
  return (
    <div role="radiogroup" aria-label={label} className="inline-flex rounded-lg bg-tint p-0.5">
      {options.map((o) => (
        <button key={o.id} role="radio" aria-checked={o.id === value} onClick={() => onChange(o.id)}
          className={cn("h-7 rounded-md px-3 text-[13px] font-medium transition-colors", o.id === value ? "bg-surface text-fg shadow-[0_1px_2px_rgba(27,26,33,0.12)]" : "text-muted hover:text-fg")}>{o.label}</button>
      ))}
    </div>
  );
}
