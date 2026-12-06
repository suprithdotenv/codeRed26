import { AlertTriangle, CircleDashed, Hammer, type LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import type { IncidentStatus, ServiceHealth, Severity, SourceState } from "@/lib/types";

export type Tone = "ok" | "warn" | "crit" | "info" | "ai" | "neutral";

const TONE: Record<Tone, { text: string; bg: string; ring: string; dot: string }> = {
  ok: { text: "text-ok", bg: "bg-ok/10", ring: "ring-ok/25", dot: "bg-ok" },
  warn: { text: "text-warn", bg: "bg-warn/10", ring: "ring-warn/25", dot: "bg-warn" },
  crit: { text: "text-crit", bg: "bg-crit/10", ring: "ring-crit/25", dot: "bg-crit" },
  info: { text: "text-info", bg: "bg-info/10", ring: "ring-info/25", dot: "bg-info" },
  ai: { text: "text-ai", bg: "bg-ai/10", ring: "ring-ai/25", dot: "bg-ai" },
  neutral: { text: "text-muted", bg: "bg-white/[0.04]", ring: "ring-line-strong", dot: "bg-dim" },
};
export const toneText = (t: Tone) => TONE[t].text;
export const toneDot = (t: Tone) => TONE[t].dot;

export function Dot({ tone, pulse, className }: { tone: Tone; pulse?: boolean; className?: string }) {
  return <span className={cn("inline-block size-1.5 rounded-full", TONE[tone].dot, TONE[tone].text, pulse && "pulse", className)} />;
}

export function Badge({ tone = "neutral", children, dot, className }: { tone?: Tone; children: ReactNode; dot?: boolean; className?: string }) {
  const t = TONE[tone];
  return (
    <span className={cn("inline-flex items-center gap-1.5 rounded-[5px] px-1.5 py-0.5 text-[11px] font-medium ring-1 ring-inset whitespace-nowrap", t.bg, t.text, t.ring, className)}>
      {dot && <Dot tone={tone} />}
      {children}
    </span>
  );
}

const SEV: Record<Severity, Tone> = { critical: "crit", high: "warn", medium: "info", low: "neutral" };
export const SeverityBadge = ({ severity }: { severity: Severity }) => <Badge tone={SEV[severity]} dot className="capitalize">{severity}</Badge>;

const HEALTH: Record<ServiceHealth, Tone> = { healthy: "ok", degraded: "warn", failing: "crit", unknown: "neutral" };
export const healthTone = (h: ServiceHealth) => HEALTH[h];
export const HealthBadge = ({ health }: { health: ServiceHealth }) => <Badge tone={HEALTH[health]} dot className="capitalize">{health}</Badge>;

const SRC: Record<SourceState, Tone> = { OK: "ok", EMPTY: "info", ERROR: "crit", SAMPLED: "warn" };
export const SourceStateBadge = ({ state }: { state: SourceState }) => <Badge tone={SRC[state]} dot className="font-mono">{state}</Badge>;

const STATUS: Record<IncidentStatus, { tone: Tone; label: string }> = {
  open: { tone: "crit", label: "Open" },
  investigating: { tone: "ai", label: "Investigating" },
  awaiting_review: { tone: "warn", label: "Awaiting engineer review" },
  resolved: { tone: "ok", label: "Resolved" },
  rejected: { tone: "neutral", label: "Rejected" },
};
export const StatusBadge = ({ status }: { status: IncidentStatus }) => <Badge tone={STATUS[status].tone}>{STATUS[status].label}</Badge>;
export const statusLabel = (s: IncidentStatus) => STATUS[s].label;

export function Panel({ title, icon: Icon, actions, children, className, bodyClassName, tone }: {
  title?: ReactNode; icon?: LucideIcon; actions?: ReactNode; children: ReactNode; className?: string; bodyClassName?: string; tone?: Tone;
}) {
  return (
    <section className={cn("rounded-card border border-line bg-surface", className)}>
      {title && (
        <header className="flex h-10 items-center gap-2 border-b border-line px-3.5">
          {Icon && <Icon className={cn("size-3.5", tone ? TONE[tone].text : "text-dim")} strokeWidth={2} />}
          <h2 className="text-[12px] font-semibold tracking-wide text-fg">{title}</h2>
          <div className="ml-auto flex items-center gap-2">{actions}</div>
        </header>
      )}
      <div className={cn("p-3.5", bodyClassName)}>{children}</div>
    </section>
  );
}

export function PageHeader({ title, subtitle, actions }: { title: string; subtitle?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="mb-5 flex items-end justify-between gap-4">
      <div>
        <h1 className="text-[20px] font-semibold tracking-tight text-fg">{title}</h1>
        {subtitle && <p className="mt-0.5 max-w-3xl text-[12.5px] text-muted">{subtitle}</p>}
      </div>
      <div className="flex items-center gap-2">{actions}</div>
    </div>
  );
}

export function Stat({ label, value, sub, tone = "neutral", loading }: { label: string; value: ReactNode; sub?: ReactNode; tone?: Tone; loading?: boolean }) {
  return (
    <div className="rounded-card border border-line bg-surface px-3.5 py-3">
      <div className="eyebrow">{label}</div>
      {loading ? <div className="skeleton mt-2 h-7 w-16" /> : (
        <div className={cn("num mt-1 text-[24px] font-semibold leading-8", tone === "neutral" ? "text-fg" : TONE[tone].text)}>{value}</div>
      )}
      {sub && <div className="mt-0.5 text-[11.5px] text-muted">{sub}</div>}
    </div>
  );
}

export const Skeleton = ({ className }: { className?: string }) => <div className={cn("skeleton", className)} />;

export function EmptyState({ icon: Icon = CircleDashed, title, children, action }: { icon?: LucideIcon; title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center px-6 py-10 text-center">
      <div className="mb-3 grid size-9 place-items-center rounded-lg border border-line bg-raised"><Icon className="size-4 text-dim" /></div>
      <div className="text-[13px] font-medium text-fg">{title}</div>
      {children && <div className="mt-1 max-w-md text-[12px] text-muted">{children}</div>}
      {action && <div className="mt-3">{action}</div>}
    </div>
  );
}

export function ErrorState({ title = "Could not load data", error }: { title?: string; error: unknown }) {
  const msg = error instanceof Error ? error.message : String(error);
  return (
    <div className="flex items-start gap-3 rounded-card border border-crit/25 bg-crit/[0.06] p-3.5">
      <AlertTriangle className="mt-0.5 size-4 shrink-0 text-crit" />
      <div>
        <div className="text-[13px] font-medium text-fg">{title}</div>
        <div className="mt-0.5 text-[12px] text-muted">{msg}</div>
        <div className="mt-1 text-[11.5px] text-dim">Nothing is shown in place of this data — an unavailable source is not evidence that the system is fine.</div>
      </div>
    </div>
  );
}

/** Honest placeholder for functionality scheduled in a later phase. Never fakes content. */
export function PhaseGate({ phase, title, children, provides }: { phase: number; title: string; children?: ReactNode; provides?: string[] }) {
  return (
    <div className="rounded-card border border-dashed border-line-strong bg-surface/60 p-5">
      <div className="flex items-center gap-2">
        <Hammer className="size-3.5 text-dim" />
        <span className="eyebrow">Not implemented yet · Phase {phase}</span>
      </div>
      <h3 className="mt-2 text-[14px] font-semibold text-fg">{title}</h3>
      {children && <p className="mt-1 max-w-2xl text-[12.5px] text-muted">{children}</p>}
      {provides && (
        <ul className="mt-3 grid gap-x-6 gap-y-1 text-[12px] text-muted sm:grid-cols-2">
          {provides.map((p) => (
            <li key={p} className="flex gap-2"><span className="mt-[7px] size-1 shrink-0 rounded-full bg-line-strong" />{p}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

export const Mono = ({ children, className }: { children: ReactNode; className?: string }) => <span className={cn("font-mono text-[11.5px]", className)}>{children}</span>;
