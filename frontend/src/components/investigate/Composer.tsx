"use client";
import { ArrowUp, Check, ChevronDown, Loader2, ShieldAlert } from "lucide-react";
import { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from "react";
import type { IncidentSummary } from "@/lib/types";
import { cn } from "@/lib/utils";

const SEV_DOT: Record<string, string> = { critical: "bg-[#EA4335]", high: "bg-[#F9AB00]", medium: "bg-[#60A5FA]", low: "bg-[#A1A1AA]" };

/** Associates the conversation with an incident (ID, title, severity), or with none. Options are the API's incidents. */
export function IncidentSelector({ incidents, value, onChange, attention }: { incidents: IncidentSummary[]; value: string | null; onChange: (id: string | null) => void; attention?: boolean }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const cur = incidents.find((i) => i.id === value);
  useEffect(() => {
    if (!open) return;
    const h = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const k = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", h); document.addEventListener("keydown", k);
    return () => { document.removeEventListener("mousedown", h); document.removeEventListener("keydown", k); };
  }, [open]);
  const pick = (id: string | null) => { onChange(id); setOpen(false); };
  return (
    <div ref={ref} className="relative min-w-0">
      <button type="button" onClick={() => setOpen(!open)} aria-haspopup="listbox" aria-expanded={open} aria-label={`Incident context: ${cur ? `${cur.id} ${cur.title}` : "none"}`}
        className={cn("flex h-9 max-w-[260px] items-center gap-2 rounded-full border px-3 text-[13px] transition-colors hover:bg-[#303134] sm:max-w-[340px]",
          attention ? "border-[#A8C7FA] text-fg" : "border-[#35363A] text-muted")}>
        {cur ? <span className={cn("size-2 shrink-0 rounded-full", SEV_DOT[cur.severity])} /> : <ShieldAlert className="size-3.5 shrink-0" />}
        <span className="truncate">{cur ? <><span className="id mr-1.5">{cur.id}</span>{cur.title}</> : "Choose an incident"}</span>
        <ChevronDown className="size-3.5 shrink-0" />
      </button>
      {open && (
        <ul role="listbox" aria-label="Incidents" className="absolute bottom-full left-0 z-30 mb-2 max-h-72 w-[min(420px,calc(100vw-48px))] overflow-y-auto rounded-2xl border border-[#35363A] bg-[#1E1F20] p-1.5 shadow-lift">
          <li role="option" aria-selected={!value}>
            <button type="button" onClick={() => pick(null)} className="flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left text-[13.5px] hover:bg-[#303134]">
              <span className="flex-1"><span className="block text-fg">No incident</span><span className="text-[12px] text-dim">General question, not tied to an incident</span></span>{!value && <Check className="size-4 text-accent" />}</button>
          </li>
          {incidents.map((i) => (
            <li key={i.id} role="option" aria-selected={i.id === value}>
              <button type="button" onClick={() => pick(i.id)} className="flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left text-[13.5px] hover:bg-[#303134]">
                <span className={cn("size-2 shrink-0 rounded-full", SEV_DOT[i.severity])} />
                <span className="min-w-0 flex-1"><span className="block truncate text-fg">{i.title}</span><span className="text-[12px] text-dim"><span className="id">{i.id}</span> · <span className="capitalize">{i.severity}</span> · {i.status.replace(/_/g, " ")}</span></span>
                {i.id === value && <Check className="size-4 text-accent" />}
              </button>
            </li>
          ))}
          {!incidents.length && <li className="px-3 py-2.5 text-[13px] text-dim">No incidents have been recorded yet.</li>}
        </ul>
      )}
    </div>
  );
}

export type ComposerHandle = { focus: () => void };

/** The prompt box: grows with its text, Enter sends, Shift+Enter starts a new line, send is disabled when empty or blocked. */
export const PromptComposer = forwardRef<ComposerHandle, {
  value: string; onChange: (v: string) => void; onSubmit: () => void; busy: boolean; blocked: string | null;
  incidents: IncidentSummary[]; incidentId: string | null; onIncident: (id: string | null) => void; attention?: boolean;
}>(function PromptComposer({ value, onChange, onSubmit, busy, blocked, incidents, incidentId, onIncident, attention }, handle) {
  const ta = useRef<HTMLTextAreaElement>(null);
  useImperativeHandle(handle, () => ({ focus: () => ta.current?.focus() }));
  useLayoutEffect(() => {
    const el = ta.current; if (!el) return;
    el.style.height = "auto"; el.style.height = `${Math.min(el.scrollHeight, 220)}px`;
  }, [value]);
  const can = !!value.trim() && !busy && !blocked;
  return (
    <div className="w-full">
      <form onSubmit={(e) => { e.preventDefault(); if (can) onSubmit(); }}
        className="rounded-[28px] border border-[#35363A] bg-[#28292B] px-4 pb-3 pt-3.5 shadow-[0_10px_40px_-20px_rgba(0,0,0,0.9)] transition-colors focus-within:border-[#46484d]">
        <label className="sr-only" htmlFor="trace-prompt">Ask TRACE to investigate an incident</label>
        <textarea id="trace-prompt" ref={ta} rows={1} value={value} onChange={(e) => onChange(e.target.value)} placeholder="Ask TRACE to investigate an incident..."
          onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); if (can) onSubmit(); } }}
          className="block max-h-[220px] min-h-[28px] w-full resize-none bg-transparent px-1 text-[15.5px] leading-relaxed text-fg outline-none placeholder:text-[#858991]" />
        <div className="mt-2.5 flex items-center gap-2">
          <IncidentSelector incidents={incidents} value={incidentId} onChange={onIncident} attention={attention} />
          <button type="submit" disabled={!can} aria-label={busy ? "Investigating" : "Send"} title={blocked ?? undefined}
            className={cn("ml-auto grid size-10 shrink-0 place-items-center rounded-full transition-colors", can ? "bg-[#A8C7FA] text-[#0b1a33] hover:bg-[#c6dafc]" : "bg-[#303134] text-[#777B83]")}>
            {busy ? <Loader2 className="size-[18px] animate-spin" /> : <ArrowUp className="size-[18px]" strokeWidth={2.4} />}
          </button>
        </div>
      </form>
      <p className={cn("mt-2 px-4 text-center text-[12px]", blocked ? "text-[#c9cbd0]" : "text-dim")} role={blocked ? "status" : undefined}>
        {blocked ?? "TRACE AI cites only retrieved evidence, and every claim is checked against the original records."}
      </p>
    </div>
  );
});
