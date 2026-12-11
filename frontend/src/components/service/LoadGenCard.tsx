"use client";
import { Card, Skeleton, Status } from "@/components/ui/primitives";
import { useLoadGen } from "@/lib/hooks";
import { ago, fmtNum } from "@/lib/utils";

/** The Online Boutique load generator: what it is configured to do and what it is actually doing. Simulated traffic, not real users. */
export function LoadGenCard() {
  const q = useLoadGen();
  const d = q.data;
  const l = d?.locust, p = d?.observed_by_prometheus;
  return (
    <Card title="Traffic generator" hint="Scripted shoppers that keep the demo store busy. This is simulated traffic, not real people." label="Load generator status">
      {q.isError ? <p className="text-[14px] text-dim">Unavailable: the TRACE API could not report the load generator.</p> : !d ? <Skeleton className="h-40" /> : (
        <div className="space-y-4" data-testid="loadgen">
          <p className="flex flex-wrap items-center gap-2 text-[14px]">
            <Status tone={d.state === "running" ? "ok" : d.state === "not_running" ? "crit" : "neutral"} pulse={d.state === "running"}>{d.state === "running" ? "Running" : d.state === "not_running" ? "Not running" : "Cannot be inspected"}</Status>
            {d.pod && <span className="t-meta">pod <span className="id">{d.pod.name}</span> · started {ago(d.pod.started_at)} · {d.pod.restarts} restart{d.pod.restarts === 1 ? "" : "s"}</span>}
          </p>
          {d.config && (
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-[13.5px]" data-testid="loadgen-config">
              <dt className="text-dim">Sends requests to</dt><dd><span className="id">{d.config.target ?? "unknown"}</span> <span className="t-meta">(the storefront, inside the cluster)</span></dd>
              <dt className="text-dim">Simulated users</dt><dd className="num font-semibold">{d.config.users ?? "unknown"}</dd>
              <dt className="text-dim">Users started per second</dt><dd className="num font-semibold">{d.config.spawn_rate_per_s ?? "unknown"}</dd>
            </dl>
          )}
          {l ? (
            <div data-testid="loadgen-traffic">
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                {[["Requests sent", fmtNum(l.requests_total, 0)], ["Request rate", `${fmtNum(l.current_rps, 1)}/s`], ["Failed", `${l.failure_pct}%`], ["Typical response", `${fmtNum(l.median_ms, 0)} ms`]].map(([k, v]) => (
                  <div key={k} className="rounded-xl bg-tint px-3.5 py-2.5"><div className="num text-[18px] font-bold leading-tight">{v}</div><div className="text-[12px] text-muted">{k}</div></div>))}
              </div>
              <details className="mt-3"><summary className="cursor-pointer text-[13px] text-accent">What it requests ({l.endpoints.length} endpoints)</summary>
                <ul className="mt-2 divide-y divide-line text-[13px]">{l.endpoints.slice(0, 12).map((e) => <li key={e.method + e.name} className="flex items-baseline justify-between gap-3 py-1"><span className="min-w-0 truncate"><span className="text-dim">{e.method}</span> {e.name}</span><span className="num shrink-0">{fmtNum(e.requests, 0)}</span></li>)}</ul></details>
              <p className="t-meta mt-2">{l.source}.</p>
            </div>
          ) : d.state === "running" && <p className="text-[13.5px] text-muted">No Locust statistics are in the pod log yet.</p>}
          {p && (
            <p className="rounded-xl border border-line px-3.5 py-2.5 text-[13.5px]" data-testid="loadgen-confirm">
              {p.state === "ok" && p.rps !== null ? <>Prometheus independently measures <b className="num font-semibold">{fmtNum(p.rps, 2)} requests/s</b> arriving at the frontend. That is what this traffic looks like to the monitoring, and it is why faults can be detected.</>
                : <span className="text-warn">{p.detail ?? "Prometheus could not confirm the traffic."}</span>}
            </p>
          )}
          {d.errors.length > 0 && <ul className="space-y-1 text-[13px] text-warn">{d.errors.map((e) => <li key={e}>{e}</li>)}</ul>}
          <p className="t-meta">Checked {ago(d.checked_at)}. Read-only: TRACE does not change the workload.</p>
        </div>
      )}
    </Card>
  );
}
