import type { Alert, ClaimOutcome, EvidenceItem, IncidentDetail, ServiceNode, SourceName, Topology } from "./types";

/** Pure graph helpers for the Command Center. Nothing here invents a relationship: every output is a function of
 *  the topology, the incident's alerts and the retrieved evidence returned by the API. */

export const NODE_W = 196;
export const NODE_H = 48;
const RX = 250, RY = 152;       // first ring around the hub, in graph units

export const ms = (iso: string) => { const t = Date.parse(iso); return Number.isFinite(t) ? t : 0; };

/** Hub-and-spoke layout, derived only from the dependency edges.
 *  The most-connected caller is the hub; its callees form a ring, ordered to keep services that call each other adjacent;
 *  services reached only through the ring sit outside it, next to their callers; pure clients sit to the left of the hub. Returns node CENTRES. */
export function layoutTopology(t: Topology): Record<string, { x: number; y: number }> {
  const ids = t.nodes.map((n) => n.id);
  const out = (id: string) => t.edges.filter((e) => e.source === id).map((e) => e.target);
  const inn = (id: string) => t.edges.filter((e) => e.target === id).map((e) => e.source);
  const linked = (a: string, b: string) => t.edges.some((e) => (e.source === a && e.target === b) || (e.source === b && e.target === a));
  const pos: Record<string, { x: number; y: number }> = {};
  if (!ids.length) return pos;
  const hub = [...ids].sort((a, b) => out(b).length - out(a).length || a.localeCompare(b))[0];
  pos[hub] = { x: 0, y: 0 };
  const ring = out(hub).filter((id) => id !== hub);
  const n = ring.length;
  const ang: Record<string, number> = {};
  if (n) {
    const aff = (id: string) => ring.filter((o) => o !== id && linked(id, o)).length;
    const anchor = [...ring].sort((a, b) => aff(b) - aff(a) || a.localeCompare(b))[0];
    const rest = ring.filter((r) => r !== anchor).sort();
    const cyc = (i: number, j: number) => { const d = Math.abs(i - j); return Math.min(d, n - d); };
    const cost = (order: string[]) => { let c = 0; for (let i = 0; i < order.length; i++) for (let j = i + 1; j < order.length; j++) if (linked(order[i], order[j])) c += cyc(i, j); return c; };
    let best = [anchor, ...rest];
    if (rest.length <= 7) {
      let bestCost = cost(best);
      const permute = (arr: string[], k: number) => {
        if (k === arr.length) { const o = [anchor, ...arr]; const c = cost(o); if (c < bestCost) { bestCost = c; best = o; } return; }
        for (let i = k; i < arr.length; i++) { [arr[k], arr[i]] = [arr[i], arr[k]]; permute(arr, k + 1); [arr[k], arr[i]] = [arr[i], arr[k]]; }
      };
      permute([...rest], 0);
    }
    best.forEach((id, k) => { const a = -Math.PI / 2 + (k * 2 * Math.PI) / n; ang[id] = a; pos[id] = { x: Math.cos(a) * RX, y: Math.sin(a) * RY }; });
  }
  // services reached only through the ring: outside it, at the mean angle of their callers, siblings fanned apart
  const placed = () => new Set(Object.keys(pos));
  const outer = ids.filter((id) => !placed().has(id) && inn(id).some((c) => ang[c] !== undefined));
  const byParent: Record<string, string[]> = {};
  outer.forEach((id) => { const ps = inn(id).filter((c) => ang[c] !== undefined); const key = ps.map((p) => p).sort().join("|"); (byParent[key] ??= []).push(id); });
  for (const [key, kids] of Object.entries(byParent)) {
    const ps = key.split("|"); const x = ps.reduce((a, p) => a + Math.cos(ang[p]), 0), y = ps.reduce((a, p) => a + Math.sin(ang[p]), 0);
    const mean = Math.atan2(y, x);
    const base = { x: Math.cos(mean) * RX * 1.5, y: Math.sin(mean) * RY * 1.42 };
    // fan siblings apart along the tangent so they never overlap
    const tx = -Math.sin(mean) * 1, ty = Math.cos(mean) * 0.45; const tl = Math.hypot(tx, ty) || 1;
    const gap = Math.abs(ty / tl) > 0.7 ? NODE_H + 34 : NODE_W + 26;
    kids.sort().forEach((id, k) => { const o = (k - (kids.length - 1) / 2) * gap; pos[id] = { x: base.x + (tx / tl) * o, y: base.y + (ty / tl) * o }; ang[id] = mean; });
  }
  // pure clients of the hub sit in the bottom-left corner, clear of every dependency line
  const clients = ids.filter((id) => !placed().has(id) && out(id).includes(hub));
  clients.forEach((id, k) => (pos[id] = { x: -RX * 1.3, y: RY * 1.3 + k * (NODE_H + 30) }));
  // anything else (disconnected) in a row underneath
  ids.filter((id) => !placed().has(id)).forEach((id, k) => (pos[id] = { x: -RX + k * (NODE_W + 24), y: RY * 2.6 }));
  return pos;
}

export type Direction = "up" | "down" | "both";
/** Services within `hops` calls of `id`: up follows callers, down follows callees. */
export function reach(t: Topology, id: string, dir: Direction, hops: number): Set<string> {
  const seen = new Set([id]);
  let frontier = [id];
  for (let h = 0; h < hops; h++) {
    const next: string[] = [];
    for (const n of frontier) for (const e of t.edges) {
      if ((dir !== "up") && e.source === n && !seen.has(e.target)) { seen.add(e.target); next.push(e.target); }
      if ((dir !== "down") && e.target === n && !seen.has(e.source)) { seen.add(e.source); next.push(e.source); }
    }
    frontier = next;
  }
  return seen;
}

/** The services an incident involves: its own, its related services and every service with one of its alerts. */
export function incidentMembers(inc: IncidentDetail | undefined): Set<string> {
  if (!inc) return new Set();
  return new Set([inc.service, ...inc.related_services, ...inc.downstream_affected, ...inc.alerts.map((a) => a.service)]);
}

/** Replay window: from five minutes before the first alert to the last update. */
export function replayWindow(alerts: Alert[], lastUpdated: string) {
  const times = alerts.map((a) => ms(a.detected_at)).filter(Boolean);
  if (!times.length) return null;
  const first = Math.min(...times);
  const end = Math.max(Math.max(...times), ms(lastUpdated), first + 60_000);
  return { start: first - 5 * 60_000, end, first };
}

/** When each service first alerted in this incident (ms). Services without an alert of their own are absent. */
export function firstAlertByService(alerts: Alert[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const a of alerts) { const t = ms(a.detected_at); if (t && (out[a.service] === undefined || t < out[a.service])) out[a.service] = t; }
  return out;
}

export const SOURCE_LABEL: Record<SourceName, { short: string; long: string; unit: string }> = {
  prometheus: { short: "Metrics", long: "Metrics (Prometheus)", unit: "metric" },
  loki: { short: "Logs", long: "Logs (Loki)", unit: "log line" },
  jaeger: { short: "Traces", long: "Traces (Jaeger)", unit: "trace" },
  kubernetes: { short: "Cluster events", long: "Cluster events (Kubernetes)", unit: "event" },
};
export const SOURCES: SourceName[] = ["prometheus", "loki", "jaeger", "kubernetes"];

export type EvidenceMark = "retrieved" | "verified" | "contradicted" | "unchecked";
/** Per (service, source) group: how many records, and what the model's claims did with them. Without claims every group is just "retrieved". */
export function groupEvidence(items: EvidenceItem[], outcomes: Record<string, ClaimOutcome[]> | null) {
  const groups: Record<string, Partial<Record<SourceName, { n: number; mark: EvidenceMark }>>> = {};
  for (const e of items) {
    if (!e.service) continue;
    const g = ((groups[e.service] ??= {})[e.source] ??= { n: 0, mark: outcomes ? "unchecked" : "retrieved" });
    g.n++;
    if (outcomes) {
      const o = outcomes[e.evidence_id];
      if (o?.includes("CONTRADICTED")) g.mark = "contradicted";
      else if (o?.includes("VERIFIED") && g.mark !== "contradicted") g.mark = "verified";
    }
  }
  return groups;
}

/** The sentence at the top of the screen, derived only from node health flags. */
export function headline(nodes: ServiceNode[]): { text: string; lede: string } {
  const label = (n: ServiceNode) => n.label;
  const list = (xs: string[]) => (xs.length <= 2 ? xs.join(" and ") : `${xs.slice(0, 2).join(", ")} and ${xs.length - 2} more`);
  const failing = nodes.filter((n) => n.health === "failing");
  const degraded = nodes.filter((n) => n.health === "degraded");
  const origins = nodes.filter((n) => n.is_suspected_origin);
  const affected = nodes.filter((n) => n.is_downstream_affected && !n.is_suspected_origin);
  if (!nodes.length) return { text: "Loading the system", lede: "" };
  if (!failing.length && !degraded.length) return { text: "Every service is healthy.", lede: "Nothing is alerting. Select a service to see how it connects." };
  const lead = failing.length ? failing : degraded;
  const text = `${list(lead.map(label))} ${lead.length === 1 ? "is" : "are"} ${failing.length ? "failing" : "degraded"}.`;
  const rest = degraded.filter((n) => !lead.includes(n));
  const parts: string[] = [];
  if (affected.length) parts.push(`${list(affected.map(label))} ${affected.length === 1 ? "is" : "are"} affected`);
  else if (rest.length) parts.push(`${list(rest.map(label))} ${rest.length === 1 ? "is" : "are"} degraded`);
  const lede = (origins.length && origins.length !== lead.length ? `Likely origin${origins.length > 1 ? "s" : ""}: ${list(origins.map(label))}. ` : "") + (parts.length ? parts.join(". ") + "." : "");
  return { text, lede };
}

/** Order the nodes of one layer to keep calls short: same-layer calls first (brute force on small layers), then by where their callers sit. */
export function orderLayers(t: Topology, layerOf: (n: ServiceNode) => string): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  const rowOf = Object.fromEntries(t.nodes.map((n) => [n.id, layerOf(n)]));
  const layers = ["entry", "application", "supporting"];
  const xs: Record<string, number> = {};
  for (const L of layers) {
    let ids = t.nodes.filter((n) => rowOf[n.id] === L).map((n) => n.id).sort();
    const same = t.edges.filter((e) => rowOf[e.source] === L && rowOf[e.target] === L);
    if (same.length && ids.length <= 7) {
      const cost = (o: string[]) => same.reduce((a, e) => a + Math.abs(o.indexOf(e.source) - o.indexOf(e.target)), 0);
      let best = ids, bc = cost(ids);
      const perm = (arr: string[], k: number) => { if (k === arr.length) { const c = cost(arr); if (c < bc) { bc = c; best = [...arr]; } return; } for (let i = k; i < arr.length; i++) { [arr[k], arr[i]] = [arr[i], arr[k]]; perm(arr, k + 1); [arr[k], arr[i]] = [arr[i], arr[k]]; } };
      perm([...ids], 0); ids = best;
    } else if (L !== "entry") {
      const bary = (id: string) => { const ps = t.edges.filter((e) => e.target === id && xs[e.source] !== undefined).map((e) => xs[e.source]); return ps.length ? ps.reduce((a, b) => a + b, 0) / ps.length : 99; };
      ids = [...ids].sort((a, b) => bary(a) - bary(b) || a.localeCompare(b));
    }
    ids.forEach((id, i) => (xs[id] = (i + 0.5) / ids.length));
    out[L] = ids;
  }
  // the entry row sits above whatever it calls
  out.entry = out.entry ?? [];
  return out;
}
