"""Monitoring worker (PDF §4.6, §5): every poll_interval_s read aggregated metrics from Prometheus, run MAD+EWMA+rules,
and POST compact anomaly events to the FastAPI backend (the Phase 1 contract: /api/v1/incidents/events and
/api/v1/worker/heartbeat). It never reads log lines and never calls Gemini.

Run:  cd backend && .venv/bin/python -m app.worker           (needs the API on TRACE_API_URL and Prometheus reachable)
      .venv/bin/python -m app.worker --once                    (single poll, prints the signals; no events posted with --dry)"""
import argparse
import logging
import signal
import threading
import time
from datetime import datetime, timedelta, timezone

import httpx

from app.core.config import Settings, get_settings
from app.core.logging import configure_logging
from app.schemas.common import SourceState
from app.services import detection as det
from app.services import prom_rules
from app.services.prom import CATALOG, query_range
from app.services.topology import get_topology

log = logging.getLogger("trace.worker")
HISTORY_MIN = 60


def collect(s: Settings, now: datetime | None = None) -> tuple[dict[str, dict[str, list[tuple[datetime, float]]]], list[str]]:
    """metric -> service -> points, plus a list of per-metric problems (ERROR states). EMPTY is not an error."""
    end = now or datetime.now(timezone.utc)
    start = end - timedelta(minutes=HISTORY_MIN)
    data: dict[str, dict[str, list]] = {}
    problems: list[str] = []
    for name, m in CATALOG.items():
        r = query_range(s, m.promql, start, end, s.poll_interval_s)
        if r.state == SourceState.ERROR:
            problems.append(f"{name}: {r.detail}")
        data[name] = r.series
    return data, problems


def analyse(data: dict[str, dict[str, list]], services: list[str]) -> dict[str, list[det.Signal]]:
    """Run hybrid detection for each service. Returns only services with at least one non-normal signal."""
    out: dict[str, list[det.Signal]] = {}
    for svc in services:
        hist = {m: [v for _, v in data.get(m, {}).get(svc, [])] for m in CATALOG}
        latest = {m: (h[-1] if h else None) for m, h in hist.items()}
        rps = latest.get("throughput")
        base_rps = None
        if len(hist["throughput"]) >= det.MIN_BASELINE_POINTS:
            base_rps = det.compute_baseline(hist["throughput"][:-det.CONFIRM_CHECKS], CATALOG["throughput"].scale_floor)
            base_rps = base_rps.median if base_rps else None
        sigs = det.evaluate_rules(svc, latest, base_rps)
        ruled = {s.metric for s in sigs}
        for name in ("error_rate", "latency_p95", "cpu", "memory_pct"):
            if name in ruled or not hist[name]:
                continue
            sg = det.evaluate_metric(CATALOG[name], hist[name], rps)
            if sg.status == "anomalous":
                sigs.append(sg)
        if sigs:
            out[svc] = sigs
    return out


def to_event(s: Settings, svc: str, sg: det.Signal, now: datetime) -> dict:
    m = CATALOG[sg.metric]
    trig = "critical_rule" if sg.status == "rule" else "statistical"
    return {
        "service": svc, "environment": s.environment, "metric": sg.metric, "current_value": sg.current,
        "baseline": sg.baseline_median, "unit": m.unit, "trigger": trig, "rule": sg.rule,
        "mad_score": sg.z, "ewma_confirmed": sg.ewma_confirmed, "consecutive_checks": sg.consecutive or None,
        "severity": det.severity_for(sg), "detected_at": now.isoformat(), "window_seconds": 300,
        "description": f"{m.label}: {sg.detail or ('z=%.1f' % (sg.z or 0))}",
    }


def forward_prometheus_alerts(s: Settings, client: httpx.Client | None, dry: bool = False) -> dict:
    """Ask Prometheus which TRACE alert rules are firing and send each to the incident API. This is how a fault Prometheus has
    detected reaches TRACE. Returns what Prometheus said, so the caller knows whether the Prometheus path is healthy."""
    now = datetime.now(timezone.utc)
    answered, firing = prom_rules.firing_alerts(s)
    topo = get_topology()
    posted = []
    for a in firing:
        ev = prom_rules.to_event(s, a, now, topo.services)
        if ev is None:
            continue
        if dry or client is None:
            posted.append((ev, None))
            continue
        r = client.post(f"{s.trace_api_url}/api/v1/incidents/events", json=ev)
        posted.append((ev, r.status_code if r.status_code >= 400 else r.json().get("action")))
    return {"answered": answered, "firing": len(firing), "events": posted}


def poll_once(s: Settings, client: httpx.Client | None, dry: bool = False) -> dict:
    now = datetime.now(timezone.utc)
    topo = get_topology()
    data, problems = collect(s, now)
    seen_any = any(data[m] for m in data)
    results = analyse(data, list(topo.services))
    # A critical rule that Prometheus itself evaluates is reported by Prometheus (forward_prometheus_alerts), not twice.
    # If Prometheus does not answer or the rules are not loaded, TRACE's own copy of the rule still fires: detection never depends on one path.
    reachable, loaded, _ = prom_rules.loaded_rules(s)
    by_prom = {prom_rules.BY_ALERT[n].rule for n in loaded if n in prom_rules.BY_ALERT} if reachable else set()
    posted = []
    for svc, sigs in results.items():
        for sg in sigs:
            if sg.status == "rule" and sg.rule in by_prom:
                continue
            ev = to_event(s, svc, sg, now)
            if dry or client is None:
                posted.append((ev, None))
                continue
            r = client.post(f"{s.trace_api_url}/api/v1/incidents/events", json=ev)
            posted.append((ev, r.status_code if r.status_code >= 400 else r.json().get("action")))
    ok = seen_any and not problems
    err = None if ok else ("; ".join(problems) or "Prometheus returned no series for any metric (EMPTY)")
    if client is not None and not dry:
        client.post(f"{s.trace_api_url}/api/v1/worker/heartbeat", params={"ok": str(ok).lower(), **({"error": err} if err else {})})
        try:  # recovery lifecycle: quiet incidents start verification, incidents being verified are checked, healthy ones resolve
            client.post(f"{s.trace_api_url}/api/v1/incidents/lifecycle/sweep")
        except httpx.HTTPError as e:
            log.warning("recovery sweep failed", extra={"ctx": {"error": str(e)}})
    return {"ok": ok, "error": err, "events": posted, "signals": results}


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--once", action="store_true")
    ap.add_argument("--dry", action="store_true", help="evaluate and print, post nothing")
    args = ap.parse_args()
    s = get_settings()
    configure_logging(s.log_level)
    log.info("monitoring worker starting", extra={"ctx": {"interval_s": s.poll_interval_s, "api": s.trace_api_url}})
    stop = threading.Event()
    for sig in (signal.SIGTERM, signal.SIGINT):   # finish the current poll, then exit; never die mid-request
        signal.signal(sig, lambda *_: stop.set())
    with httpx.Client(timeout=15, headers={"Authorization": f"Bearer {s.api_token}"} if s.api_token else {}) as client:
        next_full = 0.0
        while not stop.is_set():
            started = time.monotonic()
            if started >= next_full:       # statistical detection, the rules Prometheus does not evaluate, heartbeat, recovery sweep
                next_full = started + s.poll_interval_s
                try:
                    res = poll_once(s, client, dry=args.dry)
                    log.info("poll complete", extra={"ctx": {"ok": res["ok"], "events": [(e["service"], e["metric"], a) for e, a in res["events"]],
                                                             "error": res["error"]}})
                except Exception as e:  # keep the worker alive; the heartbeat will show the failure
                    log.exception("poll failed")
                    if not args.dry:
                        try:
                            client.post(f"{s.trace_api_url}/api/v1/worker/heartbeat", params={"ok": "false", "error": str(e)[:300]})
                        except httpx.HTTPError:
                            pass
            try:                            # Prometheus alerts: every few seconds, so a fired alert is not held back by the 30 s poll
                fa = forward_prometheus_alerts(s, client, dry=args.dry)
                if fa["events"]:
                    log.info("prometheus alerts forwarded", extra={"ctx": {"events": [(e["service"], e["prometheus_alert"], a) for e, a in fa["events"]]}})
            except Exception:  # noqa: BLE001
                log.exception("prometheus alert forwarding failed")
            if args.once:
                return
            stop.wait(max(1.0, s.alert_poll_interval_s - (time.monotonic() - started)))
    log.info("monitoring worker stopped cleanly")


if __name__ == "__main__":
    main()
