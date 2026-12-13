import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export const cn = (...i: ClassValue[]) => twMerge(clsx(i));

/** Every time on screen is shown in India Standard Time (Asia/Kolkata, UTC+5:30, no daylight saving).
 *  Stored and API times stay UTC; only display goes through these helpers. */
export const TZ = "IST";
const IST_OFFSET_MS = 330 * 60_000;

/** The instant as an ISO-shaped string on the IST wall clock, "YYYY-MM-DDTHH:MM:SS.mmm" (no zone suffix). Display only. */
export function istIso(t: string | number | Date) {
  return new Date(new Date(t).getTime() + IST_OFFSET_MS).toISOString().slice(0, 23);
}

/** "HH:MM:SS IST", or "YYYY-MM-DD HH:MM:SS IST" with the date. */
export function fmtTime(iso?: string | null, withDate = false) {
  if (!iso) return "—";
  const d = istIso(iso);
  return withDate ? `${d.slice(0, 10)} ${d.slice(11, 19)} ${TZ}` : `${d.slice(11, 19)} ${TZ}`;
}

export function ago(iso?: string | null) {
  if (!iso) return "never";
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return `${Math.round(s)}s ago`;
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  if (s < 86400) return `${Math.round(s / 3600)}h ago`;
  return `${Math.round(s / 86400)}d ago`;
}

export function fmtNum(v: number | null | undefined, digits = 1) {
  if (v === null || v === undefined || Number.isNaN(v)) return "—";
  return Math.abs(v) >= 1000 ? v.toLocaleString("en", { maximumFractionDigits: 0 }) : v.toFixed(digits);
}

export function fmtDur(s: number | null | undefined) {
  if (s == null) return "—";
  if (s >= 3600) return `${Math.floor(s / 3600)}h ${Math.round((s % 3600) / 60)}m`;
  if (s >= 60 && Math.round(s) % 60 === 0) return `${Math.round(s) / 60} min`;
  return s >= 60 ? `${Math.floor(s / 60)}m ${Math.round(s % 60)}s` : `${Math.round(s)}s`;
}

/** Age of an ISO time as a short phrase, e.g. "12 min". */
export function span(iso?: string | null, until?: string | null) {
  if (!iso) return "—";
  const s = Math.max(0, ((until ? new Date(until).getTime() : Date.now()) - new Date(iso).getTime()) / 1000);
  return fmtDur(s);
}

/** Display only: rewrites every UTC ISO timestamp inside a piece of text ("2026-12-13T07:32:58Z") as IST. Stored text is never changed. */
export function istText(s?: string | null) {
  if (!s) return s ?? "";
  return s.replace(/(\d{4}-\d\d-\d\d)T(\d\d:\d\d:\d\d)(?:\.\d+)?(?:Z|\+00:00)/g, (m) => `${istIso(m).slice(0, 10)} ${istIso(m).slice(11, 19)} ${TZ}`);
}
