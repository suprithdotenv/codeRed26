"use client";
import { PageHead, Section, Skeleton, SourceStatus, Status } from "@/components/ui/primitives";
import { useAiStatus, useOverview } from "@/lib/hooks";

const OPEN: [string, string][] = [
  ["Target application", "Online Boutique v0.10.7 on kind. The project brief names the OpenTelemetry Demo, and its confirmation line is still open."],
  ["Headline scenario", "Add an instrumented, database-backed payment component, or use a natively supported fault."],
  ["Gemini model", "Not chosen yet. TRACE_GEMINI_MODEL is unset."],
  ["Primary user and measurable outcome", "On-call SRE. Top-1 accuracy and time to diagnosis against a one-shot baseline."],
  ["Fault scenarios and injection method", "Own scripts and/or Chaos Mesh."],
  ["Manual-investigation comparison", "Who performs it, and how confidence is rated."],
  ["SRE book chapters and practitioner feedback", "To be cited, or stated as none."],
  ["Known failures", "Filled in after evaluation."],
];

export default function SettingsPage() {
  const { data } = useOverview();
  const ai = useAiStatus();
  const row = (k: string, v: React.ReactNode) => <div className="flex justify-between gap-6 py-3 text-[14px]"><dt className="text-muted">{k}</dt><dd className="text-right">{v}</dd></div>;
  return (
    <>
      <PageHead title="Settings" lede="A read-only view of how this TRACE instance is configured. Secrets are never shown here." />
      <div className="grid gap-12 lg:grid-cols-2">
        <Section title="Environment"><dl className="divide-y divide-line border-y border-line">
          {row("Application", data?.application ?? "—")}{row("Environment", data?.environment ?? "—")}{row("Checks every", data ? `${data.worker.interval_seconds} seconds` : "—")}</dl></Section>
        <Section title="AI model"><dl className="divide-y divide-line border-y border-line">
          {row("Status", ai.data ? <Status tone={ai.data.available ? "ok" : "warn"}>{ai.data.available ? "Configured" : "Not configured"}</Status> : "—")}
          {row("Model", ai.data?.model ?? "Not set")}{row("Rounds and budget", ai.data ? `${ai.data.max_rounds} rounds, ${ai.data.token_budget.toLocaleString()} tokens` : "—")}</dl>
          {ai.data && !ai.data.available && <p className="t-meta mt-2">{ai.data.detail}. The key is read from .env on the server and never sent to the browser.</p>}</Section>
      </div>
      <Section title="Telemetry sources" className="mt-12">
        {!data ? <Skeleton className="h-32" /> : (
          <ul className="divide-y divide-line border-y border-line">{data.sources.map((s) => (
            <li key={s.source} className="grid grid-cols-[120px_130px_minmax(0,1fr)_auto] items-center gap-x-4 py-3 text-[14px]">
              <span className="font-medium capitalize">{s.source}</span><SourceStatus state={s.state} /><span className="truncate text-muted" title={s.detail}>{s.detail}</span>
              <span className="num t-meta">{s.latency_ms != null ? `${s.latency_ms} ms` : ""}</span></li>))}</ul>
        )}
      </Section>
      <details className="mt-12 border-t border-line pt-5">
        <summary className="cursor-pointer text-[14px] font-medium">Open team decisions</summary>
        <ul className="mt-3 divide-y divide-line">{OPEN.map(([t, d]) => <li key={t} className="py-3 text-[14px]"><div className="font-medium">{t}</div><div className="text-muted">{d}</div></li>)}</ul>
      </details>
    </>
  );
}
