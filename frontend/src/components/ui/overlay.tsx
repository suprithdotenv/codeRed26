"use client";
import { X } from "lucide-react";
import { useEffect, useRef, type ReactNode } from "react";
import { cn } from "@/lib/utils";

function useEscape(onClose: () => void) {
  useEffect(() => {
    const h = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [onClose]);
}

/** Keeps keyboard focus inside the overlay and returns it to the opener on close. */
function useFocusTrap(ref: React.RefObject<HTMLElement | null>) {
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    const el = ref.current;
    const sel = 'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Tab" || !el) return;
      const items = Array.from(el.querySelectorAll<HTMLElement>(sel));
      if (!items.length) return;
      const first = items[0], last = items[items.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    };
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("keydown", onKey); opener?.focus?.(); };
  }, [ref]);
}

export function Modal({ title, onClose, children, footer, tone = "neutral", width = "max-w-md" }: {
  title: ReactNode; onClose: () => void; children: ReactNode; footer?: ReactNode; tone?: "neutral" | "danger"; width?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEscape(onClose);
  useFocusTrap(ref);
  return (
    <div className="fixed inset-0 z-50 grid place-items-center overflow-y-auto bg-fg/40 p-4 backdrop-blur-[2px]" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={ref} role="dialog" aria-modal="true" aria-labelledby="modal-title" className={cn("sheet-in w-full rounded-xl border bg-surface p-6 shadow-lift", width, tone === "danger" ? "border-crit/30" : "border-line")}>
        <div className="mb-4 flex items-start justify-between gap-4">
          <h2 id="modal-title" className="t-h2 text-[18px]">{title}</h2>
          <button onClick={onClose} aria-label="Close" className="-m-1 rounded p-1 text-dim hover:text-fg"><X className="size-4" /></button>
        </div>
        {children}
        {footer && <div className="mt-6 flex justify-end gap-2">{footer}</div>}
      </div>
    </div>
  );
}

export function Drawer({ title, onClose, children }: { title: ReactNode; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEscape(onClose);
  useFocusTrap(ref);
  return (
    <div className="fixed inset-0 z-40 bg-fg/30 backdrop-blur-[1px] lg:bg-transparent lg:backdrop-blur-none" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <aside ref={ref} role="dialog" aria-modal="true" aria-label={typeof title === "string" ? title : "Details"}
        className="drawer-in absolute inset-y-0 right-0 flex w-full max-w-[420px] flex-col border-l border-line bg-surface shadow-lift">
        <div className="flex items-center justify-between border-b border-line px-5 py-3.5">
          <h2 className="t-h2">{title}</h2>
          <button onClick={onClose} aria-label="Close" className="rounded p-1 text-dim hover:text-fg"><X className="size-4" /></button>
        </div>
        <div className="flex-1 overflow-y-auto px-5 py-5">{children}</div>
      </aside>
    </div>
  );
}
