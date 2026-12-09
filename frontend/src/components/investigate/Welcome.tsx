"use client";
import { GitCompareArrows, HeartPulse, Rocket, Search, type LucideIcon } from "lucide-react";
import { GeminiSparkle } from "@/components/ui/icons";

export type Suggestion = { id: string; title: string; text: string; prompt: string; icon: LucideIcon };
export const SUGGESTIONS: Suggestion[] = [
  { id: "root", title: "Find root cause", icon: Search, text: "Identify the likely source of an incident using correlated system evidence.",
    prompt: "Find the root cause of this incident using the correlated evidence." },
  { id: "health", title: "Analyse service health", icon: HeartPulse, text: "Investigate latency, CPU, memory, errors and service dependencies.",
    prompt: "Analyse the health of the affected services: latency, CPU, memory, errors and their dependencies." },
  { id: "deploy", title: "Investigate deployment", icon: Rocket, text: "Correlate recent deployments and configuration changes with system failures.",
    prompt: "Check whether a recent deployment or configuration change lines up with this failure." },
  { id: "compare", title: "Compare hypotheses", icon: GitCompareArrows, text: "Evaluate competing explanations using supporting and contradicting evidence.",
    prompt: "Compare the competing explanations for this incident, with the evidence for and against each." },
];

export function SuggestionCard({ s, onPick }: { s: Suggestion; onPick: (s: Suggestion) => void }) {
  const Icon = s.icon;
  return (
    <button type="button" onClick={() => onPick(s)} data-testid="suggestion"
      className="group flex h-full flex-col gap-2.5 rounded-2xl border border-[#35363A] bg-[#1E1F20] p-4 text-left transition-[background-color,border-color] duration-150 hover:border-[#8B8CF7]/60 hover:bg-[#252628] focus-visible:border-[#8B8CF7]">
      <span className="grid size-8 place-items-center rounded-lg bg-[#252628] text-[#A1A1AA] transition-colors group-hover:bg-[#25253b] group-hover:text-[#8B8CF7]"><Icon className="size-4" strokeWidth={1.9} /></span>
      <span className="text-[14px] font-semibold text-fg">{s.title}</span>
      <span className="text-[13px] leading-snug text-muted">{s.text}</span>
    </button>
  );
}

export function Welcome({ onPick, available, model }: { onPick: (s: Suggestion) => void; available: boolean | undefined; model?: string | null }) {
  return (
    <div className="mx-auto w-full max-w-[860px] text-center" data-testid="welcome">
      <span className="inline-flex items-center gap-2 rounded-full border border-[#35363A] bg-[#1E1F20] px-3 py-1 text-[12.5px] text-muted">
        <GeminiSparkle className="size-3.5 text-ai" />TRACE AI{available === false ? " · model not configured" : model ? ` · ${model}` : ""}
      </span>
      <h1 className="g-text-ai mt-5 text-[40px] font-semibold leading-tight tracking-tight sm:text-[48px]">Let&apos;s investigate.</h1>
      <p className="mx-auto mt-3 max-w-[560px] text-[16px] leading-relaxed text-muted">Understand incidents, trace failures, and uncover root causes with evidence-backed AI analysis.</p>
      <div className="mt-9 grid grid-cols-1 gap-3 text-left sm:grid-cols-2 xl:grid-cols-4">{SUGGESTIONS.map((s) => <SuggestionCard key={s.id} s={s} onPick={onPick} />)}</div>
    </div>
  );
}
