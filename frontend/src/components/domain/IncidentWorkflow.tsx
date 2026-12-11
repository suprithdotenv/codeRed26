"use client";
import { Check, RotateCcw, UserRound } from "lucide-react";
import { useState } from "react";
import { api } from "@/lib/api";
import { useIncidentMutation } from "@/lib/hooks";
import type { IncidentDetail } from "@/lib/types";
import { fmtTime } from "@/lib/utils";

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Engineer-only incident actions. TRACE never acknowledges, assigns or resolves on its own; every action is audited by the backend. */
export function IncidentWorkflow({ i }: { i: IncidentDetail }) {
  const [assignee, setAssignee] = useState(i.assignee ?? "");
  const [resolving, setResolving] = useState(false);
  const [note, setNote] = useState("");
  const act = useIncidentMutation(i.id, (a: { action: "acknowledge" | "assign" | "resolve" | "reopen"; body?: Record<string, unknown> }) => api.incidentAction(i.id, a.action, a.body));
  const closed = i.status === "resolved" || i.status === "rejected";
  const busy = act.isPending;
  return (
    <section className="card mb-5 px-5 py-4" aria-label="Incident handling" data-testid="incident-workflow">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-[13.5px]">
        <span className="inline-flex items-center gap-1.5 text-muted"><UserRound className="size-4" />
          {i.acknowledged_at ? <>Acknowledged by <b className="font-medium text-fg" data-testid="ack-by">{i.acknowledged_by}</b> at {fmtTime(i.acknowledged_at)}</> : "Not acknowledged"}</span>
        <span className="text-muted">Assignee: <b className="font-medium text-fg" data-testid="assignee">{i.assignee ?? "nobody"}</b></span>
        {closed && i.resolution_note && <span className="text-muted">Resolution: <span className="text-fg" data-testid="resolution-note">{i.resolution_note}</span></span>}
      </div>
      {!closed && (
        <div className="mt-3 flex flex-wrap items-end gap-2">
          {!i.acknowledged_at && <button className="btn btn-secondary btn-sm" disabled={busy} onClick={() => act.mutate({ action: "acknowledge" })} data-testid="wf-ack"><Check className="size-4" />Acknowledge</button>}
          <label className="flex items-center gap-2"><span className="sr-only">Assignee</span>
            <input className="input h-8 w-40" placeholder="Assign to…" value={assignee} onChange={(e) => setAssignee(e.target.value)} data-testid="wf-assignee" /></label>
          <button className="btn btn-secondary btn-sm" disabled={busy || assignee.trim() === (i.assignee ?? "")} onClick={() => act.mutate({ action: "assign", body: { assignee } })} data-testid="wf-assign">Save assignee</button>
          <button className="btn btn-secondary btn-sm" disabled={busy || i.status === "investigating"} onClick={() => setResolving((v) => !v)} data-testid="wf-resolve-open">Resolve…</button>
        </div>
      )}
      {!closed && resolving && (
        <div className="mt-3 rounded-lg border border-line p-3.5" data-testid="wf-resolve-form">
          <label className="block"><span className="field-label">Why is this resolved? (kept in the record)</span><input className="input" value={note} onChange={(e) => setNote(e.target.value)} data-testid="wf-resolve-note" /></label>
          <p className="t-meta mt-1.5">TRACE does not close incidents on its own. Check recovery first; this records your decision.</p>
          <div className="mt-2 flex gap-2">
            <button className="btn btn-primary btn-sm" disabled={busy || note.trim().length < 5} onClick={() => act.mutate({ action: "resolve", body: { note } }, { onSuccess: () => { setResolving(false); setNote(""); } })} data-testid="wf-resolve">{busy ? "Resolving…" : "Resolve incident"}</button>
            <button className="btn btn-secondary btn-sm" onClick={() => setResolving(false)}>Cancel</button>
          </div>
        </div>
      )}
      {closed && <div className="mt-3"><button className="btn btn-secondary btn-sm" disabled={busy} onClick={() => act.mutate({ action: "reopen" })} data-testid="wf-reopen"><RotateCcw className="size-4" />Reopen incident</button></div>}
      {act.error && <p role="alert" className="mt-2 text-[13px] text-crit" data-testid="wf-error">{errMsg(act.error)}</p>}
    </section>
  );
}
