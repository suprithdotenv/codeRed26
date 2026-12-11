"use client";
import { AlertTriangle, Check, CircleDashed, Loader2, MessageSquarePlus, PauseCircle, Search, SendHorizontal, UserRound } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Card, Notice, Tag } from "@/components/ui/primitives";
import { Dialog } from "@/components/ui/Dialog";
import { SOURCE_LABEL, SOURCES } from "@/lib/graph";
import { api } from "@/lib/api";
import { useFollowUp, useIncidentMutation } from "@/lib/hooks";
import type { EngineerMessage, FollowUp, InvestigationView, RoundView, SourceName } from "@/lib/types";
import { cn, fmtTime } from "@/lib/utils";

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

function MessageCard({ m, answered }: { m: EngineerMessage; answered: boolean }) {
  return (
    <div className="mt-2 rounded-lg border border-line bg-tint/60 px-3.5 py-2.5 text-[13.5px]" data-testid="engineer-message" data-kind={m.kind}>
      <div className="flex flex-wrap items-center gap-x-2 text-[12px] text-dim"><UserRound className="size-3.5" aria-hidden /><b className="font-semibold uppercase tracking-wide text-fg">{m.actor} · {m.kind === "question" ? "question" : "added context"}</b><span className="num">{fmtTime(m.at)}</span>
        {m.kind === "question" && <span>{answered ? "answered below" : "waiting for Gemini"}</span>}{m.kind === "context" && <span>sent to Gemini with the next round</span>}</div>
      <p className="mt-1 whitespace-pre-wrap [overflow-wrap:anywhere]">{m.text}</p>
    </div>
  );
}

/** Talk to the investigation. A note is context for the next round and costs nothing; a question starts a real Gemini round (counted against the 3).
 *  The suggestions only fill the text box: nothing is sent, and nothing is ever answered, until the engineer presses send. */
function Composer({ id, f, running, onTelemetry }: { id: string; f: FollowUp; running: boolean; onTelemetry: () => void }) {
  const [text, setText] = useState(""); const [kind, setKind] = useState<"context" | "question">("question");
  const post = useIncidentMutation(id, (a: { kind: "context" | "question"; text: string }) => api.postMessage(id, a));
  const exhausted = f.can_request_more === false;
  const block = running ? "Gemini is working on a round." : f.hold ? `The investigation is ${f.hold}. Resume it to continue.` : kind === "question" && exhausted ? `All ${f.max_rounds} rounds are used, so Gemini cannot be asked again.` : null;
  const ok = !block && text.trim().length >= 3 && text.length <= 1000;
  const SUGGEST: { label: string; kind: "context" | "question"; text: string }[] = [
    { label: "Challenge this hypothesis", kind: "question", text: "Challenge your primary hypothesis: what is the strongest argument that it is wrong?" },
    { label: "Find contradictory evidence", kind: "question", text: "Which stored records, if any, contradict the primary hypothesis?" },
    { label: "Investigate an alternative cause", kind: "question", text: "Set the primary hypothesis aside and assess the most likely alternative cause from the evidence already stored." },
    { label: "Explain the supporting evidence", kind: "question", text: "Explain, record by record, why the cited evidence supports the root cause." },
    { label: "What evidence is missing?", kind: "question", text: "What evidence is missing that would confirm or rule out the root cause, and which source would hold it?" },
  ];
  const send = () => post.mutate({ kind, text: text.trim() }, { onSuccess: () => setText("") });
  return (
    <form className="mt-5 rounded-xl border border-line bg-surface p-4" data-testid="composer" onSubmit={(e) => { e.preventDefault(); if (ok && !post.isPending) send(); }}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="flex items-center gap-1.5 text-[13.5px] font-semibold"><MessageSquarePlus className="size-4 text-accent" aria-hidden />Tell Gemini or ask it something</h4>
        <div role="radiogroup" aria-label="Message type" className="inline-flex rounded-lg border border-line p-0.5 text-[12.5px]">
          {(["question", "context"] as const).map((k) => <button key={k} type="button" role="radio" aria-checked={kind === k} onClick={() => setKind(k)} data-testid={`composer-${k}`}
            className={cn("rounded-md px-2.5 py-1 font-medium", kind === k ? "bg-accent-soft text-accent" : "text-muted hover:text-fg")}>{k === "question" ? "Ask a question" : "Add context"}</button>)}
        </div>
      </div>
      <p className="mt-1 text-[12.5px] text-muted" data-testid="composer-explain">{kind === "question" ? "Starts a real Gemini round using the evidence already stored. It counts as one of the 3 rounds." : "Saved on the incident and sent with Gemini’s next round. It is context, not evidence, and does not start a round."}</p>
      <label className="sr-only" htmlFor={`msg-${id}`}>Message to Gemini</label>
      <textarea id={`msg-${id}`} className="input mt-2 min-h-20" maxLength={1000} value={text} onChange={(e) => setText(e.target.value)} data-testid="composer-text" placeholder={kind === "question" ? "Ask why a record supports a claim, or ask Gemini to look at an alternative…" : "Add what you know that the telemetry does not show…"} />
      <div className="mt-2 flex flex-wrap items-center gap-1.5" aria-label="Suggested messages">
        <span className="text-[12px] text-dim">Suggestions fill the box; only “Request more telemetry” opens a form. Nothing is sent until you confirm:</span>
        {SUGGEST.map((x) => <button key={x.label} type="button" title={x.text} onClick={() => { setKind(x.kind); setText(x.text); }} className="rounded-full border border-line px-2.5 py-1 text-[12px] text-muted hover:border-accent hover:text-accent" data-testid="composer-suggestion">{x.label}</button>)}
        <button type="button" onClick={onTelemetry} disabled={f.can_request_more === false || !!f.hold || running} className="rounded-full border border-dashed border-accent px-2.5 py-1 text-[12px] font-medium text-accent hover:bg-accent-soft disabled:opacity-50" data-testid="composer-telemetry"><Search className="mr-1 inline size-3" />Request more telemetry</button>
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <button type="submit" className="btn btn-primary" disabled={!ok || post.isPending} data-testid="composer-send"><SendHorizontal className="size-4" />{post.isPending ? "Sending…" : kind === "question" ? "Ask Gemini" : "Add context"}</button>
        <span className="t-meta">{block ?? `${text.length}/1000 · secrets are redacted before storage`}</span>
      </div>
      {post.error && <p role="alert" className="mt-2 text-[13px] text-crit" data-testid="composer-error">{errMsg(post.error)}</p>}
    </form>
  );
}

/** Animated "…" for work that is really happening. Shown only while the backend says a step is running; it never fakes a delay. */
export function Ellipsis() {
  return <span aria-hidden className="inline-flex w-5 justify-start" data-testid="ellipsis"><span className="animate-pulse">.</span><span className="animate-pulse [animation-delay:200ms]">.</span><span className="animate-pulse [animation-delay:400ms]">.</span></span>;
}

type Pending = FollowUp["pending"][number];
const SRC_NAME: Record<string, string> = { prometheus: "Prometheus metrics", loki: "Loki logs", jaeger: "Jaeger traces", kubernetes: "Kubernetes events" };
function what(p: { source: string; metric?: string | null; contains?: string | null; errors_only?: boolean | null }) {
  if (p.source === "prometheus") return `Prometheus metric ${p.metric ?? ""}`;
  if (p.source === "loki") return p.contains ? `Loki logs containing “${p.contains}”` : "Loki logs (error-like lines)";
  if (p.source === "jaeger") return p.errors_only ? "Jaeger traces with errors" : "Jaeger traces";
  return "Kubernetes events";
}
const win = (w?: { start: string; end: string } | null) => (w ? `${fmtTime(w.start)} to ${fmtTime(w.end)}` : "the incident window");

type Stage = { key: string; label: string; tone: "ok" | "warn" | "crit" | "neutral" | "ai" };
function stageOf(f: FollowUp, running: boolean, rounds: RoundView[], retry: boolean): Stage {
  if (running) return { key: "running", label: "Retrieving evidence and asking Gemini", tone: "ai" };
  if (f.hold) return { key: "held", label: f.hold === "deferred" ? "Investigation deferred" : "Investigation stopped", tone: "warn" };
  if (retry) return { key: "failed", label: "Gemini did not answer; evidence is kept", tone: "crit" };
  if (f.can_continue) return { key: "requested", label: "Evidence requested, waiting for you", tone: "warn" };
  if (f.rounds_used >= f.max_rounds) return { key: "limit", label: "Round limit reached", tone: "neutral" };
  return { key: "done", label: rounds.length ? "Investigation complete" : "Not started", tone: "ok" };
}

function RequestRow({ p, w, hypothesis }: { p: Pending; w?: FollowUp["window"]; hypothesis?: string }) {
  return (
    <li className="rounded-lg border border-line bg-surface px-3.5 py-3 text-[13.5px]" data-testid="pending-request">
      <div className="flex flex-wrap items-center gap-2"><b className="font-semibold">{what(p)}</b><span className="text-dim">· {p.service}</span>
        {p.origin === "engineer" && <Tag><UserRound className="mr-1 inline size-3" />Requested by you</Tag>}</div>
      <dl className="mt-1.5 grid gap-x-6 gap-y-1 text-[13px] sm:grid-cols-[auto_1fr]">
        <dt className="text-dim">Why</dt><dd>{p.reason}</dd>
        <dt className="text-dim">Source</dt><dd>{SRC_NAME[p.source]}, read-only</dd>
        <dt className="text-dim">Window</dt><dd className="num">{win(w)}</dd>
        <dt className="text-dim">Query</dt><dd className="id break-all" data-testid="pending-query">{p.source}({p.service}{p.metric ? `, metric=${p.metric}` : ""}{p.contains ? `, contains="${p.contains}"` : ""}{p.errors_only ? ", errors_only" : ""}; fixed template, read-only)</dd>
        {hypothesis && <><dt className="text-dim">Tests</dt><dd>The primary hypothesis: <b className="font-medium">{hypothesis}</b></dd></>}
      </dl>
    </li>
  );
}

/** Guided investigation: Gemini's requests, what will be queried, a timeline of every round, and the controls. Nothing shows as fetched until the backend says so. */
export function FollowUpPanel({ id, inv }: { id: string; inv: InvestigationView }) {
  const fu = useFollowUp(id);
  const qc = useQueryClient();
  const m = useIncidentMutation(id, () => api.runFollowUp(id));
  const hold = useIncidentMutation(id, (a: "defer" | "stop" | "resume") => api.investigationHold(id, a));
  const [confirm, setConfirm] = useState(false);
  const [manual, setManual] = useState(false);
  // The follow-up state (can more be asked, rounds used) is only true for the round that just finished: refetch the moment the investigation changes.
  useEffect(() => { qc.invalidateQueries({ queryKey: ["follow-up", id] }); }, [qc, id, inv.status, inv.rounds.length]);
  const sent = useRef(false);                         // synchronous guard: two clicks in one frame must not send two requests
  const running = !!inv.in_progress || m.isPending;
  const f = fu.data;
  const rounds = inv.rounds.filter((r) => r.status === "completed");
  const failed = inv.rounds.filter((r) => r.status !== "completed");
  if (!f) return null;
  const used = f.rounds_used;
  const retry = !!f.can_retry && !f.can_continue;
  const stage = stageOf(f, running, rounds, retry);

  const go = () => {
    if (sent.current) return;
    sent.current = true;
    setConfirm(false);
    qc.setQueryData<InvestigationView>(["investigation", id], (p) => (p ? { ...p, in_progress: true } : p));
    m.mutate(undefined, { onError: () => qc.invalidateQueries({ queryKey: ["investigation", id] }), onSettled: () => { sent.current = false; } });
  };

  return (
    <div data-testid="follow-up" id="follow-up" className="scroll-mt-4">
      <Card className="p-5">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
          <h3 className="text-[15px] font-semibold">Investigation rounds</h3>
          <span className="rounded-full border border-line px-2.5 py-0.5 text-[12.5px] font-medium" data-testid="round-indicator">Round {used} of {f.max_rounds}</span>
          <Tag tone={stage.tone === "ai" ? "neutral" : stage.tone} className="font-medium"><span data-testid="stage">{stage.label}</span></Tag>
        </div>

        {(rounds.length > 0) && (
          <ol className="relative mt-4 space-y-3 border-l border-line-strong pl-5" data-testid="round-history">
            {rounds.map((r, idx) => {
              const h = r.hypotheses[0];
              const prev = rounds[idx - 1];
              const fetched = prev?.evidence_requests.filter((q) => q.executed) ?? [];
              return (
                <li key={r.round} className="relative" data-testid="round-item" data-round={r.round}>
                  <span aria-hidden className="absolute -left-[27px] top-1.5 size-3 rounded-full border-2 border-accent bg-surface" />
                  {fetched.length > 0 && (
                    <div className="mb-2 text-[12.5px] text-muted" data-testid="round-fetched"><Check className="mr-1 inline size-3.5 text-ok" />Evidence retrieved after round {prev.round}: {fetched.reduce((n, q) => n + (q.records ?? 0), 0)} record(s){fetched.some((q) => q.evidence_ids?.length) ? <>, <span className="id">{fetched.flatMap((q) => q.evidence_ids ?? []).join(", ")}</span></> : ""}.</div>
                  )}
                  <details open className="rounded-lg border border-line px-3.5 py-3 text-[13.5px]">
                    <summary className="cursor-pointer list-none">
                      <span className="font-semibold">Round {r.round}</span>
                      <span className="ml-2 text-dim">{idx === 0 ? "Initial investigation" : r.trigger_message_id ? "Answer to your question (no new evidence fetched)" : "Hypothesis re-evaluated with new evidence"}</span>
                      <span className="num ml-2 text-[12px] text-dim">{fmtTime(r.started_at)}</span>
                      <span className="mt-0.5 block">{h ? <>Gemini’s view: <b className="font-medium">{h.cause}</b> <span className="text-dim">({h.confidence} confidence{h.service ? `, ${h.service}` : ""})</span></> : "No hypothesis returned."}</span>
                    </summary>
                    {r.engineer_answer && (
                      <div className="mt-2 rounded-lg border-l-2 border-ai bg-ai-soft/60 px-3.5 py-2.5" data-testid="engineer-answer">
                        <div className="text-[12px] font-semibold uppercase tracking-wide text-ai">Gemini’s answer to {r.trigger_message_id ? `your question #${r.trigger_message_id}` : "you"}</div>
                        <p className="mt-1 whitespace-pre-wrap text-[13.5px] [overflow-wrap:anywhere]">{r.engineer_answer}</p>
                      </div>
                    )}
                    {h && h.supporting_evidence.length > 0 && <p className="mt-2 text-[12.5px] text-dim">Evidence it relied on: {h.supporting_evidence.map((e) => <a key={e} href={`#ev-${e}`} className="id mr-1.5 text-evid hover:underline">{e}</a>)}</p>}
                    {r.evidence_requests.length > 0 ? (
                      <ul className="mt-2 space-y-1.5">
                        {r.evidence_requests.map((q, i) => {
                          const rq = q.request as { source?: string; service?: string; reason?: string };
                          return (
                            <li key={i} className="flex gap-2 text-muted">
                              {q.executed ? <Check className="mt-0.5 size-4 shrink-0 text-ok" /> : q.accepted ? <CircleDashed className="mt-0.5 size-4 shrink-0 text-dim" /> : <AlertTriangle className="mt-0.5 size-4 shrink-0 text-warn" />}
                              <span><b className="font-medium text-fg">{SOURCE_LABEL[rq.source as SourceName]?.short ?? rq.source} · {rq.service}</b> — {rq.reason}{" "}
                                {q.executed ? <span className="block text-ok">Retrieved {q.records ?? 0} record(s){q.evidence_ids?.length ? <>: <span className="id">{q.evidence_ids.join(", ")}</span></> : ""}.</span>
                                    : q.accepted ? <span className="block text-dim">Not fetched yet.</span> : <span className="block text-warn">Refused by the backend: {q.reason}.</span>}</span>
                            </li>
                          );
                        })}
                      </ul>
                    ) : <p className="mt-2 text-[13px] text-dim">Gemini requested no further evidence in this round.</p>}
                  </details>
                  {(f.messages ?? []).filter((x) => x.after_round === r.round).map((x) => <MessageCard key={x.id} m={x} answered={rounds.some((q) => q.trigger_message_id === x.id)} />)}
                </li>
              );
            })}
            {failed.map((r) => (
              <li key={`f${r.round}`} className="relative" data-testid="round-failed">
                <span aria-hidden className="absolute -left-[27px] top-1.5 size-3 rounded-full border-2 border-crit bg-surface" />
                <div className="rounded-lg border border-crit/30 px-3.5 py-3 text-[13.5px]"><b className="font-semibold">Round {r.round}</b> <span className="text-crit">failed</span>: {r.error ?? r.status}</div>
              </li>
            ))}
          </ol>
        )}

        {running ? (
          <div role="status" aria-live="polite" className="mt-4 flex items-center gap-2 rounded-lg bg-ai-soft/60 px-3.5 py-3 text-[14px]" data-testid="follow-up-running">
            <Loader2 className="size-4 animate-spin text-ai" /><span>Gemini is investigating<Ellipsis /> retrieving the evidence, then asking Gemini to refine its hypothesis.</span>
          </div>
        ) : f.can_continue ? (
          <div className="mt-5 rounded-lg border border-warn/30 bg-warn-soft/40 p-4" data-testid="follow-up-request">
            <div className="flex items-center gap-2 text-[14px] font-semibold"><Search className="size-4" />Gemini is requesting more evidence, not giving a final diagnosis</div>
            <p className="mt-1 text-[13px] text-muted">The evidence so far does not settle the question. These are the records it wants and why. Nothing is queried until you confirm.</p>
            <ul className="mt-3 space-y-2">{f.pending.map((p, i) => <RequestRow key={i} p={p} w={f.window} hypothesis={inv.hypotheses[0]?.cause} />)}</ul>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <button className="btn btn-primary h-auto whitespace-normal py-2 text-left" disabled={m.isPending} data-testid="fetch-followup" onClick={() => setConfirm(true)}><Search className="size-4" />Fetch requested evidence and continue investigation</button>
              {f.can_request_more && <button className="btn btn-secondary" onClick={() => setManual(true)} data-testid="request-different">Request different evidence</button>}
            </div>
            <p className="t-meta mt-1.5">Read-only queries. The next round is {used + 1} of {f.max_rounds}.</p>
          </div>
        ) : retry ? (
          <div className="mt-4" data-testid="follow-up-retry">
            <Notice tone="warn"><span className="text-[13px]">{f.blocked_reason}</span></Notice>
            <button className="btn btn-primary mt-3" disabled={m.isPending} data-testid="retry-followup" onClick={() => m.mutate()}>Retry Gemini’s answer</button>
          </div>
        ) : (
          <div className="mt-4 flex flex-wrap items-center gap-3" data-testid="follow-up-closed-row">
            <p className="text-[13.5px] text-muted" data-testid="follow-up-closed">No further evidence will be fetched: {f.blocked_reason ?? "nothing is pending"}.</p>
            {f.can_request_more && !f.hold && <button className="btn btn-secondary btn-sm" onClick={() => setManual(true)} data-testid="request-more">Request more evidence</button>}
          </div>
        )}

        {f.rejected.length > 0 && !running && <div className="mt-3"><Notice tone="warn"><span className="text-[13px]">{f.rejected.length} of Gemini’s requests were refused by the backend (outside the incident’s scope, source or catalog), for example: {f.rejected[0].reason}.</span></Notice></div>}

        {!running && used > 0 && (f.can_continue || f.hold) && (
          <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-line pt-3" data-testid="follow-up-hold">
            {f.hold ? <><PauseCircle className="size-4 text-warn" /><button className="btn btn-secondary btn-sm" disabled={hold.isPending} onClick={() => hold.mutate("resume")} data-testid="hold-resume">Resume investigation</button></>
              : <><button className="btn btn-secondary btn-sm" disabled={hold.isPending} onClick={() => hold.mutate("defer")} data-testid="hold-defer">Defer</button>
                <button className="btn btn-secondary btn-sm" disabled={hold.isPending} onClick={() => hold.mutate("stop")} data-testid="hold-stop">Stop investigation</button></>}
            {f.hold && <span className="t-meta">{f.hold === "deferred" ? "Deferred: nothing will be fetched until you resume." : "Stopped by you. Earlier rounds are kept; resume to continue."}</span>}
          </div>
        )}
        {rounds.length > 0 && <Composer id={id} f={f} running={running} onTelemetry={() => setManual(true)} />}
        {hold.error && <p role="alert" className="mt-2 text-[13px] text-crit">{errMsg(hold.error)}</p>}
        {m.error && <p role="alert" className="mt-3 text-[13px] text-crit" data-testid="follow-up-error">{errMsg(m.error)} <button className="underline" onClick={() => m.mutate()}>Retry</button></p>}
      </Card>

      <Dialog open={confirm} onClose={() => setConfirm(false)} title="Fetch the requested evidence?" testId="fetch-dialog">
        <p className="text-[13.5px] text-muted">TRACE will run exactly these read-only queries, store the results under new evidence IDs, and send them to Gemini together with its earlier conclusions. Round {used + 1} of {f.max_rounds}.</p>
        <ul className="mt-3 space-y-1.5 text-[13.5px]" data-testid="fetch-plan">{f.pending.map((p, i) => <li key={i} className="rounded bg-tint px-3 py-2"><b className="font-medium">{what(p)}</b> · {p.service}<span className="block text-[12.5px] text-dim num">{win(f.window)}</span></li>)}</ul>
        <div className="mt-4 flex justify-end gap-2">
          <button className="btn btn-secondary" onClick={() => setConfirm(false)}>Cancel</button>
          <button className="btn btn-primary" onClick={go} data-testid="confirm-fetch">Fetch and continue</button>
        </div>
      </Dialog>
      <ManualRequest id={id} f={f} open={manual} onClose={() => setManual(false)} />
    </div>
  );
}

/** The engineer asks for evidence Gemini did not request. The backend applies the same validation as for Gemini's own requests. */
export function ManualRequest({ id, f, open, onClose, onDone }: { id: string; f: FollowUp; open: boolean; onClose: () => void; onDone?: () => void }) {
  const [source, setSource] = useState<SourceName>("loki");
  const [service, setService] = useState("");
  const [reason, setReason] = useState("");
  const [contains, setContains] = useState("");
  const [metric, setMetric] = useState("error_rate");
  const [errorsOnly, setErrorsOnly] = useState(false);
  const qc = useQueryClient();
  const send = useIncidentMutation(id, () => api.requestEvidence(id, [{ source, service, reason, ...(source === "loki" && contains ? { contains } : {}), ...(source === "prometheus" ? { metric } : {}), ...(source === "jaeger" ? { errors_only: errorsOnly } : {}) }]));
  const svc = service || f.scope_services?.[0] || "";
  const ok = reason.trim().length >= 10 && !!svc && (source !== "loki" || !contains || /^[A-Za-z0-9 _.:/=-]{2,60}$/.test(contains));
  const plan = `${what({ source, metric, contains: contains || null, errors_only: errorsOnly })} · ${svc} · ${win(f.window)}`;
  const submit = () => send.mutate(undefined, { onSuccess: () => { qc.setQueryData<InvestigationView>(["investigation", id], (p) => (p ? { ...p, in_progress: true } : p)); onClose(); onDone?.(); } });
  return (
    <Dialog open={open} onClose={onClose} title="Request more evidence" testId="manual-dialog" wide>
      <p className="text-[13.5px] text-muted">Ask TRACE for telemetry Gemini did not request. The backend checks the request, retrieves real records, gives them evidence IDs, and Gemini then re-evaluates its conclusion. Round {f.rounds_used + 1} of {f.max_rounds}.</p>
      <fieldset className="mt-3"><legend className="field-label">Telemetry source</legend>
        <div className="mt-1 flex flex-wrap gap-2" role="radiogroup" aria-label="Telemetry source">{SOURCES.map((s) => (
          <button key={s} type="button" role="radio" aria-checked={source === s} onClick={() => setSource(s)} data-testid={`mr-source-${s}`}
            className={cn("rounded-md border px-3 py-1.5 text-[13px]", source === s ? "border-accent bg-accent-soft font-medium" : "border-line hover:border-line-strong")}>{SRC_NAME[s]}</button>))}</div></fieldset>
      <fieldset className="mt-3"><legend className="field-label">Service</legend>
        <div className="mt-1 flex flex-wrap gap-2" role="radiogroup" aria-label="Service">{(f.scope_services ?? []).map((s) => (
          <button key={s} type="button" role="radio" aria-checked={svc === s} onClick={() => setService(s)} data-testid={`mr-service-${s}`}
            className={cn("rounded-md border px-2.5 py-1 text-[13px]", svc === s ? "border-accent bg-accent-soft font-medium" : "border-line hover:border-line-strong")}>{s}</button>))}</div></fieldset>
      {source === "loki" && <label className="mt-3 block"><span className="field-label">Log text to look for (optional)</span><input className="input" value={contains} onChange={(e) => setContains(e.target.value)} placeholder="e.g. deadline exceeded" data-testid="mr-contains" /></label>}
      {source === "prometheus" && <fieldset className="mt-3"><legend className="field-label">Metric</legend><div className="mt-1 flex flex-wrap gap-2" role="radiogroup" aria-label="Metric">{(f.metrics ?? []).map((x) => (
        <button key={x} type="button" role="radio" aria-checked={metric === x} onClick={() => setMetric(x)} className={cn("rounded-md border px-2.5 py-1 text-[13px]", metric === x ? "border-accent bg-accent-soft font-medium" : "border-line hover:border-line-strong")}>{x}</button>))}</div></fieldset>}
      {source === "jaeger" && <label className="mt-3 flex items-center gap-2 text-[13.5px]"><input type="checkbox" checked={errorsOnly} onChange={(e) => setErrorsOnly(e.target.checked)} />Only traces that contain errors</label>}
      <label className="mt-3 block"><span className="field-label">Why do you need it? (at least 10 characters; sent to Gemini)</span><input className="input" value={reason} onChange={(e) => setReason(e.target.value)} data-testid="mr-reason" /></label>
      <div className="mt-3 rounded bg-tint px-3 py-2 text-[13px]" data-testid="mr-plan"><b className="font-medium">Will query:</b> {plan}</div>
      {send.error && <p role="alert" className="mt-2 text-[13px] text-crit" data-testid="mr-error">{errMsg(send.error)}</p>}
      <div className="mt-4 flex justify-end gap-2">
        <button className="btn btn-secondary" onClick={onClose}>Cancel</button>
        <button className="btn btn-primary" disabled={!ok || send.isPending} onClick={submit} data-testid="mr-submit">{send.isPending ? "Starting…" : "Fetch evidence and continue"}</button>
      </div>
    </Dialog>
  );
}
