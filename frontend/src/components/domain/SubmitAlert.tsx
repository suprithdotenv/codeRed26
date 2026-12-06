"use client";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Plus, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { api } from "@/lib/api";
import { useTopology } from "@/lib/hooks";
import type { Severity } from "@/lib/types";

const field = "h-8 w-full rounded-md border border-line bg-bg px-2.5 text-[12.5px] text-fg outline-none focus:border-info";

export function SubmitAlert() {
  const [open, setOpen] = useState(false);
  const { data: topo } = useTopology();
  const qc = useQueryClient();
  const router = useRouter();
  const [f, setF] = useState({ service: "", metric: "manual_report", severity: "high" as Severity, description: "" });
  const m = useMutation({
    mutationFn: () => api.submitEvent({ service: f.service, metric: f.metric, trigger: "manual", severity: f.severity, detected_at: new Date().toISOString(), description: f.description || undefined }),
    onSuccess: (r) => { qc.invalidateQueries(); setOpen(false); router.push(`/incidents/${r.incident_id}`); },
  });
  return (
    <>
      <button onClick={() => setOpen(true)} className="flex h-8 items-center gap-1.5 rounded-md bg-info px-3 text-[12.5px] font-medium text-bg hover:bg-info/90"><Plus className="size-3.5" />Submit alert</button>
      {open && (
        <div className="fixed inset-0 z-50 grid place-items-center bg-black/60 p-4" onClick={() => setOpen(false)}>
          <form onClick={(e) => e.stopPropagation()} onSubmit={(e) => { e.preventDefault(); m.mutate(); }}
            className="w-full max-w-md rounded-card border border-line-strong bg-surface p-5 shadow-2xl">
            <div className="mb-4 flex items-center"><h3 className="text-[15px] font-semibold">Submit alert manually</h3>
              <button type="button" onClick={() => setOpen(false)} className="ml-auto text-dim hover:text-fg" aria-label="Close"><X className="size-4" /></button></div>
            <p className="mb-4 text-[12px] text-muted">Creates a real incident record through the same grouping path the monitoring worker uses. Time is set to now (UTC).</p>
            <div className="space-y-3">
              <label className="block"><span className="eyebrow">Service</span>
                <select required className={field + " mt-1"} value={f.service} onChange={(e) => setF({ ...f, service: e.target.value })}>
                  <option value="">Select a service…</option>
                  {topo?.nodes.map((n) => <option key={n.id} value={n.id}>{n.label} ({n.id})</option>)}
                </select></label>
              <div className="grid grid-cols-2 gap-3">
                <label className="block"><span className="eyebrow">Metric / symptom</span><input required className={field + " mt-1"} value={f.metric} onChange={(e) => setF({ ...f, metric: e.target.value })} /></label>
                <label className="block"><span className="eyebrow">Severity</span>
                  <select className={field + " mt-1"} value={f.severity} onChange={(e) => setF({ ...f, severity: e.target.value as Severity })}>
                    {["critical", "high", "medium", "low"].map((s) => <option key={s}>{s}</option>)}</select></label>
              </div>
              <label className="block"><span className="eyebrow">Description</span>
                <textarea rows={3} className={field + " mt-1 h-auto py-2"} value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></label>
            </div>
            {m.error && <p className="mt-3 text-[12px] text-crit">{m.error.message}</p>}
            <div className="mt-5 flex justify-end gap-2">
              <button type="button" onClick={() => setOpen(false)} className="h-8 rounded-md border border-line px-3 text-[12.5px] text-muted hover:text-fg">Cancel</button>
              <button disabled={m.isPending} className="h-8 rounded-md bg-info px-3 text-[12.5px] font-medium text-bg disabled:opacity-50">{m.isPending ? "Submitting…" : "Submit"}</button>
            </div>
          </form>
        </div>
      )}
    </>
  );
}
