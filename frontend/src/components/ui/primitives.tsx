import { AlertTriangle, Info, Inbox, type LucideIcon } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import { ACTIVITY_HINT, ACTIVITY_WORD } from "@/lib/incident";
import type { IncidentActivity, IncidentStatus, ServiceHealth, Severity, SourceState } from "@/lib/types";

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
/** `recovery` lets a telemetry-verified recovery read as such, not as an engineer's resolution. */
export const IncidentState = ({ status, recovery, note }: { status: IncidentStatus; recovery?: string; note?: string | null }) =>
  status === "resolved" && recovery === "recovered" && !note ? <Status tone="ok">Recovery verified</Status>          // closed by the older automatic rule: no engineer note
    : status !== "resolved" && status !== "rejected" && recovery === "recovered" ? <Status tone="accent">Recovered, awaiting resolution</Status>
      : <Status tone={STATUS[status].tone}>{STATUS[status].label}</Status>;
export const statusLabel = (s: IncidentStatus) => STATUS[s].label;
/** Live / Quiet marker for an open incident (nothing for a closed one: its status already says so). */
export function ActivityTag({ activity, className }: { activity: IncidentActivity; className?: string }) {
  if (activity === "closed") return null;
  return <Tag tone={activity === "live" ? "crit" : "neutral"} className={className}><span title={ACTIVITY_HINT[activity]}>{ACTIVITY_WORD[activity]}</span></Tag>;
}

/* ------------------------------------------------------------------ structure */
export function PageHead({ title, lede, meta, actions, back }: { title: ReactNode; lede?: ReactNode; meta?: ReactNode; actions?: ReactNode; back?: { href: string; label: string } }) {
  return (
    <header className="mb-6">
      {back && <Link href={back.href} className="mb-2.5 inline-flex items-center gap-1 text-[13px] font-medium text-accent hover:underline">‹ {back.label}</Link>}
      {meta && <div className="t-meta mb-1.5">{meta}</div>}
      <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
        <div className="min-w-0 max-w-3xl">
          <h1 className="t-title">{title}</h1>
          {lede && <p className="t-lede mt-1.5">{lede}</p>}
        </div>
        {actions && <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2">{actions}</div>}
      </div>
    </header>
  );
}

/** A titled block on the canvas. With `plain={false}` its content sits in a white card. */
export function Section({ title, hint, action, children, className, plain = true }: { title?: ReactNode; hint?: ReactNode; action?: ReactNode; children: ReactNode; className?: string; plain?: boolean }) {
  if (!plain) return <Card title={title} hint={hint} action={action} className={cn("mt-6 first:mt-0 [.grid>&]:mt-0", className)}>{children}</Card>;
  return (
    <section className={cn("mt-8 first:mt-0 [.grid>&]:mt-0", className)}>
      {(title || action) && (
        <div className="mb-3 flex flex-wrap items-end justify-between gap-x-4 gap-y-2">
          <div className="min-w-0"><h2 className="t-h2">{title}</h2>{hint && <p className="t-meta mt-0.5">{hint}</p>}</div>
          {action}
        </div>
      )}
      {children}
    </section>
  );
}

/** A white working surface (a form, a chart, a list). */
export function Sheet({ children, className, as: As = "div" }: { children: ReactNode; className?: string; as?: "div" | "section" }) {
  return <As className={cn("card", className)}>{children}</As>;
}

/** The standard dashboard card: an optional head strip (title, hint, actions) over a padded body. */
export function Card({ title, hint, action, children, className, bodyClassName, flush, label }: {
  title?: ReactNode; hint?: ReactNode; action?: ReactNode; children: ReactNode; className?: string; bodyClassName?: string; flush?: boolean; label?: string;
}) {
  return (
    <section aria-label={label ?? (typeof title === "string" ? title : undefined)} className={cn("card min-w-0", className)}>
      {(title || action) && (
        <div className="card-head">
          <div className="min-w-0"><h2 className="t-h2">{title}</h2>{hint && <p className="t-meta mt-0.5">{hint}</p>}</div>
          {action && <div className="flex min-w-0 flex-wrap items-center gap-2">{action}</div>}
        </div>
      )}
      <div className={cn(!flush && "card-body", bodyClassName)}>{children}</div>
    </section>
  );
}

/** A compact KPI tile. `tone` colours only the icon chip; values stay in ink so a number never reads as a state by colour alone. */
export function StatTile({ icon: Icon, label, value, sub, tone = "accent", href, dark, loading }: {
  icon?: LucideIcon; label: ReactNode; value: ReactNode; sub?: ReactNode; tone?: Tone; href?: string; dark?: boolean; loading?: boolean;
}) {
  const inner = (
    <>
      <div className="min-w-0">
        <div className={cn("truncate text-[13px] font-medium", dark ? "text-[#cfe6e8]" : "text-muted")}>{label}</div>
        {loading ? <div className="skeleton mt-1.5 h-7 w-16" /> : <div className={cn("num mt-0.5 text-[26px] font-bold leading-tight tracking-tight", dark ? "text-white" : "text-fg")}>{value}</div>}
        {sub && <div className={cn("mt-0.5 truncate text-[12.5px]", dark ? "text-[#cfe6e8]" : "text-dim")}>{sub}</div>}
      </div>
      {Icon && <span className={cn("grid size-10 shrink-0 place-items-center rounded-xl", dark ? "bg-white/10 text-[#7fd6cf]" : cn(TONE[tone].bg, TONE[tone].text))}><Icon className="size-5" strokeWidth={1.9} /></span>}
    </>
  );
  const cls = cn("flex min-w-0 items-start justify-between gap-3 px-4 py-3.5", dark ? "card-dark" : "card", href && "transition-shadow hover:shadow-lift");
  return href ? <Link href={href} className={cls}>{inner}</Link> : <div className={cls}>{inner}</div>;
}

/** Proportions of a whole as one bar with a legend. Zero-count parts stay in the legend so nothing silently disappears. */
export function DistributionBar({ parts, label, total }: { parts: { key: string; label: string; n: number; color: string }[]; label: string; total?: number }) {
  const sum = total ?? parts.reduce((a, p) => a + p.n, 0);
  return (
    <div>
      <div role="img" aria-label={`${label}: ${parts.map((p) => `${p.n} ${p.label}`).join(", ")}`} className="flex h-2.5 w-full overflow-hidden rounded-full bg-tint">
        {sum > 0 && parts.filter((p) => p.n > 0).map((p) => <span key={p.key} style={{ width: `${(p.n / sum) * 100}%`, background: p.color }} className="h-full border-r-2 border-surface last:border-r-0" />)}
      </div>
      <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[12.5px] text-muted">
        {parts.map((p) => <li key={p.key} className="inline-flex items-center gap-1.5"><span className="size-2.5 rounded-sm" style={{ background: p.color }} />{p.label}<b className="num font-semibold text-fg">{p.n}</b></li>)}
      </ul>
    </div>
  );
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
    <div role="alert" className="flex items-start gap-3 rounded-card border border-crit/25 bg-crit-soft px-4 py-3 shadow-card">
      <AlertTriangle className="mt-0.5 size-4 shrink-0 text-crit" />
      <div className="text-[13.5px]"><div className="font-medium text-crit">{title}</div>{msg && <p className="mt-0.5 text-muted">{msg}</p>}{children}</div>
    </div>
  );
}

export function Notice({ tone = "warn", children, icon }: { tone?: "warn" | "ok" | "accent" | "ai"; children: ReactNode; icon?: LucideIcon }) {
  const Icon = icon ?? (tone === "warn" ? AlertTriangle : Info);
  return (
    <div className={cn("flex items-start gap-2.5 rounded-card border px-4 py-3 text-[13.5px] text-muted", TONE[tone].bg, tone === "warn" ? "border-warn/20" : tone === "ok" ? "border-ok/20" : tone === "ai" ? "border-ai/20" : "border-accent/20")}>
      <Icon className={cn("mt-0.5 size-4 shrink-0", TONE[tone].text)} />
      <div className="min-w-0">{children}</div>
    </div>
  );
}

export function Tabs<T extends string>({ tabs, value, onChange, label }: { tabs: { id: T; label: string; count?: number }[]; value: T; onChange: (t: T) => void; label: string }) {
  return (
    <div role="tablist" aria-label={label} className="flex gap-1 overflow-x-auto rounded-xl border border-line bg-surface p-1 shadow-card">
      {tabs.map((t) => (
        <button key={t.id} role="tab" aria-selected={t.id === value} onClick={() => onChange(t.id)}
          className={cn("h-9 whitespace-nowrap rounded-lg px-3.5 text-[13.5px] font-semibold transition-colors", t.id === value ? "bg-nav text-white" : "text-muted hover:bg-tint hover:text-fg")}>
          {t.label}{t.count != null && <span className={cn("num ml-1.5 text-[12px] font-medium", t.id === value ? "text-[#bfe3e0]" : "text-dim")}>{t.count}</span>}
        </button>
      ))}
    </div>
  );
}

/** Segmented control for a small set of mutually exclusive views or filters. */
export function Segmented<T extends string>({ options, value, onChange, label }: { options: { id: T; label: string }[]; value: T; onChange: (v: T) => void; label: string }) {
  return (
    <div role="radiogroup" aria-label={label} className="inline-flex max-w-full overflow-x-auto rounded-xl border border-line bg-surface p-0.5">
      {options.map((o) => (
        <button key={o.id} role="radio" aria-checked={o.id === value} onClick={() => onChange(o.id)}
          className={cn("h-8 whitespace-nowrap rounded-[9px] px-3 text-[13px] font-semibold transition-colors", o.id === value ? "bg-nav text-white" : "text-muted hover:bg-tint hover:text-fg")}>{o.label}</button>
      ))}
    </div>
  );
}
