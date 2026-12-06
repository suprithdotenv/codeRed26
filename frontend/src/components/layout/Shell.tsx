"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import { Activity, FileSearch, FlaskConical, GitBranch, LayoutDashboard, Menu, Network, Settings, ShieldAlert, SlidersHorizontal, Sparkles, X, type LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { Dot, type Tone } from "@/components/ui/primitives";
import { useOverview } from "@/lib/hooks";

const GROUPS: { label: string; items: { href: string; label: string; icon: LucideIcon }[] }[] = [
  { label: "Observe", items: [
    { href: "/overview", label: "Overview", icon: LayoutDashboard },
    { href: "/services", label: "Services", icon: Network },
    { href: "/monitoring", label: "Monitoring", icon: Activity },
  ] },
  { label: "Respond", items: [
    { href: "/incidents", label: "Incidents", icon: ShieldAlert },
    { href: "/investigations", label: "Investigations", icon: Sparkles },
    { href: "/evidence", label: "Evidence", icon: FileSearch },
  ] },
  { label: "Test", items: [{ href: "/admin", label: "Control center", icon: SlidersHorizontal }] },
  { label: "System", items: [
    { href: "/architecture", label: "Architecture", icon: GitBranch },
    { href: "/evaluations", label: "Evaluation", icon: FlaskConical },
    { href: "/settings", label: "Settings", icon: Settings },
  ] },
];

/** A line with three nodes: the thread TRACE follows from symptom to cause. */
function Mark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 28 28" className={className} aria-hidden>
      <path d="M4 20 L12 9 L24 14" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" opacity="0.5" />
      <circle cx="4" cy="20" r="3.2" fill="currentColor" /><circle cx="12" cy="9" r="3.2" fill="currentColor" /><circle cx="24" cy="14" r="3.2" fill="#4a3fd1" />
    </svg>
  );
}

function Nav({ path, onNavigate }: { path: string; onNavigate?: () => void }) {
  return (
    <nav aria-label="Primary" className="flex-1 space-y-6 overflow-y-auto px-3 py-2">
      {GROUPS.map((g) => (
        <div key={g.label}>
          <div className="px-2.5 pb-1.5 text-[12px] font-medium text-dim">{g.label}</div>
          <ul className="space-y-0.5">
            {g.items.map(({ href, label, icon: Icon }) => {
              const active = path === href || path.startsWith(href + "/");
              return (
                <li key={href}>
                  <Link href={href} onClick={onNavigate} aria-current={active ? "page" : undefined}
                    className={cn("flex h-9 items-center gap-2.5 rounded-lg px-2.5 text-[14px] transition-colors", active ? "bg-surface font-medium text-fg shadow-[0_1px_2px_rgba(27,26,33,0.08)]" : "text-muted hover:bg-tint hover:text-fg")}>
                    <Icon className={cn("size-[16px]", active ? "text-accent" : "text-dim")} strokeWidth={1.9} />{label}
                  </Link>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </nav>
  );
}

function SystemLine() {
  const { data, isError } = useOverview();
  const up = data?.sources.filter((s) => s.state === "OK").length ?? 0;
  const total = data?.sources.length ?? 4;
  const tone: Tone = isError ? "crit" : !data ? "neutral" : up === total ? "ok" : up === 0 ? "crit" : "warn";
  const text = isError ? "Backend unreachable" : !data ? "Connecting" : up === total ? "All telemetry connected" : `${up} of ${total} sources connected`;
  return (
    <Link href="/settings" className="mx-3 mb-3 block rounded-lg px-2.5 py-2 hover:bg-tint">
      <div className="flex items-center gap-2 text-[13px] text-muted"><Dot tone={tone} />{text}</div>
      {data && <div className="mt-0.5 pl-4 text-[12px] text-dim">{data.application}, {data.environment}</div>}
    </Link>
  );
}

export function Shell({ children }: { children: ReactNode }) {
  const path = usePathname();
  const [open, setOpen] = useState(false);
  useEffect(() => { const h = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false); window.addEventListener("keydown", h); return () => window.removeEventListener("keydown", h); }, []);

  return (
    <div className="min-h-screen lg:flex">
      <aside className="sticky top-0 hidden h-screen w-[220px] shrink-0 flex-col border-r border-line lg:flex">
        <Link href="/overview" className="flex h-16 items-center gap-2.5 px-5"><Mark className="size-6 text-fg" /><span className="font-display text-[19px] font-semibold tracking-tight">TRACE</span></Link>
        <Nav path={path} />
        <SystemLine />
      </aside>

      <div className="sticky top-0 z-30 flex h-14 items-center justify-between border-b border-line bg-bg/95 px-4 backdrop-blur lg:hidden">
        <Link href="/overview" className="flex items-center gap-2"><Mark className="size-6 text-fg" /><span className="font-display text-[18px] font-semibold tracking-tight">TRACE</span></Link>
        <button className="btn btn-quiet" aria-label="Open navigation" aria-expanded={open} onClick={() => setOpen(true)}><Menu className="size-5" /></button>
      </div>
      {open && (
        <div className="fixed inset-0 z-40 bg-fg/30 lg:hidden" onMouseDown={(e) => e.target === e.currentTarget && setOpen(false)}>
          <div className="drawer-in flex h-full w-[260px] flex-col bg-bg shadow-lift">
            <div className="flex h-14 items-center justify-between px-4"><span className="font-display text-[18px] font-semibold">TRACE</span>
              <button className="btn btn-quiet" aria-label="Close navigation" onClick={() => setOpen(false)}><X className="size-5" /></button></div>
            <Nav path={path} onNavigate={() => setOpen(false)} />
            <SystemLine />
          </div>
        </div>
      )}

      <main id="main" className="min-w-0 flex-1">
        <div key={path} className="route-in mx-auto w-full max-w-[1180px] px-5 py-8 sm:px-8 lg:px-12 lg:py-11">{children}</div>
      </main>
    </div>
  );
}
