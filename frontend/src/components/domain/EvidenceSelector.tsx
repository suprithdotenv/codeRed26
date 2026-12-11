"use client";
import Link from "next/link";
import { Activity, AlertTriangle, Boxes, Check, ChevronDown, Loader2, RefreshCw, ScrollText, Send, ShieldOff, Waypoints } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { GeminiSparkle } from "@/components/ui/icons";
import { Notice, Problem, Skeleton, Status, type Tone } from "@/components/ui/primitives";
import { api, ApiError } from "@/lib/api";
import { useEvidence, useEvidencePackage, useEvidenceSources, useIncidentMutation } from "@/lib/hooks";
import type { EvidenceItem, EvidenceSourceInfo, InvestigationView, SourceName } from "@/lib/types";
import { cn, fmtNum, fmtTime } from "@/lib/utils";

const ORDER: SourceName[] = ["prometheus", "loki", "jaeger", "kubernetes"];
const STATE: Record<EvidenceSourceInfo["state"], { tone: Tone; word: string }> = {
  ok: { tone: "ok", word: "Collected" }, sampled: { tone: "warn", word: "Partly collected" }, partial: { tone: "warn", word: "Partly collected" },
  empty: { tone: "neutral", word: "Nothing found" }, error: { tone: "crit", word: "Collection failed" },
  not_collected: { tone: "neutral", word: "Not collected yet" }, collecting: { tone: "accent", word: "Collecting…" },
};
const ICON: Record<SourceName, typeof Activity> = { prometheus: Activity, loki: ScrollText, jaeger: Waypoints, kubernetes: Boxes };
const NOUN: Record<SourceName, string> = { prometheus: "metrics", loki: "log lines", jaeger: "traces", kubernetes: "cluster events" };
const BRAND: Record<SourceName, string> = { prometheus: "Prometheus", loki: "Loki", jaeger: "Jaeger", kubernetes: "Kubernetes" };
type PanelKind = "records" | "none" | "partial" | "unavailable" | "failed" | "pending";
/** What the panel should say. Zero records from a reachable source is a normal answer ("nothing matched"), not a fault; a source we could not reach, or a query that errored, is said to be exactly that. */
function panelOf(src: EvidenceSourceInfo, tr: string | null): { kind: PanelKind; headline: string; why: string; tone: Tone } {
  const n = NOUN[src.source], b = BRAND[src.source];
  const win = tr ? ` between ${tr}` : " in the incident window";
  const svc = src.services.length ? ` for ${src.services.slice(0, 2).join(", ")}` : "";
  if (src.state === "not_collected" || src.state === "collecting") return { kind: "pending", headline: `${b} — not collected yet`, tone: "neutral", why: "Collect evidence to query this source for the incident." };
  if (src.records > 0 && (src.queries_failed > 0 || src.state === "partial" || src.state === "sampled"))
    return { kind: "partial", headline: `${b} — partly collected`, tone: "warn", why: `${src.queries - src.queries_failed} of ${src.queries} queries succeeded and returned ${src.records} ${n}; ${src.queries_failed} failed. What was collected is real, but the picture is incomplete.` };
  if (src.records > 0) return { kind: "records", headline: `${b} — ${src.records} ${n}`, tone: "ok", why: `${src.queries} ${src.queries === 1 ? "query" : "queries"} succeeded${svc}${win}.` };
  if (src.available === false && src.state !== "empty") return { kind: "unavailable", headline: `${b} — source unavailable`, tone: "crit", why: `TRACE could not reach ${b}${src.availability_detail ? `: ${src.availability_detail}` : ""}. Nothing was collected, so this says nothing about the incident.` };
  if (src.state === "error") return { kind: "failed", headline: `${b} — query failed`, tone: "crit", why: `${b} is reachable, but the query returned an error${src.state_detail ? `: ${src.state_detail}` : ""}. The ${n} may exist; they were not retrieved.` };
  return { kind: "none", headline: `${b} — no matching ${n}`, tone: "neutral", why: `${b} answered, and no ${n} matched this incident${svc}${win}. Zero matching records is a valid result; it does not mean ${b} is broken, and it does not prove nothing happened.` };
}
const errMsg = (e: unknown) => (e instanceof ApiError ? e.message : e instanceof Error ? e.message : String(e));
const range = (a: string | null, b: string | null) => (a && b ? `${fmtTime(a)} to ${fmtTime(b)} UTC` : null);

/** Records of one source, so the engineer can read exactly what would be sent before sending it. */
function Inspect({ id, src, records }: { id: string; src: EvidenceSourceInfo; records: EvidenceItem[] }) {
  const shown = records.slice(0, 12);
  return (
    <div className="mt-3 rounded-lg bg-tint p-3" data-testid={`inspect-${src.source}`}>
      {!records.length ? <p className="text-[13px] text-muted">{src.state === "not_collected" ? "Nothing has been collected from this source yet." : "This source holds no records for the incident, so nothing from it can be sent."}</p> : (
        <ul className="space-y-2.5">{shown.map((r) => (
          <li key={r.evidence_id} className="border-l-2 border-line-strong pl-3 text-[13px]">
            <div className="flex flex-wrap items-center gap-x-2.5 text-[12px] text-dim"><span className="id text-evid">{r.evidence_id}</span><span className="num">{fmtTime(r.timestamp)}</span>{r.service && <span>{r.service}</span>}<span>{r.kind.replace(/_/g, " ")}</span></div>
            <p className="mt-0.5 line-clamp-3 break-words">{r.content}</p>
          </li>))}</ul>
      )}
      {records.length > shown.length && <p className="t-meta mt-2.5">Showing {shown.length} of {records.length}. <Link href={`/incidents/${id}?tab=evidence`} className="text-accent hover:underline">Open all in the Evidence tab</Link>.</p>}
      {src.state_detail && <p className="mt-2 text-[12.5px] text-warn">{src.state_detail}</p>}
    </div>
  );
}

function SourceCard({ id, src, checked, onToggle, records }: { id: string; src: EvidenceSourceInfo; checked: boolean; onToggle: () => void; records: EvidenceItem[] }) {
  const [open, setOpen] = useState(false);
  const st = STATE[src.state];
  const tr = range(src.first_at, src.last_at);
  const Icon = ICON[src.source];
  const pn = panelOf(src, tr);
  return (
    <li data-testid={`source-${src.source}`} data-state={src.state} data-checked={checked} className={cn("rounded-xl border-2 p-4 transition-colors", checked ? "border-accent bg-accent-soft/40" : "border-line bg-surface hover:border-line-strong")}>
      {/* the whole header is the toggle: a native checkbox inside a label, so it works with a keyboard and a screen reader */}
      <label htmlFor={`src-${src.source}`} className="flex cursor-pointer items-start gap-3">
        <span className={cn("grid size-11 shrink-0 place-items-center rounded-lg", checked ? "bg-accent text-white" : "bg-tint text-muted")}><Icon className="size-5" aria-hidden /></span>
        <span className="min-w-0 flex-1">
          <span className="flex items-center justify-between gap-2"><span className="text-[15px] font-semibold leading-snug">{src.title}</span>
            <span className={cn("inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11.5px] font-semibold uppercase tracking-wide", checked ? "bg-accent text-white" : "bg-tint text-dim")} data-testid={`selected-${src.source}`}>{checked && <Check className="size-3" aria-hidden />}{checked ? "Selected" : "Not selected"}</span></span>
          <span className="mt-1 flex items-baseline gap-1.5"><span className="num text-[26px] font-bold leading-none" data-testid={`records-${src.source}`}>{src.records}</span><span className="text-[13px] text-muted">record{src.records === 1 ? "" : "s"}{!src.usable && <span className="ml-1.5 text-dim">· {src.status_text ?? "nothing to send"}</span>}</span></span>
        </span>
        <input id={`src-${src.source}`} type="checkbox" checked={checked} onChange={onToggle} className="mt-1 size-4 shrink-0 accent-[var(--color-accent)]" data-testid={`check-${src.source}`} />
      </label>
      <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
        <Status tone={st.tone}>{src.state === "collecting" && <Loader2 className="mr-1 inline size-3 animate-spin" />}{st.word}</Status>
      </div>
      <div className={cn("mt-3 rounded-lg px-3 py-2 text-[13px]", pn.tone === "crit" ? "bg-crit-soft" : pn.tone === "warn" ? "bg-warn-soft" : "bg-tint")} data-testid={`panel-${src.source}`} data-kind={pn.kind}>
        <div className="font-semibold">{pn.headline}</div><p className="mt-0.5 text-muted">{pn.why}</p>
      </div>
      <dl className="mt-2.5 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-[13px]">
        <dt className="text-dim">Connection</dt><dd>{src.available === null ? "Unknown" : src.available ? "Available" : "Not reachable"}</dd>
        <dt className="text-dim">Time range</dt><dd className="num">{tr ?? <span className="text-dim">none</span>}</dd>
        <dt className="text-dim">Services</dt><dd className="min-w-0 truncate" title={src.services.join(", ")}>{src.services.length ? `${src.services.length} (${src.services.slice(0, 3).join(", ")}${src.services.length > 3 ? ", …" : ""})` : <span className="text-dim">none</span>}</dd>
        {src.queries > 0 && <><dt className="text-dim">Queries</dt><dd>{src.queries}{src.queries_failed > 0 && <span className="text-crit">, {src.queries_failed} failed</span>}</dd></>}
      </dl>
      {src.available === false && src.availability_detail && <p className="mt-2 text-[12.5px] text-crit">{src.availability_detail}. Records already collected can still be sent; new ones cannot be collected.</p>}
      <button type="button" onClick={() => setOpen(!open)} aria-expanded={open} data-testid={`inspect-btn-${src.source}`} className="mt-2.5 inline-flex items-center gap-1 text-[13px] font-medium text-accent hover:underline">
        <ChevronDown className={cn("size-3.5 transition-transform", open && "rotate-180")} />{open ? "Hide records" : "Inspect records"}
      </button>
      {open && <Inspect id={id} src={src} records={records} />}
    </li>
  );
}

/** Step 6 of the incident lifecycle: the engineer decides which telemetry goes to Gemini, reads it, and sends it. */
export function EvidenceSelector({ id }: { id: string }) {
  const q = useEvidenceSources(id);
  const ev = useEvidence(id);
  const [picked, setPicked] = useState<Set<SourceName> | null>(null);
  const usable = useMemo(() => new Set<SourceName>((q.data?.sources ?? []).filter((s) => s.usable).map((s) => s.source)), [q.data]);
  const selected = useMemo(() => ORDER.filter((s) => (picked ? picked.has(s) : usable.has(s))), [picked, usable]);
  const preview = useEvidencePackage(id, selected);
  const qc = useQueryClient();
  // Starting an investigation invalidates what was shown for this incident at once, before the server's next answer, so no earlier finding lingers.
  const send = useIncidentMutation(id, async () => { const r = await api.startInvestigation(id, selected); qc.setQueryData<InvestigationView>(["investigation", id], (p) => (p ? { ...p, status: "running", hypotheses: [], claims: [], verification_summary: null } : p)); return r; });
  const collect = useIncidentMutation(id, () => api.collectEvidence(id));
  const records = useMemo(() => ev.data?.evidence ?? [], [ev.data]);

  if (q.isError) return <Problem title="Could not read the evidence sources" error={q.error} />;
  if (!q.data) return <div className="grid gap-3 sm:grid-cols-2" aria-busy="true">{ORDER.map((s) => <Skeleton key={s} className="h-44" />)}</div>;
  const d = q.data;
  const blocked = !d.gemini.available;
  const selectedUsable = selected.filter((s) => usable.has(s));
  const toggle = (s: SourceName) => { const n = new Set(selected); if (n.has(s)) n.delete(s); else n.add(s); setPicked(n); };
  const sendable = !blocked && selected.length > 0 && selectedUsable.length > 0 && !d.collecting && !send.isPending;
  const why = blocked ? `Gemini is BLOCKED: ${d.gemini.detail}. Nothing can be sent.`
    : !selected.length ? "Select at least one source."
      : !selectedUsable.length ? "The selected sources hold no records, so there is nothing real to send."
        : d.collecting ? "Evidence is being collected. Sending is possible when it finishes."
          : null;
  const pk = preview.data;
  const omitted = pk?.package.omitted_evidence ?? 0;

  return (
    <section aria-label="Choose evidence to send to Gemini" data-testid="evidence-selector" className="card space-y-4 p-5">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="flex items-center gap-2 text-[16px] font-semibold"><GeminiSparkle className="size-4 text-ai" />Choose the evidence to send to Gemini</h3>
          <p className="mt-1 max-w-2xl text-[13.5px] text-muted">TRACE has collected telemetry for this incident. Tick the sources Gemini should see, open any of them to read the records, then send. Sources you leave out are not sent, and Gemini is told they were left out rather than empty.</p>
        </div>
        <div className="flex gap-2" role="group" aria-label="Select sources">
          <button type="button" className="btn btn-secondary h-9 px-3 text-[13px]" onClick={() => setPicked(new Set(ORDER))} data-testid="select-all">Select all</button>
          <button type="button" className="btn btn-secondary h-9 px-3 text-[13px]" onClick={() => setPicked(new Set())} data-testid="clear-all">Clear all</button>
        </div>
      </header>

      {blocked && (
        <div role="alert" data-testid="gemini-blocked" className="flex gap-3 rounded-xl border border-warn/40 bg-warn-soft p-4">
          <ShieldOff className="mt-0.5 size-5 shrink-0 text-warn" />
          <div className="text-[13.5px]"><b className="font-semibold text-warn">Gemini is BLOCKED.</b> {d.gemini.detail}. TRACE does not simulate a Gemini answer. You can still read the evidence below; it is shown exactly as collected.</div>
        </div>
      )}
      {d.simulated_scenario && <div role="note" data-testid="simulated-banner" className="rounded-xl border border-warn/40 bg-warn-soft px-4 py-3 text-[13.5px]"><b className="font-semibold text-warn">SIMULATED SCENARIO: {d.simulated_scenario}.</b> The records below are synthetic and were not read from live telemetry. Gemini is still the real model and sees only what is shown here.</div>}
      {!blocked && <p className="text-[13px] text-muted" data-testid="gemini-ready">Gemini is configured{d.gemini.model ? <> (<span className="id">{d.gemini.model}</span>)</> : null}. The key stays on the TRACE server and is never sent to this page.</p>}
      {d.stale && d.collected_at && <Notice tone="warn" icon={AlertTriangle}>New alerts arrived after the last collection ({fmtTime(d.collected_at)} UTC). Collect again to include them.</Notice>}

      <ul className="grid gap-3 md:grid-cols-2" aria-label="Telemetry sources">
        {d.sources.map((src) => <SourceCard key={src.source} id={id} src={src} checked={selected.includes(src.source)} onToggle={() => toggle(src.source)} records={records.filter((r) => r.source === src.source)} />)}
      </ul>

      <div className="rounded-xl border border-line bg-tint px-4 py-3 text-[13.5px]" data-testid="package-summary" aria-live="polite">
        <div className="mb-1 text-[12px] font-semibold uppercase tracking-[0.08em] text-dim">Review before sending</div>
        {!selected.length ? <span className="text-muted">Nothing selected.</span> : !pk ? <span className="text-muted">{preview.isError ? `Could not prepare the package: ${errMsg(preview.error)}` : "Preparing the package…"}</span> : (
          <>
            <b className="num font-semibold">{Object.values(pk.records_by_source).reduce((a, b) => a + b, 0)} records</b> from {selected.length} source{selected.length === 1 ? "" : "s"} will be sent
            <span className="text-dim"> · {fmtNum(pk.package_chars / 1000, 1)}k of {fmtNum(pk.max_prompt_chars / 1000, 0)}k characters</span>
            {pk.package.correlations.length > 0 && <span className="text-dim"> · {pk.package.correlations.length} log/trace correlation{pk.package.correlations.length === 1 ? "" : "s"} by trace id</span>}
            {pk.package.not_selected_sources.length > 0 && <div className="t-meta mt-1">Not sent: {pk.package.not_selected_sources.join(", ")}. Gemini is told these were not provided.</div>}
            {omitted > 0 && <div className="mt-1 text-warn" data-testid="omitted-warning">{omitted} lower-relevance record{omitted === 1 ? "" : "s"} do not fit the size limit and are left out ({Object.entries(pk.package.omitted_by_source).map(([k, v]) => `${k} ${v}`).join(", ")}). Deselect a source to make room.</div>}
          </>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <button type="button" className="btn btn-primary h-11 rounded-xl px-5 text-[14.5px] font-semibold" disabled={!sendable} onClick={() => send.mutate()} data-testid="send-evidence">
          {send.isPending ? <Loader2 className="size-4 animate-spin" /> : <Send className="size-4" />}Investigate with Gemini
        </button>
        <button type="button" className="btn btn-secondary h-11 rounded-xl px-4 text-[14px]" disabled={collect.isPending || d.collecting} onClick={() => collect.mutate()} data-testid="collect-evidence">
          {collect.isPending || d.collecting ? <Loader2 className="size-4 animate-spin" /> : <RefreshCw className="size-4" />}{d.collected_at ? "Collect again" : "Collect evidence"}
        </button>
        {why && <span className="text-[13px] text-muted" data-testid="send-reason" role="status">{why}</span>}
      </div>
      {(send.error || collect.error) && <p role="alert" className="text-[13px] text-crit">{errMsg(send.error ?? collect.error)}</p>}
    </section>
  );
}
