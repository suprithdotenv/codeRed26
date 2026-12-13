"use client";
import { Check, ChevronDown, Copy } from "lucide-react";
import { useState, type ReactNode } from "react";
import { cn, istIso } from "@/lib/utils";
import type { ExplorerState } from "@/lib/types";

/** One stable colour per service, so a service looks the same in the waterfall, the journey and the log filters. */
const PALETTE = ["#2dd4bf", "#60a5fa", "#a78bfa", "#f59e0b", "#f472b6", "#4ade80", "#fb923c", "#22d3ee", "#e879f9", "#a3e635", "#f87171", "#94a3b8"];
export const SERVICE_ORDER = ["frontend", "checkoutservice", "paymentservice", "productcatalogservice", "currencyservice", "emailservice", "recommendationservice", "cartservice", "shippingservice", "adservice", "redis-cart", "loadgenerator"];
export function serviceColor(name: string): string {
  const i = SERVICE_ORDER.indexOf(name);
  if (i >= 0) return PALETTE[i % PALETTE.length];
  let h = 0;
  for (const c of name) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return PALETTE[h % PALETTE.length];
}
export const pretty = (s: string | null | undefined) => (s ?? "").replace(/service$/, "").replace(/-/g, " ").replace(/^./, (c) => c.toUpperCase()) || "—";

/** 1_234 µs -> "1.23 ms". Traces are recorded in microseconds. */
export function fmtUs(us: number): string {
  if (us < 1000) return `${Math.round(us)} µs`;
  if (us < 1_000_000) return `${(us / 1000).toFixed(us < 10_000 ? 2 : 1)} ms`;
  return `${(us / 1_000_000).toFixed(2)} s`;
}
/** Clock time in IST (no suffix), "HH:MM:SS" or with milliseconds. */
export const ist = (iso?: string | null, ms = false) => (iso ? istIso(iso).slice(11, ms ? 23 : 19) : "—");

export const STATE_TONE: Record<ExplorerState, { dot: string; text: string; word: string }> = {
  ok: { dot: "bg-ok", text: "text-ok", word: "Receiving data" },
  degraded: { dot: "bg-warn", text: "text-warn", word: "Partly degraded" },
  empty: { dot: "bg-warn", text: "text-warn", word: "No data in this window" },
  error: { dot: "bg-crit", text: "text-crit", word: "Not answering" },
};

export function StateDot({ state, pulse }: { state: ExplorerState; pulse?: boolean }) {
  const t = STATE_TONE[state];
  return <span className={cn("inline-block size-2.5 rounded-full", t.dot, pulse && state === "ok" && "animate-pulse")} aria-hidden />;
}

export function CopyButton({ text, label }: { text: string; label: string }) {
  const [done, setDone] = useState(false);
  return (
    <button type="button" aria-label={done ? `Copied ${label}` : `Copy ${label}`} title={done ? "Copied" : "Copy"}
      onClick={() => { void navigator.clipboard?.writeText(text).then(() => { setDone(true); setTimeout(() => setDone(false), 1500); }); }}
      className="inline-grid size-7 place-items-center rounded-md text-dim hover:bg-hover hover:text-fg">
      {done ? <Check className="size-3.5 text-ok" /> : <Copy className="size-3.5" />}
    </button>
  );
}

/** The raw query behind a number: for advanced users, collapsed by default so judges are not buried in PromQL. */
export function QueryDetails({ title = "Show the query", language, query, children }: { title?: string; language: string; query: string; children?: ReactNode }) {
  return (
    <details className="group text-[12.5px]">
      <summary className="flex cursor-pointer list-none items-center gap-1 text-dim hover:text-fg"><ChevronDown className="size-3.5 transition-transform group-open:rotate-180" />{title}</summary>
      <div className="mt-1.5 rounded-lg bg-tint p-2.5">
        <div className="mb-1 flex items-center justify-between gap-2 text-[11.5px] uppercase tracking-wide text-dim"><span>{language}</span><CopyButton text={query} label={`${language} query`} /></div>
        <code className="id block whitespace-pre-wrap break-all text-[12px] leading-relaxed text-fg">{query}</code>
        {children}
      </div>
    </details>
  );
}

/** Plain-English explainer shown under each tab's title. */
export function Explainer({ question, children }: { question: string; children: ReactNode }) {
  return (
    <div className="rounded-card border border-line bg-surface px-5 py-4">
      <div className="text-[15px] font-semibold text-fg">{question}</div>
      <p className="mt-1 max-w-3xl text-[13.5px] leading-relaxed text-muted">{children}</p>
    </div>
  );
}
