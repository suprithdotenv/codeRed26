"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import { AudioWaveform, Bell, Box, FlaskConical, Home, Menu, Server, Settings, ShieldAlert, SearchCheck, X, type LucideIcon } from "lucide-react";
import { Area, AreaChart, ResponsiveContainer, YAxis } from "recharts";
import { cn } from "@/lib/utils";
import { useIncidents, useOverview, useTimeseries } from "@/lib/hooks";
import { bySeverityThenRecent, isActive } from "@/lib/incident";
import { GlobalSearch } from "./GlobalSearch";

type Page = { href: string; label: string };
const AREAS: { href: string; label: string; icon: LucideIcon; pages: Page[] }[] = [
  { href: "/", label: "Command Center", icon: Home, pages: [] },
  { href: "/incidents", label: "Incidents", icon: ShieldAlert, pages: [] },
  { href: "/investigations", label: "Investigation", icon: SearchCheck, pages: [{ href: "/investigations", label: "Investigations" }, { href: "/evidence", label: "Evidence" }] },
  { href: "/services", label: "Services", icon: Box, pages: [] },
  { href: "/admin", label: "Experiments", icon: FlaskConical, pages: [{ href: "/admin", label: "Control center" }] },
  { href: "/settings", label: "System", icon: Settings, pages: [{ href: "/settings", label: "Settings" }, { href: "/monitoring", label: "Monitoring" }, { href: "/architecture", label: "Architecture" }, { href: "/evaluations", label: "Evaluation" }] },
];
const here = (path: string, href: string) => (href === "/" ? path === "/" || path === "/overview" : path === href || path.startsWith(href + "/"));
const inArea = (path: string, a: (typeof AREAS)[number]) => here(path, a.href) || a.pages.some((p) => here(path, p.href));

export function Logo({ className }: { className?: string }) {
  return <span className={cn("flex items-center gap-2", className)}><AudioWaveform className="size-7 text-accent" strokeWidth={2.4} /><span className="text-[22px] font-extrabold tracking-tight text-fg">TRACE</span></span>;
}

function Nav({ path, onNavigate }: { path: string; onNavigate?: () => void }) {
  return (
    <nav aria-label="Primary" className="space-y-1">
      {AREAS.map((a) => {
        const active = inArea(path, a); const Icon = a.icon;
        return (
          <div key={a.label}>
            <Link href={a.href} aria-label={a.label} aria-current={active ? "page" : undefined} onClick={onNavigate}
              className={cn("flex h-11 items-center gap-3 rounded-xl px-3.5 text-[14.5px] font-medium transition-colors", active ? "bg-accent-soft text-accent-strong" : "text-muted hover:bg-tint hover:text-fg")}>
              <Icon className="size-[19px]" strokeWidth={active ? 2.2 : 1.9} />{a.label}</Link>
            {active && a.pages.length > 1 && (
              <ul className="ml-[26px] mt-1 space-y-0.5 border-l border-line pl-3">{a.pages.map((pg) => (
                <li key={pg.href}><Link href={pg.href} onClick={onNavigate} aria-current={here(path, pg.href) ? "page" : undefined}
                  className={cn("block rounded-lg px-2.5 py-1.5 text-[13.5px]", here(path, pg.href) ? "font-semibold text-accent-strong" : "text-muted hover:text-fg")}>{pg.label}</Link></li>))}</ul>
            )}
          </div>
        );
      })}
    </nav>
  );
}

/** Live state of the telemetry sources and the monitoring worker, as the API reports it. */
function useSystem() {
  const { data, isError } = useOverview();
  const up = data?.sources.filter((s) => s.state === "OK").length ?? 0;
  const total = data?.sources.length ?? 4;
  const state: "ok" | "warn" | "crit" | "wait" = isError ? "crit" : !data ? "wait" : up === total && data.worker.state === "running" ? "ok" : up === 0 ? "crit" : "warn";
  const title = isError ? "Backend unreachable" : !data ? "Connecting" : state === "ok" ? "Telemetry healthy" : up === total ? `Worker ${data.worker.state.replace("_", " ")}` : `${up} of ${total} sources connected`;
  const sub = isError ? "No data" : !data ? " " : up === total ? "All sources connected" : "Some telemetry is missing";
  return { data, state, title, sub };
}
const DOTC = { ok: "bg-ok", warn: "bg-warn", crit: "bg-crit", wait: "bg-line-strong" } as const;

function SystemCard() {
  const sys = useSystem(); const ts = useTimeseries("throughput", 60);
  const pts = ts.data?.points ?? [];
  return (
    <Link href="/settings" className="card block p-4 hover:border-line-strong">
      <div className="flex items-center gap-2 text-[14px] font-semibold"><span className={cn("size-2.5 rounded-full", DOTC[sys.state])} />{sys.title}</div>
      <div className="mt-0.5 pl-[18px] text-[12.5px] text-dim">{sys.sub}</div>
      {pts.length > 1 && <div className="mt-2 h-9" aria-hidden><ResponsiveContainer width="100%" height="100%"><AreaChart data={pts} margin={{ top: 2, right: 0, bottom: 0, left: 0 }}><YAxis hide domain={["dataMin", "dataMax"]} /><Area type="monotone" dataKey="v" stroke="#6d5ff0" strokeWidth={1.6} fill="#6d5ff0" fillOpacity={0.12} isAnimationActive={false} /></AreaChart></ResponsiveContainer></div>}
      {sys.data && <div className="mt-2 text-[12px] text-dim">Last updated<br /><span className="num text-muted">{new Date(sys.data.generated_at).toISOString().slice(0, 10)} · {new Date(sys.data.generated_at).toISOString().slice(11, 19)}Z</span></div>}
    </Link>
  );
}

function TopBar({ onMenu }: { onMenu: () => void }) {
  const sys = useSystem(); const incidents = useIncidents();
  const active = (incidents.data?.items ?? []).filter(isActive).sort(bySeverityThenRecent);
  return (
    <header className="sticky top-0 z-30 flex h-[60px] items-center gap-3 border-b border-line bg-surface/90 px-4 backdrop-blur lg:px-6">
      <button className="btn btn-quiet lg:hidden" aria-label="Open navigation" onClick={onMenu}><Menu className="size-5" /></button>
      <Link href="/" className="lg:hidden"><Logo /></Link>
      <GlobalSearch className="hidden min-w-0 max-w-[880px] flex-1 sm:block" />
      <div className="ml-auto flex items-center gap-1.5 sm:gap-2.5">
        {sys.data && <span className="hidden items-center gap-2 rounded-xl border border-line bg-surface px-3 py-2 text-[13px] font-medium text-muted xl:flex" title="The cluster TRACE is observing"><Server className="size-4 text-dim" />{sys.data.environment}<span className="text-dim">·</span>{sys.data.application}</span>}
        <span className="hidden items-center gap-1.5 rounded-xl px-2 text-[13px] font-medium text-muted md:flex" title={sys.title}><span className={cn("size-2 rounded-full", DOTC[sys.state], sys.state === "ok" && "pulse text-ok")} />{sys.state === "ok" ? "Live" : sys.state === "wait" ? "Connecting" : sys.state === "crit" ? "Offline" : "Partial"}</span>
        <Link href="/incidents" aria-label={`Incidents, ${active.length} active`} className="relative grid size-10 place-items-center rounded-xl text-muted hover:bg-tint hover:text-fg">
          <Bell className="size-[19px]" />{active.length > 0 && <span className="absolute right-1 top-1 grid min-w-[17px] place-items-center rounded-full bg-crit px-1 text-[10.5px] font-bold leading-[17px] text-white">{active.length}</span>}</Link>
        <Link href={active[0] ? `/incidents/${active[0].id}?tab=investigation` : "/investigations"} className="btn btn-primary h-10 rounded-xl px-3 font-semibold sm:px-4">New Investigation</Link>
      </div>
    </header>
  );
}

export function Shell({ children }: { children: ReactNode }) {
  const path = usePathname();
  const [open, setOpen] = useState(false);
  useEffect(() => { const h = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false); window.addEventListener("keydown", h); return () => window.removeEventListener("keydown", h); }, []);
  const home = path === "/";

  return (
    <div className="min-h-screen lg:flex">
      <aside className="sticky top-0 z-40 hidden h-screen w-[220px] shrink-0 flex-col border-r border-line bg-[#f8f6fe] lg:flex">
        <Link href="/" aria-label="TRACE, Command Center" className="flex h-[60px] items-center px-6"><Logo /></Link>
        <div className="flex-1 overflow-y-auto px-3.5 py-3"><Nav path={path} /></div>
        <div className="p-3.5"><SystemCard /></div>
      </aside>

      {open && (
        <div className="fixed inset-0 z-50 bg-fg/30 lg:hidden" onMouseDown={(e) => e.target === e.currentTarget && setOpen(false)}>
          <div className="drawer-in flex h-full w-[272px] flex-col bg-[#f8f6fe] shadow-lift">
            <div className="flex h-[60px] items-center justify-between px-5"><Logo />
              <button className="btn btn-quiet" aria-label="Close navigation" onClick={() => setOpen(false)}><X className="size-5" /></button></div>
            <div className="px-3.5 pb-2 sm:hidden"><GlobalSearch /></div>
            <div className="flex-1 overflow-y-auto px-3.5 py-2"><Nav path={path} onNavigate={() => setOpen(false)} /></div>
            <div className="p-3.5"><SystemCard /></div>
          </div>
        </div>
      )}

      <div className="flex min-w-0 flex-1 flex-col">
        <TopBar onMenu={() => setOpen(true)} />
        <main id="main" className="min-w-0 flex-1">
          {home ? children : <div key={path} className="route-in mx-auto w-full max-w-[1180px] px-5 py-8 sm:px-8 lg:px-12 lg:py-10">{children}</div>}
        </main>
      </div>
    </div>
  );
}
