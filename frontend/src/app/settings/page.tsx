"use client";
import { SourcesPanel } from "@/components/domain/shared";
import { PageHeader, Panel } from "@/components/ui/primitives";
import { useAiStatus, useOverview } from "@/lib/hooks";

const OPEN: [string, string][] = [
  ["Target application", "Decided: Online Boutique v0.10.7 on kind (PDF §21.1 names the OpenTelemetry Demo; the PDF's confirmation line is still open)."],
  ["Headline scenario (PDF §15)", "Add an instrumented DB-backed payment component, or use a natively supported fault."],
  ["Gemini model name (§10.4)", "Not chosen; TRACE_GEMINI_MODEL is unset."],
  ["Primary user & measurable outcome (§1.5)", "On-call SRE; Top-1 accuracy + time-to-diagnosis vs one-shot baseline."],
  ["Fault scenarios F01–F10 and injection method (§21.1–21.2)", "Own scripts and/or Chaos Mesh."],
  ["Manual-investigation comparison & confidence ratings (§21.6)", "Who performs it, and how."],
  ["SRE book chapters and practitioner feedback (§2.1)", "To be cited / stated as none."],
  ["Known failures (§23)", "Filled after evaluation."],
];

export default function SettingsPage() {
  const { data } = useOverview();
  const ai = useAiStatus();
  return (
    <>
      <PageHeader title="Settings" subtitle="Read-only view of the running configuration. Secrets are never displayed." />
      <div className="grid gap-3 lg:grid-cols-2">
        <Panel title="Environment" bodyClassName="space-y-2 text-[12.5px]">
          <div className="flex justify-between"><span className="text-muted">Environment</span><span className="font-mono">{data?.environment ?? "—"}</span></div>
          <div className="flex justify-between"><span className="text-muted">Application</span><span className="font-mono">{data?.application ?? "—"}</span></div>
          <div className="flex justify-between"><span className="text-muted">Poll interval</span><span className="font-mono">{data?.worker.interval_seconds ?? "—"} s</span></div>
        </Panel>
        <SourcesPanel sources={data?.sources} />
        <Panel title="Gemini" bodyClassName="space-y-2 text-[12.5px]">
          <div className="flex justify-between"><span className="text-muted">Status</span><span className={ai.data?.available ? "text-ok" : "text-warn"}>{ai.data ? (ai.data.available ? "configured" : "not configured") : "…"}</span></div>
          <div className="flex justify-between"><span className="text-muted">Model</span><span className="font-mono">{ai.data?.model ?? "unset"}</span></div>
          <div className="flex justify-between"><span className="text-muted">Max rounds · token budget</span><span className="font-mono">{ai.data ? `${ai.data.max_rounds} · ${ai.data.token_budget}` : "—"}</span></div>
          {ai.data && !ai.data.available && <p className="text-[11.5px] text-dim">{ai.data.detail}. The API key is read from <code className="font-mono">.env</code> on the server and is never sent to the browser.</p>}
        </Panel>
      </div>
      <Panel className="mt-3" title="Unresolved team decisions ([TEAM TO CONFIRM])">
        <ul className="divide-y divide-line">{OPEN.map(([t, d]) => <li key={t} className="py-2 text-[12.5px]"><div className="font-medium">{t}</div><div className="text-muted">{d}</div></li>)}</ul>
      </Panel>
    </>
  );
}
