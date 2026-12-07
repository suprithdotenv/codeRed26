"use client";
import { Search } from "lucide-react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { useEvidence, useIncidents, useTopology } from "@/lib/hooks";
import { SOURCE_LABEL } from "@/lib/graph";
import { ago, cn } from "@/lib/utils";

/** Search over what TRACE actually holds: services, incidents, and (with an incident open on the map) its retrieved evidence.
 *  Choosing a result opens it in the Command Center. It does not answer free-form questions. */
export function GlobalSearch({ className }: { className?: string }) {
  const router = useRouter(); const path = usePathname(); const q = useSearchParams();
  const openInc = path === "/" ? q.get("i") : null;
  const topo = useTopology(); const incidents = useIncidents(); const ev = useEvidence(openInc);
  const [query, setQuery] = useState(""); const [open, setOpen] = useState(false); const [at, setAt] = useState(0);
  const ref = useRef<HTMLInputElement>(null);

  const go = (params: Record<string, string>) => { const n = new URLSearchParams(); if (openInc && !params.i) n.set("i", openInc); for (const [k, v] of Object.entries(params)) n.set(k, v); router.push(`/?${n}`); };
  const results = useMemo(() => {
    const t = query.trim().toLowerCase(); if (!t) return [];
    const out: { key: string; kind: string; label: string; sub?: string; run: () => void }[] = [];
    (topo.data?.nodes ?? []).filter((n) => n.label.toLowerCase().includes(t) || n.id.includes(t)).slice(0, 5).forEach((n) => out.push({ key: "s" + n.id, kind: "Service", label: n.label, sub: n.health, run: () => router.push(`/services/${n.id}${openInc ? `?i=${openInc}` : ""}`) }));
    (incidents.data?.items ?? []).filter((i) => (i.id + i.title + i.service).toLowerCase().includes(t)).slice(0, 4).forEach((i) => out.push({ key: "i" + i.id, kind: "Incident", label: `${i.id} ${i.title}`, sub: ago(i.first_detected_at), run: () => go({ i: i.id }) }));
    (ev.data?.evidence ?? []).filter((e) => e.content.toLowerCase().includes(t)).slice(0, 4).forEach((e) => out.push({ key: "e" + e.evidence_id, kind: "Evidence", label: e.content.slice(0, 80), sub: `${e.service ?? ""} · ${SOURCE_LABEL[e.source].short}`, run: () => e.service && router.push(`/services/${e.service}${openInc ? `?i=${openInc}` : ""}`) }));
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, topo.data, incidents.data, ev.data, openInc]);

  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      const typing = e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLSelectElement;
      if ((e.key === "k" && (e.ctrlKey || e.metaKey)) || (e.key === "/" && !typing)) { e.preventDefault(); ref.current?.focus(); }
    };
    window.addEventListener("keydown", h); return () => window.removeEventListener("keydown", h);
  }, []);
  const choose = (k: number) => { results[k]?.run(); setQuery(""); setOpen(false); ref.current?.blur(); };

  return (
    <div className={cn("relative", className)}>
      <label className="relative block"><span className="sr-only">Search services, incidents and evidence</span>
        <Search className="pointer-events-none absolute left-4 top-1/2 size-[18px] -translate-y-1/2 text-dim" />
        <input ref={ref} value={query} role="combobox" aria-expanded={open && results.length > 0} aria-controls="global-results" autoComplete="off"
          placeholder="Search services, incidents, evidence…"
          className="h-11 w-full rounded-xl border border-line bg-surface pl-11 pr-20 text-[14px] text-fg shadow-card placeholder:text-dim hover:border-line-strong"
          onChange={(e) => { setQuery(e.target.value); setOpen(true); setAt(0); }} onFocus={() => setOpen(true)} onBlur={() => setTimeout(() => setOpen(false), 120)}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") { e.preventDefault(); setAt((v) => Math.min(v + 1, results.length - 1)); }
            if (e.key === "ArrowUp") { e.preventDefault(); setAt((v) => Math.max(v - 1, 0)); }
            if (e.key === "Enter") choose(at);
            if (e.key === "Escape") { e.stopPropagation(); setOpen(false); (e.target as HTMLInputElement).blur(); }
          }} />
        <kbd className="pointer-events-none absolute right-3 top-1/2 hidden -translate-y-1/2 rounded-md border border-line bg-tint px-1.5 py-0.5 text-[11.5px] font-medium text-dim sm:block">Ctrl K</kbd>
      </label>
      {open && query.trim() && (
        <ul id="global-results" role="listbox" className="absolute z-50 mt-1.5 max-h-80 w-full overflow-y-auto rounded-xl border border-line bg-surface py-1.5 shadow-lift">
          {results.length === 0 ? <li className="px-4 py-2.5 text-[13px] text-muted">Nothing matches “{query}”.</li> : results.map((r, k) => (
            <li key={r.key} role="option" aria-selected={k === at}><button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => choose(k)}
              className={cn("flex w-full items-baseline gap-3 px-4 py-2 text-left text-[13.5px]", k === at && "bg-tint")}><span className="w-[58px] shrink-0 text-[12px] font-medium text-dim">{r.kind}</span><span className="min-w-0 flex-1 truncate">{r.label}</span><span className="shrink-0 text-[12px] text-dim">{r.sub}</span></button></li>))}
        </ul>
      )}
    </div>
  );
}
