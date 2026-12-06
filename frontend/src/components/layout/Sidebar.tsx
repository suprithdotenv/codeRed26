"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Activity, Boxes, FileSearch, FlaskConical, GitBranch, LayoutDashboard, Network, Settings, ShieldAlert, SlidersHorizontal, Sparkles, type LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { Dot, type Tone } from "@/components/ui/primitives";
import { useOverview } from "@/lib/hooks";

const NAV: { href: string; label: string; icon: LucideIcon }[] = [
  { href: "/overview", label: "Overview", icon: LayoutDashboard },
  { href: "/services", label: "Services", icon: Network },
  { href: "/monitoring", label: "Monitoring", icon: Activity },
  { href: "/incidents", label: "Incidents", icon: ShieldAlert },
  { href: "/investigations", label: "Investigations", icon: Sparkles },
  { href: "/evidence", label: "Evidence", icon: FileSearch },
  { href: "/evaluations", label: "Evaluations", icon: FlaskConical },
  { href: "/admin", label: "Admin", icon: SlidersHorizontal },
  { href: "/architecture", label: "Architecture", icon: GitBranch },
  { href: "/settings", label: "Settings", icon: Settings },
];

export function Sidebar() {
  const path = usePathname();
  const { data, isError } = useOverview();
  const okSources = data?.sources.filter((s) => s.state === "OK").length ?? 0;
  const total = data?.sources.length ?? 4;
  const tone: Tone = isError ? "crit" : !data ? "neutral" : okSources === total ? "ok" : okSources === 0 ? "crit" : "warn";
  const label = isError ? "Backend unreachable" : !data ? "Connecting…" : `${okSources}/${total} telemetry sources up`;

  return (
    <aside className="sticky top-0 flex h-screen w-[218px] shrink-0 flex-col border-r border-line bg-surface">
      <div className="flex h-14 items-center gap-2.5 border-b border-line px-4">
        <div className="grid size-7 place-items-center rounded-md bg-gradient-to-br from-ai to-info"><Boxes className="size-4 text-bg" strokeWidth={2.4} /></div>
        <div className="leading-tight">
          <div className="text-[14px] font-semibold tracking-tight">TRACE</div>
          <div className="text-[10px] text-dim">Incident investigation</div>
        </div>
      </div>

      <div className="border-b border-line px-4 py-3">
        <div className="eyebrow">Environment</div>
        <div className="mt-1 flex items-center gap-2 text-[12.5px]">
          <span className="rounded bg-info/10 px-1.5 py-0.5 font-mono text-[11px] text-info ring-1 ring-inset ring-info/25">{data?.environment ?? "—"}</span>
        </div>
        <div className="mt-1 truncate text-[11px] text-dim">{data?.application ?? ""}</div>
      </div>

      <nav className="flex-1 space-y-0.5 overflow-y-auto p-2">
        {NAV.map(({ href, label, icon: Icon }) => {
          const active = path === href || path.startsWith(href + "/");
          return (
            <Link key={href} href={href}
              className={cn("group relative flex h-8 items-center gap-2.5 rounded-md px-2.5 text-[12.5px] font-medium transition-colors",
                active ? "bg-raised text-fg" : "text-muted hover:bg-raised/60 hover:text-fg")}>
              {active && <span className="absolute -left-2 top-1.5 h-5 w-[3px] rounded-r bg-info" />}
              <Icon className={cn("size-[15px]", active ? "text-info" : "text-dim group-hover:text-muted")} strokeWidth={2} />
              {label}
            </Link>
          );
        })}
      </nav>

      <div className="space-y-2.5 border-t border-line p-3">
        <div className="flex items-center gap-2 text-[11.5px] text-muted"><Dot tone={tone} pulse={tone === "crit"} />{label}</div>
        <div className="flex items-center gap-2.5 rounded-md border border-line bg-bg/40 p-2">
          <div className="grid size-7 place-items-center rounded-full bg-raised text-[11px] font-semibold text-muted">ON</div>
          <div className="min-w-0 leading-tight">
            <div className="truncate text-[12px] font-medium">On-call engineer</div>
            <div className="truncate text-[10.5px] text-dim">Auth not configured</div>
          </div>
        </div>
      </div>
    </aside>
  );
}
