"use client";
import Link from "next/link";
import { useId, useState, type ComponentType } from "react";
import {
  Activity, AudioWaveform, Box, ChevronDown, ChevronRight, ClipboardCheck, FileSearch, FlaskConical, Gauge, LayoutGrid, Network,
  PanelLeftClose, PanelLeftOpen, Search, Server, Settings, ShieldAlert, X,
} from "lucide-react";
import { GeminiSparkle } from "@/components/ui/icons";
import { cn } from "@/lib/utils";
import { openSearch } from "./SearchPalette";

type Icon = ComponentType<{ className?: string; strokeWidth?: number }>;
type Item = { href: string; label: string; icon: Icon };
type Category = { id: "observe" | "investigate" | "system"; label: string; icon: Icon; items: Item[]; also?: string[] };

/** The four categories and their pages. Every href is an existing route; nothing here adds or renames a page.
 *  With the top bars gone the sidebar is the only navigation, so Overview (/) and System health (/system), which
 *  were reached from those bars, are listed here too. */
export const CATEGORIES: Category[] = [
  { id: "observe", label: "Observe", icon: LayoutGrid, items: [
    { href: "/", label: "Overview", icon: LayoutGrid }, { href: "/services", label: "Services", icon: Box },
    { href: "/monitoring", label: "Monitoring", icon: AudioWaveform }, { href: "/telemetry", label: "Telemetry", icon: Activity }] },
  { id: "investigate", label: "Investigate", icon: GeminiSparkle, items: [
    { href: "/incidents", label: "Incidents", icon: ShieldAlert }, { href: "/investigations", label: "Investigations", icon: GeminiSparkle },
    { href: "/evidence", label: "Evidence", icon: FileSearch }] },
  // Settings is the fixed item at the bottom, so it is not repeated here. System health keeps /system reachable.
  { id: "system", label: "System", icon: Server, items: [
    { href: "/system", label: "System health", icon: Gauge }, { href: "/architecture", label: "Architecture", icon: Network },
    { href: "/evaluations", label: "Evaluation", icon: ClipboardCheck }] },
];
const SETTINGS: Item = { href: "/settings", label: "Settings", icon: Settings };
/** Fault experiments test TRACE itself. They are deliberately NOT one of the investigation categories above: they sit apart, with Settings, as their own workspace. */
const LAB: Item = { href: "/admin", label: "Experiments", icon: FlaskConical };

const matches = (path: string, href: string) => (href === "/" ? path === "/" : path === href || path.startsWith(href + "/"));
const categoryOf = (path: string) => CATEGORIES.find((c) => c.items.some((i) => matches(path, i.href)) || c.also?.some((h) => matches(path, h)))?.id ?? null;

export const SIDEBAR_WIDTH = { collapsed: 80, expanded: 248 } as const;

/** Three states: icons only (the default on every load), category names, and one category opened to its pages.
 *  At lg and up it is fixed beside the content. Below lg the same sidebar opens as a drawer (mobile), already expanded
 *  to the category of the current page, and closes when a page is chosen. */
export function Sidebar({ path, expanded: wide, onExpandedChange, mobile, onClose }: {
  path: string; expanded: boolean; onExpandedChange: (v: boolean) => void; mobile?: boolean; onClose?: () => void;
}) {
  const active = categoryOf(path);
  const expanded = mobile || wide;
  const [open, setOpen] = useState<Category["id"] | null>(mobile ? active : null);
  // Following a link elsewhere (the top strip, search, a card) moves the open category with the page, so the page you
  // are on is always visible in the sidebar. Done while rendering, the way React recommends for derived state.
  const [seenPath, setSeenPath] = useState(path);
  if (seenPath !== path) { setSeenPath(path); if (open && active && active !== open) setOpen(active); }
  const baseId = useId();

  const expandTo = (id: Category["id"] | null) => { onExpandedChange(true); setOpen(id); };
  const collapse = () => { if (mobile) { onClose?.(); return; } onExpandedChange(false); setOpen(null); };
  const picked = () => { if (mobile) onClose?.(); };

  return (
    <aside aria-label={mobile ? "Navigation" : "Sidebar"} data-state={expanded ? (open ? "category" : "names") : "icons"}
      role={mobile ? "dialog" : undefined} aria-modal={mobile || undefined}
      style={{ width: mobile ? undefined : expanded ? SIDEBAR_WIDTH.expanded : SIDEBAR_WIDTH.collapsed }}
      className={cn("fixed inset-y-0 left-0 flex-col bg-[#0B3F49] text-[#EAF4F5] shadow-[1px_0_0_rgba(255,255,255,0.05)] transition-[width] duration-300 ease-[cubic-bezier(.2,.8,.2,1)] motion-reduce:transition-none",
        mobile ? "drawer-in-left z-50 flex w-[284px] max-w-[86vw] shadow-lift lg:hidden" : "z-40 hidden lg:flex",
        // Collapsed, nothing can overflow and the icon tooltips must reach past the edge; expanded, clip during the width animation.
        expanded ? "overflow-hidden" : "overflow-visible")}>

      {/* header: the expand control when collapsed, the brand and the collapse control when expanded */}
      <div className={cn("flex h-16 shrink-0 items-center", expanded ? "justify-between px-4" : "justify-center")}>
        {expanded ? (
          <>
            <Link href="/" onClick={picked} className="flex min-w-0 items-center gap-2.5 rounded-xl outline-offset-2" aria-label="TRACE, Overview">
              <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-gradient-to-br from-[#2bc4b4] to-[#147D78] shadow-[inset_0_0_0_1px_rgba(255,255,255,0.18)]"><AudioWaveform className="size-5 text-white" strokeWidth={2.4} /></span>
              <span className="min-w-0 whitespace-nowrap leading-tight"><span className="block text-[17px] font-extrabold tracking-tight">TRACE</span><span className="block text-[11.5px] font-medium text-[#9BB9BF]">Incident Intelligence</span></span>
            </Link>
            <button type="button" onClick={collapse} aria-label={mobile ? "Close navigation" : "Collapse sidebar"} title={mobile ? "Close" : "Collapse sidebar"}
              className="grid size-9 shrink-0 place-items-center rounded-lg text-[#A8C5CB] transition-colors hover:bg-white/10 hover:text-white">{mobile ? <X className="size-[19px]" /> : <PanelLeftClose className="size-[19px]" strokeWidth={1.9} />}</button>
          </>
        ) : (
          <IconButton label="Expand sidebar" onClick={() => expandTo(null)}><PanelLeftOpen className="size-[21px]" strokeWidth={1.9} /></IconButton>
        )}
      </div>

      <nav aria-label="Sections" className={cn("flex-1 pb-3", expanded ? "overflow-y-auto overflow-x-hidden px-3" : "overflow-visible px-0")}>
        <ul className={cn("flex flex-col", expanded ? "gap-1" : "items-center gap-2 pt-1")}>
          {CATEGORIES.map((c) => {
            const on = active === c.id; const isOpen = expanded && open === c.id; const Icon = c.icon; const listId = `${baseId}-${c.id}`;
            if (!expanded) return (
              <li key={c.id}>
                <IconButton label={c.label} active={on} onClick={() => expandTo(c.id)}><Icon className="size-[21px]" strokeWidth={on ? 2.2 : 1.9} /></IconButton>
              </li>
            );
            return (
              <li key={c.id}>
                <button type="button" aria-expanded={isOpen} aria-controls={listId} onClick={() => setOpen(isOpen ? null : c.id)}
                  className={cn("group flex h-11 w-full items-center gap-3 rounded-xl px-3 text-left transition-colors",
                    on ? "text-[#EAF4F5]" : "text-[#9BB9BF] hover:bg-white/[0.06] hover:text-[#EAF4F5]", isOpen && "bg-white/[0.05]")}>
                  <Icon className={cn("size-[19px] shrink-0 transition-colors", on ? "text-[#72D8CB]" : "text-[#A8C5CB] group-hover:text-[#EAF4F5]")} strokeWidth={on ? 2.2 : 1.9} />
                  <span className="flex-1 whitespace-nowrap text-[12.5px] font-bold tracking-[0.12em]">{c.label.toUpperCase()}</span>
                  {isOpen ? <ChevronDown className="size-4 shrink-0 text-[#9BB9BF]" strokeWidth={2} aria-hidden /> : <ChevronRight className="size-4 shrink-0 text-[#9BB9BF] transition-transform group-hover:translate-x-0.5" strokeWidth={2} aria-hidden />}
                </button>
                {isOpen && (
                  <ul id={listId} className="sub-in mb-1 mt-1 space-y-0.5 pl-3">
                    {c.items.map((it) => <SubLink key={it.href} item={it} on={matches(path, it.href)} onPick={picked} />)}
                  </ul>
                )}
              </li>
            );
          })}
        </ul>
      </nav>

      {/* Settings, fixed at the bottom in both layouts */}
      <div className={cn("shrink-0 border-t border-white/[0.07] py-3", expanded ? "px-3" : "flex justify-center")}>
        {expanded ? <ul className="space-y-0.5">
          {mobile && <li><button type="button" onClick={() => { onClose?.(); openSearch(); }} className="flex h-10 w-full items-center gap-3 rounded-xl px-3 text-[14px] font-medium text-[#9BB9BF] hover:bg-white/[0.06] hover:text-[#EAF4F5]"><Search className="size-[18px] text-[#A8C5CB]" strokeWidth={1.9} />Search</button></li>}
          <li className="px-3 pb-1 pt-1 text-[10.5px] font-bold uppercase tracking-[0.14em] text-[#6f9199]">Test lab</li>
          <SubLink item={LAB} on={matches(path, LAB.href)} root onPick={picked} />
          <SubLink item={SETTINGS} on={matches(path, SETTINGS.href)} root onPick={picked} /></ul> : (
          <div className="flex flex-col items-center gap-2">
            <IconButton label="Experiments" href={LAB.href} active={matches(path, LAB.href)}><FlaskConical className="size-[21px]" strokeWidth={matches(path, LAB.href) ? 2.2 : 1.9} /></IconButton>
            <IconButton label="Settings" href={SETTINGS.href} active={matches(path, SETTINGS.href)}><Settings className="size-[21px]" strokeWidth={matches(path, SETTINGS.href) ? 2.2 : 1.9} /></IconButton>
          </div>
        )}
      </div>
    </aside>
  );
}

/** A collapsed-state icon with its tooltip. A button, or a link when it goes straight to a page. */
function IconButton({ label, active, onClick, href, children }: { label: string; active?: boolean; onClick?: () => void; href?: string; children: React.ReactNode }) {
  const cls = cn("group relative grid size-12 place-items-center rounded-xl transition-[background-color,color,box-shadow] duration-200",
    active ? "bg-[#245D66] text-[#72D8CB] shadow-[0_0_0_1px_rgba(114,216,203,0.28),0_0_18px_-4px_rgba(114,216,203,0.55)]" : "text-[#A8C5CB] hover:bg-white/[0.08] hover:text-[#EAF4F5]");
  const tip = <span role="tooltip" className="pointer-events-none absolute left-[calc(100%+22px)] top-1/2 z-50 -translate-y-1/2 whitespace-nowrap rounded-lg bg-[#072f37] px-2.5 py-1.5 text-[12.5px] font-semibold text-[#EAF4F5] opacity-0 shadow-lift transition-opacity duration-150 group-hover:opacity-100 group-focus-visible:opacity-100">{label}</span>;
  return href
    ? <Link href={href} aria-label={label} aria-current={active ? "page" : undefined} className={cls}>{children}{tip}</Link>
    : <button type="button" aria-label={label} onClick={onClick} className={cls}>{children}{tip}</button>;
}

function SubLink({ item, on, root, onPick }: { item: Item; on: boolean; root?: boolean; onPick?: () => void }) {
  const Icon = item.icon;
  return (
    <li className="list-none">
      <Link href={item.href} onClick={onPick} aria-current={on ? "page" : undefined}
        className={cn("group relative flex h-10 items-center gap-3 rounded-xl text-[14px] transition-[background-color,color,box-shadow] duration-200",
          root ? "px-3" : "pl-4 pr-3",
          on ? "bg-[#245D66] font-semibold text-[#EAF4F5] shadow-[0_0_0_1px_rgba(114,216,203,0.22),0_0_16px_-6px_rgba(114,216,203,0.6)]" : "font-medium text-[#9BB9BF] hover:bg-white/[0.06] hover:text-[#EAF4F5]")}>
        {on && !root && <span aria-hidden className="absolute left-1 top-1/2 h-5 w-[3px] -translate-y-1/2 rounded-full bg-[#72D8CB]" />}
        <Icon className={cn("size-[18px] shrink-0", on ? "text-[#72D8CB]" : "text-[#A8C5CB] group-hover:text-[#EAF4F5]")} strokeWidth={on ? 2.2 : 1.9} />
        <span className="whitespace-nowrap">{item.label}</span>
      </Link>
    </li>
  );
}
