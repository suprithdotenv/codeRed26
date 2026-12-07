"""Command-line telemetry verification. Runs real queries against the configured backends (TRACE_*_URL / .env).

  cd backend
  .venv/bin/python -m app.telemetry.verify                         # health + per-service coverage table
  .venv/bin/python -m app.telemetry.verify health --json           # same, as JSON
  .venv/bin/python -m app.telemetry.verify workloads               # nodes / deployments / pods / warnings
  .venv/bin/python -m app.telemetry.verify events --service paymentservice --minutes 120
  .venv/bin/python -m app.telemetry.verify fault --experiment EXP-003       # window + target from the experiment history
  .venv/bin/python -m app.telemetry.verify fault --scenario cpu_stress --service checkoutservice --minutes 10
  .venv/bin/python -m app.telemetry.verify fault --scenario pod_failure --service paymentservice \\
        --start 2026-12-06T15:00:00Z --end 2026-12-06T15:08:00Z

Exit codes: 0 = OK (or fault observed), 1 = problems found (or fault not observed / inconclusive), 2 = bad arguments."""
from __future__ import annotations

import argparse
import sys
from datetime import datetime, timedelta, timezone

from app.core.config import get_settings
from app.schemas.common import SourceState
from app.services.topology import get_topology
from app.telemetry import faults, health, kubernetes
from app.telemetry.config import get_telemetry_config
from app.telemetry.http import ReadOnlyHttp

MARK = {"ok": "ok", "missing": "MISSING", "expected_missing": "n/a", "unknown": "?"}


def _time(v: str) -> datetime:
    t = datetime.fromisoformat(v.replace("Z", "+00:00"))
    return t if t.tzinfo else t.replace(tzinfo=timezone.utc)


def _print_health(r) -> None:
    print(f"TRACE telemetry health  {r.generated_at:%Y-%m-%d %H:%M:%S}Z   overall: {r.overall}\n")
    for src in r.sources:
        print(f"[{src.state:7}] {src.source}" + (f"   ({src.endpoint})" if src.endpoint else ""))
        for c in src.checks:
            extra = f"  {c.latency_ms:.0f} ms" if c.latency_ms is not None else ""
            # informational checks do not count towards the header, so they must not look like a hidden failure
            label = "info" if c.informational else str(c.state)
            print(f"    {label:7} {c.name:18} {c.detail}{extra}")
    cols = ("container_metrics", "pod_state", "span_metrics", "traces", "logs")
    print("\nPer-service signal coverage   (n/a = not instrumented, expected; ? = source unavailable)")
    print(f"  {'service':24}" + "".join(f"{c:>18}" for c in cols))
    for row in r.services:
        print(f"  {row.service:24}" + "".join(f"{MARK[getattr(row, c)]:>18}" for c in cols))
    notes = [(row.service, n) for row in r.services for n in row.notes if n.startswith("logs:")]
    for svc, n in notes:
        print(f"    {svc}: {n}")
    if r.problems:
        print("\nProblems:")
        for p in r.problems:
            print(f"  - {p}")


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(prog="python -m app.telemetry.verify", description=__doc__.split("\n")[0])
    sub = ap.add_subparsers(dest="cmd")
    h = sub.add_parser("health", help="source health and per-service coverage (default)")
    h.add_argument("--json", action="store_true")
    w = sub.add_parser("workloads", help="Kubernetes nodes, deployments, pods, warnings")
    w.add_argument("--json", action="store_true")
    e = sub.add_parser("events", help="Kubernetes events stored in Loki")
    e.add_argument("--service", required=True)
    e.add_argument("--minutes", type=int, default=60)
    f = sub.add_parser("fault", help="check that an injected fault shows up in telemetry")
    f.add_argument("--experiment", help="Admin Control Center experiment id (EXP-001): supplies scenario, service, start, end")
    f.add_argument("--scenario", type=faults.scenario_id, choices=sorted(faults.SCENARIOS))
    f.add_argument("--service")
    f.add_argument("--start", type=_time, help="experiment start (ISO 8601)")
    f.add_argument("--end", type=_time, help="experiment end (default now)")
    f.add_argument("--minutes", type=int, default=10, help="window when --start is omitted")
    f.add_argument("--json", action="store_true")
    args = ap.parse_args(argv)
    cmd = args.cmd or "health"

    s, cfg, topo = get_settings(), get_telemetry_config(), get_topology()
    with ReadOnlyHttp(timeout=s.source_probe_timeout_s * 3) as http:
        if cmd == "health":
            r = health.check_telemetry(s, cfg, list(topo.services), http)
            print(r.model_dump_json(indent=2)) if getattr(args, "json", False) else _print_health(r)
            return 0 if r.overall == SourceState.OK else 1
        if cmd == "workloads":
            r = kubernetes.workloads(s, http)
            if args.json:
                print(r.model_dump_json(indent=2))
            else:
                print(f"[{r.state}] {r.detail}")
                for d in r.deployments:
                    print(f"  {'ok ' if d.healthy else 'BAD'} {d.name:24} {d.available}/{d.desired} available  rev {d.revision}")
                for p in r.pods:
                    flag = p.waiting_reason or p.last_termination_reason or ""
                    print(f"  pod {p.name:48} {p.phase:9} ready={p.ready!s:5} restarts={p.restarts} {flag}")
                for ev in r.warning_events[:15]:
                    print(f"  ! {ev.at:%H:%M:%S} {ev.reason:18} {ev.object}: {ev.message[:100]}")
            return 0 if r.state == SourceState.OK else 1
        if cmd == "events":
            end = datetime.now(timezone.utc)
            out = kubernetes.event_history(s, cfg, http, args.service, end - timedelta(minutes=args.minutes), end)
            print(f"[{out.state}] {out.detail}\n  query: {out.query}")
            for rec in out.records:
                print(f"  {rec.timestamp:%Y-%m-%d %H:%M:%S}  {rec.content}")
            return 0 if out.state in (SourceState.OK, SourceState.SAMPLED) else 1
        try:
            if args.experiment:
                from app.db.session import SessionLocal
                with SessionLocal() as db:
                    scenario, service, start, end = faults.experiment_window(db, args.experiment)
                end = end or datetime.now(timezone.utc)
            else:
                if not (args.scenario and args.service):
                    raise ValueError("pass --experiment, or --scenario and --service")
                scenario, service = args.scenario, args.service
                end = args.end or datetime.now(timezone.utc)
                start = args.start or end - timedelta(minutes=args.minutes)
            r = faults.verify_fault(s, cfg, topo, http, scenario, service, start, end)
        except ValueError as ex:
            print(f"error: {ex}", file=sys.stderr)
            return 2
        if args.json:
            print(r.model_dump_json(indent=2))
        else:
            print(f"{r.scenario} on {r.service}  {r.window_start:%H:%M:%S}-{r.window_end:%H:%M:%S}Z  ->  {r.verdict.upper()}")
            print(f"  {r.summary}")
            for c in r.checks:
                mark = {True: "YES", False: "no ", None: " ? "}[c.observed]
                print(f"  [{mark}] {c.service:24} {c.signal:18} {c.source:18} {c.detail}")
        return 0 if r.verdict == "observed" else 1


if __name__ == "__main__":
    sys.exit(main())
