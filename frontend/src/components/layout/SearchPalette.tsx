"use client";
import { useEffect, useState } from "react";
import { GlobalSearch } from "./GlobalSearch";

/** Global search from anywhere, now that there is no top bar: Ctrl+K (Cmd+K) or "/" opens it, Esc or a choice closes it.
 *  The search itself is the existing GlobalSearch, unchanged in what it finds. */
export function SearchPalette() {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      const typing = !!t && (t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement || t.isContentEditable);
      if ((e.key.toLowerCase() === "k" && (e.ctrlKey || e.metaKey)) || (e.key === "/" && !typing)) { e.preventDefault(); setOpen(true); }
      if (e.key === "Escape") setOpen(false);
    };
    const ext = () => setOpen(true);
    window.addEventListener("keydown", h); window.addEventListener("trace:search", ext);
    return () => { window.removeEventListener("keydown", h); window.removeEventListener("trace:search", ext); };
  }, []);
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-[70] grid place-items-start bg-nav/30 px-4 pt-[12vh] backdrop-blur-[2px]" onMouseDown={(e) => e.target === e.currentTarget && setOpen(false)}>
      <div role="dialog" aria-modal="true" aria-label="Search" className="sheet-in mx-auto w-full max-w-[640px] rounded-2xl border border-line bg-surface p-2 shadow-lift">
        <GlobalSearch autoFocus onDone={() => setOpen(false)} className="[&_input]:h-12 [&_input]:text-[15px]" />
        <p className="px-3 pb-1 pt-2 text-[12px] text-dim">Services, incidents and, with an incident open, its evidence. Enter opens the highlighted result; Esc closes.</p>
      </div>
    </div>
  );
}

/** Opens the palette from a button. */
export const openSearch = () => window.dispatchEvent(new Event("trace:search"));
