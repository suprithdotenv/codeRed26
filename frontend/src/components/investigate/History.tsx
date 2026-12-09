"use client";
import { MessageSquareText, PanelLeftClose, PanelLeftOpen, Plus } from "lucide-react";
import type { IncidentSummary } from "@/lib/types";
import { ago, cn } from "@/lib/utils";
import type { Prompt } from "./prompts";

/** Investigation history: one conversation per incident. The title is the first question asked from this browser, or the
 *  incident title when none was. Incidents are the API's; the order is most recently active first. */
export function InvestigationHistory({ incidents, prompts, current, onOpen, onNew, collapsed, onToggle }: {
  incidents: IncidentSummary[]; prompts: Record<string, Prompt[]>; current: string | null; onOpen: (id: string) => void; onNew: () => void;
  collapsed: boolean; onToggle: () => void;
}) {
  const lastAt = (i: IncidentSummary) => { const p = prompts[i.id]; const local = p?.length ? p[p.length - 1].at : ""; return local > i.last_updated_at ? local : i.last_updated_at; };
  const rows = [...incidents].sort((a, b) => lastAt(b).localeCompare(lastAt(a)));
  const asked = rows.filter((i) => prompts[i.id]?.length);
  const others = rows.filter((i) => !prompts[i.id]?.length);

  if (collapsed) return (
    <div className="flex flex-col items-center gap-2 pt-1">
      <button type="button" onClick={onToggle} aria-label="Show investigation history" title="Show history" className="grid size-10 place-items-center rounded-full text-muted hover:bg-[#303134] hover:text-fg"><PanelLeftOpen className="size-[18px]" /></button>
      <button type="button" onClick={onNew} aria-label="New investigation" title="New investigation" className="grid size-10 place-items-center rounded-full bg-[#252628] text-fg hover:bg-[#303134]"><Plus className="size-[18px]" /></button>
    </div>
  );

  const item = (i: IncidentSummary) => {
    const p = prompts[i.id];
    return (
      <li key={i.id}>
        <button type="button" onClick={() => onOpen(i.id)} aria-current={i.id === current ? "true" : undefined}
          className={cn("group flex w-full items-start gap-2.5 rounded-xl px-3 py-2 text-left transition-colors", i.id === current ? "bg-[#25253b]" : "hover:bg-[#252628]")}>
          <MessageSquareText className={cn("mt-0.5 size-4 shrink-0", i.id === current ? "text-ai" : "text-dim")} />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[13.5px] text-fg">{p?.length ? p[0].text : i.title}</span>
            <span className="block truncate text-[11.5px] text-dim"><span className="id">{i.id}</span> · {ago(lastAt(i))}</span>
          </span>
        </button>
      </li>
    );
  };
  return (
    <nav aria-label="Investigation history" className="flex h-full flex-col">
      <div className="flex items-center gap-2">
        <button type="button" onClick={onNew} className="flex h-10 flex-1 items-center gap-2.5 rounded-full bg-[#252628] px-4 text-[14px] font-medium text-fg hover:bg-[#303134]"><Plus className="size-4" />New investigation</button>
        <button type="button" onClick={onToggle} aria-label="Hide investigation history" title="Hide history" className="grid size-10 shrink-0 place-items-center rounded-full text-muted hover:bg-[#303134] hover:text-fg"><PanelLeftClose className="size-[18px]" /></button>
      </div>
      <div className="mt-5 min-h-0 flex-1 overflow-y-auto pr-1">
        {asked.length > 0 && <><h2 className="px-3 pb-1.5 text-[12px] font-semibold text-dim">Recent</h2><ul className="space-y-0.5">{asked.map(item)}</ul></>}
        <h2 className={cn("px-3 pb-1.5 text-[12px] font-semibold text-dim", asked.length > 0 && "mt-4")}>Incidents</h2>
        {others.length ? <ul className="space-y-0.5">{others.map(item)}</ul> : <p className="px-3 text-[12.5px] text-dim">{incidents.length ? "Every incident is listed above." : "No incidents yet. Investigations start from incidents."}</p>}
      </div>
    </nav>
  );
}
