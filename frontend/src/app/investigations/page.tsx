"use client";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { FileSearch, History as HistoryIcon, ShieldAlert } from "lucide-react";
import { PromptComposer, type ComposerHandle } from "@/components/investigate/Composer";
import { InvestigationHistory } from "@/components/investigate/History";
import { addPrompt, usePrompts } from "@/components/investigate/prompts";
import { ErrorTurn, InvestigationAnswer, NoticeTurn, Thinking, UserMessage } from "@/components/investigate/Thread";
import { Welcome, type Suggestion } from "@/components/investigate/Welcome";
import { IncidentState, Problem, SeverityStatus } from "@/components/ui/primitives";
import { GeminiSparkle } from "@/components/ui/icons";
import { api, ApiError } from "@/lib/api";
import { useAiStatus, useEvidence, useIncident, useIncidents, useInvestigation, useRemediations } from "@/lib/hooks";
import type { EvidenceItem, InvestigationView } from "@/lib/types";
import { cn } from "@/lib/utils";

const errMsg = (e: unknown) => (e instanceof ApiError ? e.message : e instanceof Error ? e.message : String(e));
const STARTABLE = new Set(["not_started", "unavailable"]);

/** Investigations: a conversational workspace over TRACE's existing Gemini investigation.
 *  Sending a prompt for an incident starts that incident's investigation (POST /incidents/{id}/investigate) when it has not
 *  run, and the reply is the investigation the backend returns. The backend runs one structured investigation per incident
 *  and has no conversation endpoint, so free-text follow-ups are not answered; the page says so rather than pretend. */
export default function InvestigationsPage() {
  const router = useRouter(); const path = usePathname(); const q = useSearchParams();
  const qc = useQueryClient();
  const sel = q.get("i");
  const incidents = useIncidents();
  const ai = useAiStatus();
  const prompts = usePrompts();
  const [draft, setDraft] = useState("");
  const [pick, setPick] = useState<string | null>(null);
  const [attention, setAttention] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(true);
  const [mobileHistory, setMobileHistory] = useState(false);
  const composer = useRef<ComposerHandle>(null);

  const items = useMemo(() => incidents.data?.items ?? [], [incidents.data]);
  const ctx = sel ?? pick;
  const inv = useInvestigation(sel ?? "");
  const start = useMutation({
    mutationFn: (id: string) => api.startInvestigation(id),
    onSettled: () => { for (const k of ["investigation", "incident", "incidents", "evidence", "timeline", "rem"]) qc.invalidateQueries({ queryKey: [k] }); },
  });

  const open = (id: string | null) => { setMobileHistory(false); start.reset(); router.push(id ? `${path}?i=${id}` : path, { scroll: false }); };

  const blocked = ai.data && !ai.data.available ? "The AI model is not configured on the TRACE backend, so investigations cannot run. Nothing is simulated."
    : !ctx ? "Choose an incident: TRACE's Gemini investigation runs on one incident's evidence at a time."
    : sel && inv.data?.status === "completed" ? "This incident has been investigated. Follow-up questions are not answered yet: the TRACE backend runs one structured investigation per incident."
    : null;
  const busy = start.isPending || (!!sel && inv.data?.status === "running");

  const submit = async (text: string, incidentId: string | null) => {
    const t = text.trim();
    if (!t) return;
    if (!incidentId) { setAttention(true); return; }
    addPrompt(incidentId, t);
    setDraft(""); setAttention(false);
    if (incidentId !== sel) router.push(`${path}?i=${incidentId}`, { scroll: false });
    const view = await qc.fetchQuery({ queryKey: ["investigation", incidentId], queryFn: () => api.investigation(incidentId) }).catch(() => null);
    if (view && STARTABLE.has(view.status) && view.ai.available) start.mutate(incidentId);
  };
  const onSuggestion = (s: Suggestion) => {
    if (!ctx) { setDraft(s.prompt); setAttention(true); composer.current?.focus(); return; }
    if (blocked) { setDraft(s.prompt); return; }
    void submit(s.prompt, ctx);
  };

  const composerEl = (
    <PromptComposer ref={composer} value={draft} onChange={setDraft} onSubmit={() => void submit(draft, ctx)} busy={busy} blocked={blocked}
      incidents={items} incidentId={ctx} attention={attention && !ctx}
      onIncident={(id) => { setAttention(false); if (sel) open(id); else setPick(id); }} />
  );

  return (
    <div className="-mt-1 flex gap-5 lg:min-h-[calc(100vh-48px)]" data-testid="investigations">
      <aside className={cn("hidden shrink-0 lg:block", historyOpen ? "w-[264px]" : "w-11")}>
        <div className="sticky top-6 h-[calc(100vh-48px)]">
          <InvestigationHistory incidents={items} prompts={prompts} current={sel} onOpen={open} onNew={() => { setPick(null); open(null); }} collapsed={!historyOpen} onToggle={() => setHistoryOpen(!historyOpen)} />
        </div>
      </aside>

      <section aria-label="Investigation workspace" className="flex min-w-0 flex-1 flex-col">
        <div className="mb-2 flex items-center gap-2 lg:hidden">
          <button type="button" onClick={() => setMobileHistory(!mobileHistory)} aria-expanded={mobileHistory} className="inline-flex h-9 items-center gap-2 rounded-full border border-line px-3.5 text-[13px] text-muted"><HistoryIcon className="size-4" />History</button>
          {sel && <button type="button" onClick={() => open(null)} className="inline-flex h-9 items-center rounded-full bg-tint px-3.5 text-[13px]">New investigation</button>}
        </div>
        {mobileHistory && <div className="mb-4 max-h-[50vh] rounded-2xl border border-line bg-surface p-3 lg:hidden"><InvestigationHistory incidents={items} prompts={prompts} current={sel} onOpen={open} onNew={() => { setPick(null); open(null); }} collapsed={false} onToggle={() => setMobileHistory(false)} /></div>}

        {incidents.error ? <Problem error={incidents.error} /> : !sel ? (
          <div className="g-welcome-glow flex flex-1 flex-col justify-center rounded-3xl px-2 py-10 sm:px-6">
            <Welcome onPick={onSuggestion} available={ai.data?.available} model={ai.data?.model} />
            <div className="mx-auto mt-10 w-full max-w-[820px]">{composerEl}</div>
          </div>
        ) : (
          <Conversation id={sel} inv={inv.data} invError={inv.error} prompts={prompts[sel] ?? []} maxRounds={ai.data?.max_rounds}
            starting={start.isPending} startError={start.error ? errMsg(start.error) : null} onRetry={() => start.mutate(sel)} composer={composerEl} />
        )}
      </section>
    </div>
  );
}

function Conversation({ id, inv, invError, prompts, maxRounds, starting, startError, onRetry, composer }: {
  id: string; inv?: InvestigationView; invError: unknown; prompts: { text: string; at: string }[]; maxRounds?: number;
  starting: boolean; startError: string | null; onRetry: () => void; composer: React.ReactNode;
}) {
  const inc = useIncident(id);
  const ev = useEvidence(id);
  const rem = useRemediations(id);
  const index = useMemo(() => new Map<string, EvidenceItem>((ev.data?.evidence ?? []).map((e) => [e.evidence_id, e])), [ev.data]);
  const end = useRef<HTMLDivElement>(null);
  const status = inv?.status;
  // keep the latest message in view as the conversation grows or the investigation moves on
  useEffect(() => { end.current?.scrollIntoView({ block: "end", behavior: "smooth" }); }, [prompts.length, status, starting, id]);

  const d = inc.data;
  const firstRound = inv?.rounds[0];
  const turns = prompts.length ? prompts : firstRound ? [{ text: `Investigate ${id}`, at: firstRound.started_at }] : [];
  const lastError = inv?.rounds[inv.rounds.length - 1]?.error ?? inv?.ai.detail ?? "The investigation could not run.";

  return (
    <div className="flex flex-1 flex-col">
      <header className="mx-auto mb-6 w-full max-w-[820px] border-b border-line pb-4" data-testid="investigation-header">
        <div className="flex flex-wrap items-center gap-2 text-[12.5px]">
          <span className="id rounded-md bg-tint px-2 py-0.5 text-muted">{id}</span>
          {d && <IncidentState status={d.status} recovery={d.recovery_status} note={d.resolution_note} />}{d && <SeverityStatus severity={d.severity} />}
          <span className="inline-flex items-center gap-1.5 rounded-full bg-ai-soft px-2.5 py-0.5 font-semibold text-ai"><GeminiSparkle className={cn("size-3", status === "running" && "sparkle-glow")} />AI investigation{status ? ` · ${status.replace(/_/g, " ")}` : ""}</span>
        </div>
        <div className="mt-2 flex flex-wrap items-start justify-between gap-3">
          <h1 className="min-w-0 text-[20px] font-semibold leading-snug tracking-tight">{d?.title ?? id}</h1>
          <div className="flex gap-2">
            <Link href={`/evidence?incident=${id}`} className="btn btn-secondary h-9 rounded-full px-3.5"><FileSearch className="size-4" />Evidence</Link>
            <Link href={`/incidents/${id}`} className="btn btn-secondary h-9 rounded-full px-3.5"><ShieldAlert className="size-4" />Incident</Link>
          </div>
        </div>
      </header>

      <div className="mx-auto w-full max-w-[820px] flex-1 space-y-7 pb-8" aria-live="polite">
        {invError ? <Problem error={invError} /> : (
          <>
            {turns.map((p, i) => <UserMessage key={`${p.at}-${i}`} prompt={p} note={!prompts.length ? "started outside this browser" : i === 0 ? undefined : "this incident's investigation answers it"} />)}
            {!inv ? <div className="skeleton h-24 rounded-2xl" />
              : starting || status === "running" ? <Thinking inv={inv} evidenceCount={ev.data?.evidence.length ?? 0} maxRounds={maxRounds} />
              : startError ? <ErrorTurn message={startError} onRetry={onRetry} retrying={starting} />
              : status === "unavailable" ? <ErrorTurn message={lastError} onRetry={onRetry} retrying={starting} />
              : status === "completed" ? <InvestigationAnswer inv={inv} inc={d} index={index} remediations={rem.data ?? []} incident={id} />
              : !inv.ai.available ? <NoticeTurn>The AI model is not configured on the TRACE backend, so this incident cannot be investigated here. Its evidence is still available on the Evidence page.</NoticeTurn>
              : <NoticeTurn>This incident has not been investigated yet. Ask a question below, or pick a suggestion on a new investigation, and TRACE will gather metrics, logs, traces and cluster events and ask Gemini for evidence-backed causes. To choose exactly which telemetry sources are sent to Gemini, open the incident and use its Investigation tab; asking here sends all four.</NoticeTurn>}
          </>
        )}
        <div ref={end} />
      </div>

      <div className="sticky bottom-0 z-10 -mx-1 bg-gradient-to-t from-[#131314] from-70% to-transparent px-1 pb-4 pt-6">
        <div className="mx-auto w-full max-w-[820px]">{composer}</div>
      </div>
    </div>
  );
}
