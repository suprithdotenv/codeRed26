"use client";
import Link from "next/link";
import { Activity, BarChart3, Box, ChevronDown, ExternalLink, FileText, Rocket, TriangleAlert } from "lucide-react";
import { useState, type ComponentType } from "react";
import type { EvidenceItem } from "@/lib/types";
import { cn, fmtNum, fmtTime, istText } from "@/lib/utils";

type Kind = { label: string; icon: ComponentType<{ className?: string; strokeWidth?: number }>; tone: string };
/** Source indicator by what the record is: logs, metrics, traces, Kubernetes events, deployments. */
function kindOf(r: EvidenceItem): Kind {
  if (r.source === "loki") return { label: "Log", icon: FileText, tone: "text-[#A1A1AA] bg-[#2a2b2e]" };
  if (r.source === "prometheus") return { label: "Metric", icon: BarChart3, tone: "text-[#14B8A6] bg-[#14b8a61f]" };
  if (r.source === "jaeger") return { label: "Trace", icon: Activity, tone: "text-[#60A5FA] bg-[#60a5fa1f]" };
  if (r.kind === "k8s_rollout") return { label: "Deployment", icon: Rocket, tone: "text-[#A78BFA] bg-[#a78bfa1f]" };
  return { label: "Kubernetes event", icon: Box, tone: "text-[#F59E0B] bg-[#f59e0b1f]" };
}

/** One cited record, exactly as ORBIT retrieved it. Opens in place; "Open in Evidence" goes to the original record. */
export function EvidenceCard({ id, rec, incident, against }: { id: string; rec?: EvidenceItem; incident: string; against?: boolean }) {
  const [open, setOpen] = useState(false);
  if (!rec) return (
    <li className="flex items-start gap-3 rounded-xl border border-crit/40 bg-crit-soft/40 px-3.5 py-3 text-[13px]" data-testid="evidence-card">
      <TriangleAlert className="mt-0.5 size-4 shrink-0 text-crit" />
      <span><span className="id text-fg">{id}</span> <span className="text-crit">does not exist in this incident&apos;s evidence. The model cited a record that was never retrieved.</span></span>
    </li>
  );
  const k = kindOf(rec); const Icon = k.icon;
  return (
    <li className={cn("rounded-xl border bg-tint/60 transition-colors", against ? "border-crit/35" : "border-line", open && "bg-tint")} data-testid="evidence-card">
      <button type="button" onClick={() => setOpen(!open)} aria-expanded={open} className="flex w-full items-start gap-3 px-3.5 py-3 text-left">
        <span className={cn("grid size-8 shrink-0 place-items-center rounded-lg", k.tone)}><Icon className="size-4" strokeWidth={1.9} /></span>
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[12.5px] text-dim">
            <span className="font-medium text-muted">{k.label}</span>{rec.service && <span className="text-fg">{rec.service}</span>}
            <span className="num">{fmtTime(rec.timestamp)}</span><span className="id">{rec.evidence_id}</span>
            <span className="num">relevance {rec.relevance.toFixed(2)}</span>
          </span>
          <span className={cn("mt-1 block font-mono text-[12.5px] leading-relaxed text-fg/90", !open && "line-clamp-2")}>{istText(rec.content)}</span>
        </span>
        <ChevronDown className={cn("mt-1 size-4 shrink-0 text-dim transition-transform", open && "rotate-180")} />
      </button>
      {open && (
        <div className="space-y-1.5 border-t border-line px-3.5 py-3 text-[12.5px]">
          {rec.value != null && <div><span className="text-dim">Value </span><span className="num">{fmtNum(rec.value, 3)} {rec.unit}</span></div>}
          {rec.trace_id && <div className="break-all"><span className="text-dim">Trace </span><span className="id">{rec.trace_id}</span></div>}
          {rec.query && <div className="break-all"><span className="text-dim">Query </span><span className="id">{rec.query}</span></div>}
          <div className="flex flex-wrap gap-4 pt-1">
            <Link href={`/evidence?incident=${incident}&ev=${rec.evidence_id}`} className="inline-flex items-center gap-1.5 font-medium text-accent hover:underline">Open in Evidence</Link>
            {rec.source_ref && <a href={rec.source_ref} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 text-accent hover:underline"><ExternalLink className="size-3.5" />Original record</a>}
          </div>
        </div>
      )}
    </li>
  );
}
