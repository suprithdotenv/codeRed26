"use client";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Modal } from "@/components/ui/overlay";
import { api } from "@/lib/api";
import { useTopology } from "@/lib/hooks";
import type { Severity } from "@/lib/types";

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
      <button onClick={() => setOpen(true)} className="btn btn-secondary">Report a problem</button>
      {open && (
        <Modal title="Report a problem manually" onClose={() => setOpen(false)}
          footer={<><button type="button" className="btn btn-quiet" onClick={() => setOpen(false)}>Cancel</button><button form="submit-alert" disabled={m.isPending} className="btn btn-primary">{m.isPending ? "Reporting" : "Create incident"}</button></>}>
          <form id="submit-alert" onSubmit={(e) => { e.preventDefault(); m.mutate(); }} className="space-y-4">
            <p className="text-[13.5px] text-muted">This goes through the same grouping as automatic alerts, so it joins an existing incident when the services are related. The time is set to now.</p>
            <label className="block"><span className="field-label">Service</span>
              <select required className="input" value={f.service} onChange={(e) => setF({ ...f, service: e.target.value })}>
                <option value="">Choose a service</option>{topo?.nodes.map((n) => <option key={n.id} value={n.id}>{n.label}</option>)}</select></label>
            <div className="grid grid-cols-2 gap-3">
              <label className="block"><span className="field-label">What is wrong</span><input required className="input" value={f.metric} onChange={(e) => setF({ ...f, metric: e.target.value })} /></label>
              <label className="block"><span className="field-label">Severity</span>
                <select className="input capitalize" value={f.severity} onChange={(e) => setF({ ...f, severity: e.target.value as Severity })}>{["critical", "high", "medium", "low"].map((s) => <option key={s}>{s}</option>)}</select></label>
            </div>
            <label className="block"><span className="field-label">Details (optional)</span><textarea rows={3} className="input" value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></label>
            {m.error && <p role="alert" className="text-[13.5px] text-crit">{m.error.message}</p>}
          </form>
        </Modal>
      )}
    </>
  );
}
