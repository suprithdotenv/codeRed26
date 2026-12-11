"use client";
import Link from "next/link";
import { Bell } from "lucide-react";
import { useIncidents } from "@/lib/hooks";
import { isActive, isLive } from "@/lib/incident";
import { cn } from "@/lib/utils";

/** Open incidents, as a bell. The badge is red and counts the incidents alerting now; when none is alerting but some are still
 *  open (quiet: recovered, awaiting an engineer) it shows their count in a neutral colour, so the bell never says "alert" about a
 *  service that has recovered. */
export function AlertBell({ className }: { className?: string }) {
  const incidents = useIncidents();
  const open = (incidents.data?.items ?? []).filter(isActive);
  const live = open.filter(isLive).length;
  const quiet = open.length - live;
  const n = live || quiet;
  return (
    <Link href={live ? "/incidents?activity=live" : "/incidents"} aria-label={`Incidents: ${live} live, ${quiet} quiet`}
      className={cn("relative grid size-9 place-items-center rounded-xl border border-line bg-surface text-muted hover:border-aqua hover:text-fg", className)}>
      <Bell className="size-[18px]" />
      {n > 0 && <span className={cn("absolute -right-1.5 -top-1.5 grid min-w-[18px] place-items-center rounded-full px-1 text-[10.5px] font-bold leading-[18px] text-white ring-2 ring-bg", live ? "bg-crit" : "bg-line-strong")}>{n}</span>}
    </Link>
  );
}
