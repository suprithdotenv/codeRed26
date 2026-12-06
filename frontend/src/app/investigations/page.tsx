"use client";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { InvestigationWorkspace } from "@/components/domain/investigation";
import { Empty, IncidentState, PageHead, Problem, SeverityStatus, Skeleton, Status } from "@/components/ui/primitives";
import { useAiStatus, useIncidents } from "@/lib/hooks";
import { bySeverityThenRecent } from "@/lib/incident";
import { cn, fmtTime } from "@/lib/utils";

export default function InvestigationsPage() {
  const router = useRouter();
  const path = usePathname();
  const q = useSearchParams();
  const { data, error, isLoading } = useIncidents();
  const ai = useAiStatus();
  const items = [...(data?.items ?? [])].sort(bySeverityThenRecent);
  const sel = q.get("i") ?? items.find((i) => i.status === "awaiting_review" || i.status === "investigating")?.id ?? items[0]?.id ?? null;
  const cur = items.find((i) => i.id === sel);

  return (
    <>
      <PageHead title="Investigations"
        lede={ai.data?.available ? `The model proposes causes and asks for more evidence, up to ${ai.data.max_rounds} rounds. TRACE checks every claim against the original records.` : "Causes proposed by the model, and the evidence that supports or contradicts them, with every claim checked against the original records."} />
      {error ? <Problem error={error} /> : isLoading ? <Skeleton className="h-72" /> : !items.length ? <Empty title="Nothing to investigate">Investigations start from incidents, and no incident has been recorded yet.</Empty> : (
        <div className="grid gap-10 lg:grid-cols-[280px_minmax(0,1fr)]">
          <nav aria-label="Incidents" className="lg:sticky lg:top-8 lg:self-start">
            <ul className="divide-y divide-line border-y border-line">
              {items.map((i) => (
                <li key={i.id}>
                  <button onClick={() => router.replace(`${path}?i=${i.id}`, { scroll: false })} aria-current={i.id === sel}
                    className={cn("block w-full px-3 py-3 text-left transition-colors", i.id === sel ? "bg-surface" : "hover:bg-tint")}>
                    <span className="block text-[14px] font-medium leading-snug">{i.title}</span>
                    <span className="mt-1 flex items-center justify-between gap-2"><span className="id text-dim">{i.id}</span><IncidentState status={i.status} /></span>
                  </button>
                </li>
              ))}
            </ul>
          </nav>
          <section aria-label="Investigation" className="min-w-0">
            {cur && (
              <>
                <header className="mb-8 border-b border-line pb-6">
                  <h2 className="font-display text-[22px] font-semibold leading-tight tracking-tight">{cur.title}</h2>
                  <p className="t-meta mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1"><SeverityStatus severity={cur.severity} /><span>Origin {cur.service}</span><span>First detected {fmtTime(cur.first_detected_at)}</span>
                    <Status tone={cur.engineer_decision === "confirm" || cur.engineer_decision === "correct" ? "ok" : "neutral"}>{cur.engineer_decision ? ({ confirm: "You confirmed it", correct: "You corrected it", reject: "You rejected it" } as Record<string, string>)[cur.engineer_decision] : "No decision yet"}</Status></p>
                  <Link href={`/incidents/${cur.id}`} className="mt-3 inline-block text-[13.5px] text-accent hover:underline">Open the full incident</Link>
                </header>
                <InvestigationWorkspace id={cur.id} />
              </>
            )}
          </section>
        </div>
      )}
    </>
  );
}
