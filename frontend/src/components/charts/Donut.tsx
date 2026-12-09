"use client";
import type { ReactNode } from "react";
import { C } from "@/lib/palette";
import { cn } from "@/lib/utils";

export interface DonutPart { key: string; label: string; n: number; color: string }

/** A flat ring showing parts of a whole, drawn from counts. Zero parts take no arc but stay in the legend.
 *  With no data at all it draws an empty grey ring and says so; it never draws a full ring for nothing. */
export function Donut({ parts, size = 168, thickness = 22, center, label, legend = true, onPick, active, className }: {
  parts: DonutPart[]; size?: number; thickness?: number; center?: ReactNode; label: string; legend?: boolean;
  onPick?: (key: string) => void; active?: string | null; className?: string;
}) {
  const total = parts.reduce((a, p) => a + p.n, 0);
  const r = (size - thickness) / 2; const circ = 2 * Math.PI * r; const gap = total > 1 ? 2.5 : 0;
  const shown = parts.filter((p) => p.n > 0);
  const arcs = shown.map((p, i) => {
    const before = shown.slice(0, i).reduce((a, x) => a + (x.n / total) * circ, 0);
    return { ...p, dash: Math.max(0, (p.n / total) * circ - gap), off: -before };
  });
  return (
    <div className={cn("flex flex-wrap items-center gap-x-6 gap-y-4", className)}>
      <div className="relative shrink-0" style={{ width: size, height: size }}>
        <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} role="img" aria-label={`${label}: ${total ? parts.map((p) => `${p.n} ${p.label}`).join(", ") : "no data"}`}>
          <g transform={`rotate(-90 ${size / 2} ${size / 2})`}>
            <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={C.tint} strokeWidth={thickness} />
            {arcs.map((a) => (
              <circle key={a.key} cx={size / 2} cy={size / 2} r={r} fill="none" stroke={a.color} strokeWidth={active && active !== a.key ? thickness - 6 : thickness}
                strokeDasharray={`${a.dash} ${circ}`} strokeDashoffset={a.off} opacity={active && active !== a.key ? 0.45 : 1}
                className={onPick ? "cursor-pointer" : undefined} onClick={onPick ? () => onPick(a.key) : undefined} />
            ))}
          </g>
        </svg>
        <div className="pointer-events-none absolute inset-0 grid place-items-center text-center">{center ?? <div><div className="num text-[26px] font-bold leading-none">{total}</div><div className="t-meta mt-1">total</div></div>}</div>
      </div>
      {legend && (
        <ul className="min-w-[140px] flex-1 space-y-1.5 text-[13.5px]">
          {parts.map((p) => {
            const body = <><span className="size-2.5 shrink-0 rounded-sm" style={{ background: p.color }} /><span className="min-w-0 flex-1 truncate text-muted">{p.label}</span><b className="num font-semibold">{p.n}</b><span className="num w-10 text-right text-[12px] text-dim">{total ? `${Math.round((p.n / total) * 100)}%` : "—"}</span></>;
            return <li key={p.key}>{onPick ? <button type="button" onClick={() => onPick(p.key)} aria-pressed={active === p.key} className={cn("flex w-full items-center gap-2 rounded-lg px-1.5 py-0.5 text-left hover:bg-tint", active === p.key && "bg-mint")}>{body}</button> : <div className="flex items-center gap-2 px-1.5 py-0.5">{body}</div>}</li>;
          })}
        </ul>
      )}
    </div>
  );
}
