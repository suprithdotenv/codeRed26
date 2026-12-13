"use client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { api } from "@/lib/api";
import type { LiveState } from "@/lib/types";

/** One WebSocket for the whole app, owned by this provider (created once, never per render).
 *  Events are a hint that something changed; the REST resources stay authoritative. So on every (re)connect, and for every event, the affected
 *  queries are refetched, and a client that missed events is correct without replaying anything. Events carry a `seq`, and a repeat is ignored. */
export type LiveStatus = "connecting" | "live" | "reconnecting" | "offline";
export type LiveEvent = { seq: number; event_type: string; timestamp: string; [k: string]: unknown };
type Ctx = { status: LiveStatus; lastEvent: LiveEvent | null; state: LiveState | null; lastSeq: number };
const LiveCtx = createContext<Ctx>({ status: "connecting", lastEvent: null, state: null, lastSeq: 0 });
export const useLive = () => useContext(LiveCtx);

// which cached resources an event type makes stale
const TOUCHES: Record<string, string[]> = {
  "service.health.changed": ["topology", "overview", "incidents", "incident", "service"],
  "incident.created": ["incidents", "incident", "overview", "topology"],
  "incident.updated": ["incidents", "incident", "overview", "topology"],
  "incident.acknowledged": ["incidents", "incident"],
  "incident.dismissed": ["incidents", "incident"],
  "incident.resolved": ["incidents", "incident", "overview", "topology"],
  "incident.recovery.changed": ["incidents", "incident", "recovery", "overview", "topology"],
  "fault.injected": ["admin", "live", "topology"],
  "experiment.updated": ["admin", "live"],
  "service.recovered": ["admin", "topology", "overview", "incidents", "live"],
  "injection.progress": ["live", "admin", "incidents", "incident", "overview", "topology"],
  "impact.reached": ["live"], "impact.phase": ["live"], "impact.ended": ["live"],
};

const WS_OFF = process.env.NEXT_PUBLIC_LIVE_WS === "off";   // inlined at build time

export function LiveProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const [status, setStatus] = useState<LiveStatus>(WS_OFF ? "offline" : "connecting");
  const [lastEvent, setLastEvent] = useState<LiveEvent | null>(null);
  const [lastSeq, setLastSeq] = useState(0);
  const seq = useRef(0);
  const state = useQuery({ queryKey: ["live"], queryFn: api.liveState, refetchInterval: (q) => (q.state.data?.propagation ? 3000 : 20_000) });

  useEffect(() => {
    // A host that cannot proxy WebSockets (Vercel rewrites) sets NEXT_PUBLIC_LIVE_WS=off. The page then relies on polling alone, which every
    // view already does, and says so instead of showing "Reconnecting" forever.
    if (typeof WebSocket === "undefined" || WS_OFF) return;
    let ws: WebSocket | null = null, timer: ReturnType<typeof setTimeout> | undefined, tries = 0, closed = false;
    const resync = () => { qc.invalidateQueries(); };    // the REST state is the truth after any gap
    const open = () => {
      setStatus(tries ? "reconnecting" : "connecting");
      const url = `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/api/v1/ws${seq.current ? `?since=${seq.current}` : ""}`;
      ws = new WebSocket(url);
      ws.onopen = () => { tries = 0; setStatus("live"); };
      ws.onmessage = (m) => {
        let ev: LiveEvent;
        try { ev = JSON.parse(m.data); } catch { return; }
        if (ev.event_type === "hello") { if (ev.resync || seq.current === 0 || (ev.last_seq as number) < seq.current) { seq.current = ev.last_seq as number; setLastSeq(seq.current); resync(); } else resync(); return; }
        if (ev.event_type === "ping") return;
        if (typeof ev.seq !== "number" || ev.seq <= seq.current) return;      // duplicate or replay: already processed
        seq.current = ev.seq; setLastSeq(ev.seq); setLastEvent(ev);
        for (const k of TOUCHES[ev.event_type] ?? []) qc.invalidateQueries({ queryKey: [k] });
      };
      ws.onclose = () => {
        if (closed) return;
        setStatus("reconnecting");
        const wait = Math.min(15_000, 500 * 2 ** Math.min(tries++, 5));
        timer = setTimeout(open, wait);
      };
      ws.onerror = () => ws?.close();
    };
    open();
    return () => { closed = true; clearTimeout(timer); ws?.close(); };
  }, [qc]);

  const value = useMemo(() => ({ status, lastEvent, state: state.data ?? null, lastSeq }), [status, lastEvent, state.data, lastSeq]);
  return <LiveCtx.Provider value={value}>{children}</LiveCtx.Provider>;
}
