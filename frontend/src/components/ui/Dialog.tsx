"use client";
import { X } from "lucide-react";
import { useEffect, useRef, type ReactNode } from "react";

/** A modal built on the native <dialog>: focus is trapped, Esc closes it, and the page behind is inert. */
export function Dialog({ open, onClose, title, children, testId, wide }: { open: boolean; onClose: () => void; title: string; children: ReactNode; testId?: string; wide?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog ref={ref} onClose={onClose} onCancel={onClose} data-testid={testId} aria-label={title}
      onClick={(e) => { if (e.target === ref.current) onClose(); }}
      className={`m-auto w-[calc(100%-2rem)] rounded-xl border border-line bg-surface p-0 text-fg shadow-xl backdrop:bg-black/40 ${wide ? "max-w-2xl" : "max-w-lg"}`}>
      {open && (
        <div className="p-5">
          <div className="flex items-start justify-between gap-4"><h2 className="text-[16px] font-semibold">{title}</h2>
            <button type="button" className="rounded p-1 text-dim hover:bg-tint" onClick={onClose} aria-label="Close dialog"><X className="size-4" /></button></div>
          <div className="mt-3">{children}</div>
        </div>
      )}
    </dialog>
  );
}
