"use client";
import Link from "next/link";
import { Bell } from "lucide-react";
import { useIncidents } from "@/lib/hooks";
import { isActive } from "@/lib/incident";
import { cn } from "@/lib/utils";

/** Active incidents, as a bell with a count. */
export function AlertBell({ className }: { className?: string }) {
  const incidents = useIncidents();
  const n = (incidents.data?.items ?? []).filter(isActive).length;
  return (
    <Link href="/incidents" aria-label={`Incidents, ${n} active`} className={cn("relative grid size-9 place-items-center rounded-xl border border-line bg-surface text-muted hover:border-aqua hover:text-fg", className)}>
      <Bell className="size-[18px]" />{n > 0 && <span className="absolute -right-1.5 -top-1.5 grid min-w-[18px] place-items-center rounded-full bg-crit px-1 text-[10.5px] font-bold leading-[18px] text-white ring-2 ring-bg">{n}</span>}
    </Link>
  );
}
