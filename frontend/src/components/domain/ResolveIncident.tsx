"use client";
import { CheckCircle2 } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Dialog } from "@/components/ui/Dialog";
import { api, ApiError } from "@/lib/api";

const KEYS = ["incident", "incidents", "investigation", "evidence", "evidence-sources", "lifecycle", "timeline", "rem", "decisions", "recovery", "follow-up", "executions", "overview", "topology"];

/** The engineer's explicit close of an incident whose recovery TRACE has verified. A written reason is required and kept in the audit trail.
 *  `onResolved(refresh)` lets a caller (the Overview) play an exit animation first; `refresh` then reloads the data. Without it, data reloads at once. */
export function ResolveIncident({ id, onResolved, className = "btn btn-primary", label = "Mark as Resolved", title, defaultNote = "" }: { id: string; onResolved?: (refresh: () => void) => void; className?: string; label?: string; title?: string; defaultNote?: string }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false); const [note, setNote] = useState(defaultNote); const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  const refresh = () => { for (const k of KEYS) qc.invalidateQueries({ queryKey: [k] }); };
  const go = async () => {
    setBusy(true); setErr(null);
    try { await api.incidentAction(id, "resolve", { note }); setOpen(false); setNote(defaultNote); if (onResolved) onResolved(refresh); else refresh(); }
    catch (e) { setErr(e instanceof ApiError ? e.message : e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  };
  return (
    <>
      <button type="button" className={className} onClick={() => setOpen(true)} data-testid="mark-resolved"><CheckCircle2 className="size-4" />{label}</button>
      <Dialog open={open} onClose={() => setOpen(false)} title={title ?? `Mark ${id} as resolved?`} testId="resolve-dialog">
        <p className="text-[13.5px] text-muted">TRACE has verified recovery from live telemetry. Resolving closes the incident and removes it from the active Overview. Its evidence, Gemini report, decisions, executions and recovery checks stay in the incident history.</p>
        <label className="mt-3 block"><span className="field-label">Resolution note (required, kept in the audit trail)</span>
          <textarea className="input min-h-20" value={note} onChange={(e) => setNote(e.target.value)} data-testid="resolve-note" /></label>
        {err && <p role="alert" className="mt-2 text-[13px] text-crit" data-testid="resolve-error">{err}</p>}
        <div className="mt-4 flex justify-end gap-2"><button className="btn btn-secondary" onClick={() => setOpen(false)}>Cancel</button>
          <button className="btn btn-primary" disabled={busy || note.trim().length < 5} onClick={go} data-testid="resolve-confirm">{busy ? "Closing…" : label}</button></div>
      </Dialog>
    </>
  );
}
