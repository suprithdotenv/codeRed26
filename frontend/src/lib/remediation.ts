import type { Remediation } from "./types";

export type ActionClass = { kind: "investigation" | "config" | "restart" | "rollback" | "scale"; label: string; disruptive: boolean; note: string };

/** What KIND of action a recommendation is, read from the command the safety gate already parsed (kubectl scale / rollout restart / rollout undo / set resources / set env). */
export function classify(r: Pick<Remediation, "command">): ActionClass {
  const c = (r.command ?? "").trim();
  if (!c) return { kind: "investigation", label: "Investigation only", disruptive: false, note: "No cluster change is proposed." };
  if (/rollout\s+restart/.test(c)) return { kind: "restart", label: "Restart (potentially disruptive)", disruptive: true, note: "Pods are replaced one by one; capacity dips while they restart." };
  if (/rollout\s+undo/.test(c)) return { kind: "rollback", label: "Rollback to an earlier revision (potentially disruptive)", disruptive: true, note: "Returns the deployment to a previous revision and restarts its pods." };
  if (/\bscale\b/.test(c)) return { kind: "scale", label: "Scale change", disruptive: /--replicas[= ]0\b/.test(c), note: /--replicas[= ]0\b/.test(c) ? "Scaling to zero stops the service." : "Changes the number of running replicas." };
  if (/\bset\s+(resources|env)\b/.test(c)) return { kind: "config", label: "Configuration change (restarts pods)", disruptive: true, note: "Changing the pod template triggers a rolling restart." };
  return { kind: "config", label: "Configuration change", disruptive: false, note: "" };
}

/** Parsed proposal: the target resource and the proposed value, from the command text (the backend validated it). */
export function target(r: Pick<Remediation, "command">): { resource: string | null; service: string | null; proposed: string | null } {
  const c = r.command ?? "";
  const m = c.match(/(?:deployment|deploy)[/ ]+([a-z0-9-]+)/);
  const service = m?.[1] ?? null;
  const replicas = c.match(/--replicas[= ](\d+)/)?.[1];
  const limits = c.match(/--limits[= ](\S+)/)?.[1];
  const env = c.match(/\b([A-Z][A-Z0-9_]+=\S*)/)?.[1];
  const proposed = replicas ? `replicas: ${replicas}` : limits ? `limits: ${limits}` : env ? `env: ${env}` : /rollout\s+restart/.test(c) ? "same pod template, new pods" : /rollout\s+undo/.test(c) ? "previous revision" : null;
  return { resource: service ? `Deployment/${service}` : null, service, proposed };
}

/** A rollback TRACE can actually derive: only from the configuration the dry run READ. Otherwise there is none to show. */
export function rollback(r: Pick<Remediation, "command" | "dry_run">): { text: string; derived: boolean } | null {
  const cur = r.dry_run.current as Record<string, unknown> | undefined;
  const t = target(r);
  const c = r.command ?? "";
  if (!t.service || !cur) return null;
  if (/\bscale\b/.test(c) && cur.replicas != null) return { text: `kubectl scale deployment/${t.service} --replicas=${cur.replicas}`, derived: true };
  if (/set\s+resources/.test(c) && cur.limits && Object.keys(cur.limits as object).length) {
    const l = cur.limits as Record<string, string>;
    return { text: `kubectl set resources deployment/${t.service} --limits=${Object.entries(l).map(([k, v]) => `${k}=${v}`).join(",")}`, derived: true };
  }
  if (/set\s+(env|resources)/.test(c) && cur.revision != null) return { text: `kubectl rollout undo deployment/${t.service} --to-revision=${cur.revision}`, derived: true };
  if (/rollout\s+restart/.test(c)) return { text: "A restart changes no configuration, so there is nothing to undo. If the new pods misbehave, `kubectl rollout undo` returns to the previous revision.", derived: false };
  return null;
}

/** Current-versus-proposed rows. "Current" comes only from what the dry run read from the cluster; if it was not read the cell says so. */
export function compare(r: Pick<Remediation, "command" | "dry_run">): { field: string; current: string; proposed: string }[] {
  const cur = (r.dry_run.current ?? {}) as Record<string, unknown>;
  const t = target(r); const c = r.command ?? "";
  const show = (v: unknown) => (v == null ? "not read" : typeof v === "object" ? Object.entries(v as object).map(([k, x]) => `${k}=${x}`).join(", ") || "none set" : String(v));
  const rows: { field: string; current: string; proposed: string }[] = [{ field: "Resource", current: t.resource ?? "n/a", proposed: t.resource ?? "n/a" }];
  if (/\bscale\b/.test(c)) rows.push({ field: "Replicas", current: show(cur.replicas), proposed: c.match(/--replicas[= ](\d+)/)?.[1] ?? "?" });
  else if (/set\s+resources/.test(c)) rows.push({ field: "Resource limits", current: show(cur.limits), proposed: c.match(/--limits[= ](\S+)/)?.[1] ?? "?" });
  else if (/set\s+env/.test(c)) rows.push({ field: "Environment", current: "not read by the dry run", proposed: t.proposed?.replace(/^env: /, "") ?? "?" });
  else if (/rollout\s+restart/.test(c)) rows.push({ field: "Pods", current: cur.available != null ? `${cur.available} available, revision ${show(cur.revision)}` : "not read", proposed: "replaced one by one; same configuration" });
  else if (/rollout\s+undo/.test(c)) rows.push({ field: "Revision", current: show(cur.revision), proposed: "the previous revision" });
  if (cur.image != null) rows.push({ field: "Image", current: show(cur.image), proposed: "unchanged" });
  return rows;
}
