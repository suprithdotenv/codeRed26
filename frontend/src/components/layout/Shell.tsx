"use client";
import { usePathname } from "next/navigation";
import { useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { AudioWaveform, Menu } from "lucide-react";
import { cn } from "@/lib/utils";
import { SearchPalette } from "./SearchPalette";
import { Sidebar, SIDEBAR_WIDTH } from "./Sidebar";

export function Logo({ className }: { className?: string }) {
  return (
    <span className={cn("flex items-center gap-2.5", className)}>
      <span className="grid size-9 place-items-center rounded-xl bg-gradient-to-br from-[#2bc4b4] to-[#14857f] shadow-[inset_0_0_0_1px_rgba(255,255,255,0.18)]"><AudioWaveform className="size-5 text-white" strokeWidth={2.4} /></span>
      <span className="text-[19px] font-extrabold tracking-tight text-white">TRACE</span>
    </span>
  );
}

/** The investigation workspace and the Live Telemetry explorer use the dark theme; everything else keeps the light teal one. */
const isGemini = (path: string) => ["/investigations", "/telemetry"].some((p) => path === p || path.startsWith(p + "/"));

/** The application frame: the left sidebar is the only navigation (there is no top bar). Below lg the same sidebar opens
 *  as a drawer from a small floating menu button. Search is a palette on Ctrl+K or "/". */
export function Shell({ children }: { children: ReactNode }) {
  const path = usePathname();
  const [drawer, setDrawer] = useState(false);
  // The sidebar always starts as icons only; expanding it is a per-visit choice.
  const [wide, setWide] = useState(false);
  const hydrated = useHydrated();
  const gemini = isGemini(path);
  useEffect(() => { const h = (e: KeyboardEvent) => e.key === "Escape" && setDrawer(false); window.addEventListener("keydown", h); return () => window.removeEventListener("keydown", h); }, []);

  return (
    // --sb is the sidebar's width at lg and up; the content is offset by it, so it follows the sidebar's width.
    <div className={cn("min-h-screen lg:pl-[var(--sb)] lg:transition-[padding] lg:duration-300 lg:ease-[cubic-bezier(.2,.8,.2,1)] motion-reduce:transition-none", gemini && "gemini gemini-canvas")}
      style={{ ["--sb" as string]: `${wide ? SIDEBAR_WIDTH.expanded : SIDEBAR_WIDTH.collapsed}px` }}>
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-[60] focus:rounded-lg focus:bg-surface focus:px-3 focus:py-2">Skip to content</a>
      <button type="button" aria-label="Open navigation" onClick={() => setDrawer(true)}
        className="fixed left-3 top-3 z-30 grid size-11 place-items-center rounded-xl bg-[#0B3F49] text-white shadow-lift hover:bg-[#245D66] lg:hidden"><Menu className="size-5" /></button>
      {drawer && (
        <div className="fixed inset-0 z-50 bg-nav/40 lg:hidden" onMouseDown={(e) => e.target === e.currentTarget && setDrawer(false)}>
          <Sidebar mobile path={path} expanded onExpandedChange={() => {}} onClose={() => setDrawer(false)} />
        </div>
      )}
      <div className="mx-auto max-w-[1560px] px-3 pb-6 pt-[68px] sm:px-4 lg:px-6 lg:pt-6">
        <main id="main" className="min-w-0">
          {hydrated ? <div key={path} className="route-in">{children}</div> : <PagePlaceholder />}
        </main>
      </div>
      <Sidebar path={path} expanded={wide} onExpandedChange={setWide} />
      <SearchPalette />
    </div>
  );
}

const noop = () => () => {};
/** False on the server and during hydration, true afterwards. Pages read the shared query cache, which can fill while
 *  page content is still waiting to hydrate; rendering pages only after hydration keeps the server HTML and the first
 *  client render identical, so React never reports a mismatch. */
function useHydrated() { return useSyncExternalStore(noop, () => true, () => false); }

function PagePlaceholder() {
  return (
    <div aria-busy="true" aria-label="Loading" className="space-y-4">
      <div className="skeleton h-9 w-64" /><div className="skeleton h-5 w-[min(560px,100%)]" />
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">{[0, 1, 2, 3].map((i) => <div key={i} className="skeleton h-24 rounded-card" />)}</div>
      <div className="skeleton h-72 rounded-card" />
    </div>
  );
}
