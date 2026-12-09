"use client";
import { useSyncExternalStore } from "react";

/** What the engineer typed when starting an investigation, kept in this browser so the conversation can be reopened.
 *  The backend runs one structured Gemini investigation per incident and has no conversation store, so these prompts
 *  are not sent to the model; the page says so wherever they are shown. */
export type Prompt = { text: string; at: string };
type Store = Record<string, Prompt[]>;

const KEY = "trace.investigation.prompts.v1";
const EMPTY: Store = {};
let cache: Store | null = null;
const listeners = new Set<() => void>();

function read(): Store {
  if (cache) return cache;
  try { cache = JSON.parse(localStorage.getItem(KEY) ?? "{}") as Store; } catch { cache = {}; }
  return cache;
}
function write(next: Store) {
  cache = next;
  try { localStorage.setItem(KEY, JSON.stringify(next)); } catch { /* storage full or blocked: keep in memory */ }
  listeners.forEach((l) => l());
}
const subscribe = (l: () => void) => {
  listeners.add(l);
  const onStorage = (e: StorageEvent) => { if (e.key === KEY) { cache = null; l(); } };
  window.addEventListener("storage", onStorage);
  return () => { listeners.delete(l); window.removeEventListener("storage", onStorage); };
};

export function usePrompts(): Store {
  return useSyncExternalStore(subscribe, read, () => EMPTY);
}
export function addPrompt(incidentId: string, text: string) {
  const s = read();
  write({ ...s, [incidentId]: [...(s[incidentId] ?? []), { text, at: new Date().toISOString() }].slice(-20) });
}
