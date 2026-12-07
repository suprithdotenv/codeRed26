"""Did an injected fault actually show up in real telemetry?

Member 1's Admin Control Center injects one of five predefined faults. After (or during) the experiment this module
checks the signals that fault must produce, using the existing read-only adapters (app/services/adapters.py) for
metrics, logs and events, so detection, evidence and this check all read the same data the same way.

Verdict:
  observed       at least one expected signal is clearly present in the fault window
  not_observed   every expected signal was checked and none is present
  inconclusive   nothing present, but some signals could not be checked (source ERROR, no data, no baseline)

Thresholds reuse the detection engine's own constants (MAD z >= 3.5, error rate >= 20 %, memory >= 95 %)."""
from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from statistics import median
from typing import Literal

from app.core.config import Settings
from app.schemas.common import SourceState
from app.services import adapters as A
from app.services import detection as det
from app.services.prom import query_range
from app.services.topology import Topology
from app.telemetry.config import TelemetryConfig
from app.telemetry.health import POD_TO_SERVICE, QUERY_ERRORS
from app.telemetry.http import ReadOnlyHttp, describe, join
from app.telemetry.kubernetes import event_history
from app.telemetry.schemas import FaultVerification, SignalCheck

MAX_WINDOW = timedelta(minutes=60)


@dataclass(frozen=True)
class Expect:
    kind: Literal["metric", "events", "termination", "logs", "throttling"]
    target: str = ""                     # metric name (metric) or termination reason (termination)
    callers: bool = False                # check the service's direct callers instead of the service itself
    reasons: frozenset[str] = field(default_factory=frozenset)  # Kubernetes event reasons (events)


@dataclass(frozen=True)
class Scenario:
    title: str
    expects: tuple[Expect, ...]


# Keyed by the scenario ids of Member 1's Admin Control Center (app/services/chaos.py SCENARIOS), so an experiment from
# the experiment history can be verified directly. Expected signals follow what each scenario actually does there.
SCENARIOS: dict[str, Scenario] = {
    # chaos.py: deletes one pod of the target; Kubernetes recreates it.
    "pod_failure": Scenario("Pod failure (one pod deleted and recreated)", (
        Expect("events", reasons=frozenset({"Killing", "SuccessfulCreate", "Scheduled", "BackOff", "Unhealthy", "Failed"})),
        Expect("metric", "replicas_available"),
        Expect("metric", "error_rate", callers=True),
    )),
    # chaos.py: lowers the CPU *limit*. CPU usage is capped (it goes down, not up); the signals are throttling and latency.
    "cpu_stress": Scenario("CPU stress (limit throttling)", (
        Expect("throttling"),
        Expect("metric", "latency_p95"),
        Expect("metric", "latency_p95", callers=True),
    )),
    # chaos.py: lowers the memory limit below the working set, so the container is OOM-killed.
    "memory_stress": Scenario("Memory stress (low limit, OOM kill)", (
        Expect("termination", "OOMKilled"),
        Expect("metric", "memory_pct"),
        Expect("events", reasons=frozenset({"OOMKilling", "Killing", "BackOff"})),
        Expect("metric", "restarts_5m"),
    )),
    # chaos.py: tc netem delay on the target's outgoing traffic to one downstream.
    "network_latency": Scenario("Network latency", (
        Expect("metric", "latency_p95"),
        Expect("metric", "latency_p95", callers=True),
        Expect("metric", "error_rate", callers=True),
    )),
    # chaos.py: points one dependency address of the target at a non-existent host; the target's own calls fail.
    "config_failure": Scenario("Configuration failure (broken dependency address)", (
        Expect("metric", "error_rate"),
        Expect("logs"),
        Expect("metric", "error_rate", callers=True),
        Expect("logs", callers=True),
        Expect("events", reasons=frozenset({"BackOff", "Unhealthy", "Failed", "CreateContainerConfigError"})),
    )),
}


def scenario_id(name: str) -> str:
    """Accept `cpu-stress` as well as Member 1's `cpu_stress`."""
    return name.strip().lower().replace("-", "_")


def describe_scenarios() -> list[dict]:
    def label(e: Expect) -> str:
        who = "callers" if e.callers else "service"
        if e.kind == "metric":
            return f"{e.target} ({who})"
        if e.kind == "events":
            return f"Kubernetes events {sorted(e.reasons)}"
        if e.kind == "termination":
            return f"container terminated with {e.target}"
        if e.kind == "throttling":
            return "CPU throttling (cAdvisor CFS throttled periods)"
        return f"error-like log lines ({who})"
    return [{"id": k, "title": v.title, "expected_signals": [label(e) for e in v.expects]} for k, v in SCENARIOS.items()]


# ------------------------------------------------------------------ individual signals
def _metric_observed(metric: str, value: float, z: float | None, base: float | None) -> tuple[bool | None, str]:
    if metric == "restarts_5m":
        return value >= 1, f"peak {value:g} restarts in 5 min"
    if metric == "replicas_available":
        if base is None:
            return (value == 0 or None), f"minimum {value:g} available replicas (no baseline)"
        return value < base, f"minimum {value:g} available replicas vs usual {base:g}"
    rule = {"error_rate": det.RULE_ERROR_RATE_PCT, "memory_pct": det.RULE_MEMORY_PCT}.get(metric)
    if rule is not None and value >= rule:
        return True, f"peak {value:.3g} crosses the critical rule ({rule:g})"
    if z is None:
        return None, f"peak {value:.3g}, but no baseline before the window (needs about 10 min of earlier data)"
    return z >= det.MAD_THRESHOLD, f"peak {value:.3g} vs baseline median {base:.3g} (robust z={z:.1f}, threshold {det.MAD_THRESHOLD})"


def check_metric(s: Settings, metric: str, services: list[str], start: datetime, end: datetime) -> list[SignalCheck]:
    out = A.fetch_metrics(s, services, start, end, s.environment, metrics=[metric], label=f"verify {metric}")
    if out.state == SourceState.ERROR:
        return [SignalCheck(signal=metric, source="prometheus", service=svc, observed=None, detail=out.detail) for svc in services]
    by_svc = {r.service: r for r in out.records}
    checks = []
    for svc in services:
        r = by_svc.get(svc)
        if r is None or r.value is None:
            checks.append(SignalCheck(signal=metric, source="prometheus", service=svc, observed=None,
                                      detail=f"No {metric} samples for {svc} in the window (span metrics need tracing)"))
            continue
        base = r.meta.get("baseline_median")
        observed, detail = _metric_observed(metric, r.value, r.meta.get("z"), base)
        checks.append(SignalCheck(signal=metric, source="prometheus", service=svc, observed=observed, detail=detail,
                                  value=r.value, baseline=base))
    return checks


def check_events(s: Settings, cfg: TelemetryConfig, http: ReadOnlyHttp, service: str, reasons: frozenset[str],
                 start: datetime, end: datetime) -> SignalCheck:
    out = A.fetch_kubernetes(s, service, start, end, s.environment, aspects=("events",))
    source = "kubernetes"
    if out.state == SourceState.ERROR:  # fall back to the event history stored in Loki
        out, source = event_history(s, cfg, http, service, start, end), "loki (k8s events)"
    if out.state == SourceState.ERROR:
        return SignalCheck(signal="k8s_events", source=source, service=service, observed=None, detail=out.detail)
    hits = sorted({r.meta.get("reason") for r in out.records if r.meta.get("reason") in reasons})
    if hits:
        return SignalCheck(signal="k8s_events", source=source, service=service, observed=True, value=float(len(hits)),
                           detail=f"events in window: {', '.join(hits)}")
    seen = sorted({str(r.meta.get("reason")) for r in out.records})
    return SignalCheck(signal="k8s_events", source=source, service=service, observed=False,
                       detail=f"none of {sorted(reasons)} in window" + (f" (saw: {', '.join(seen)})" if seen else ""))


def check_termination(s: Settings, http: ReadOnlyHttp, service: str, reason: str, start: datetime, end: datetime) -> SignalCheck:
    if not s.kubernetes_enabled:
        return SignalCheck(signal="termination", source="kubernetes", service=service, observed=None,
                           detail="Kubernetes integration disabled")
    try:
        pods = http.get_json(join(s.kubernetes_url, f"/api/v1/namespaces/{s.kubernetes_namespace}/pods"),
                             {"labelSelector": f"app={service}"})["items"]
    except QUERY_ERRORS as e:
        return SignalCheck(signal="termination", source="kubernetes", service=service, observed=None,
                           detail=f"Kubernetes API query failed ({describe(e)})")
    for p in pods:
        for c in p.get("status", {}).get("containerStatuses") or []:
            term = (c.get("lastState") or {}).get("terminated") or {}
            at = term.get("finishedAt")
            if term.get("reason") == reason and at and start <= datetime.fromisoformat(at.replace("Z", "+00:00")) <= end:
                return SignalCheck(signal="termination", source="kubernetes", service=service, observed=True,
                                   detail=f"{p['metadata']['name']} terminated with {reason} at {at}")
    return SignalCheck(signal="termination", source="kubernetes", service=service, observed=False,
                       detail=f"no container of {service} terminated with {reason} in the window")


THROTTLE_PCT = 25.0  # share of CFS periods throttled that counts as "the service is CPU-starved"


def _throttle_query(ns: str) -> str:
    def by_pod(metric: str) -> str:
        return (f'sum by (service_name)(label_replace(rate({metric}{{namespace="{ns}",container!=""}}[1m]),'
                f' "service_name", "$1", "pod", {POD_TO_SERVICE}))')
    return f"100 * {by_pod('container_cpu_cfs_throttled_periods_total')} / {by_pod('container_cpu_cfs_periods_total')}"


def check_throttling(s: Settings, service: str, start: datetime, end: datetime) -> SignalCheck:
    q = _throttle_query(s.kubernetes_namespace)
    r = query_range(s, q, start - timedelta(minutes=30), end, s.poll_interval_s)
    if r.state == SourceState.ERROR:
        return SignalCheck(signal="cpu_throttling", source="prometheus", service=service, observed=None, detail=r.detail)
    pts = r.series.get(service, [])
    window = [v for t_, v in pts if start <= t_ <= end]
    before = [v for t_, v in pts if t_ < start]
    if not window:
        return SignalCheck(signal="cpu_throttling", source="prometheus", service=service, observed=None,
                           detail="no CFS throttling samples in the window (container without a CPU limit, or no cAdvisor data)")
    peak = max(window)
    base = median(before) if before else None
    observed = peak >= THROTTLE_PCT and (base is None or peak >= base + 10)
    return SignalCheck(signal="cpu_throttling", source="prometheus", service=service, observed=observed, value=round(peak, 1),
                       baseline=None if base is None else round(base, 1),
                       detail=f"peak {peak:.0f}% of CPU periods throttled" + (f" vs usual {base:.0f}%" if base is not None else "")
                              + f" (threshold {THROTTLE_PCT:.0f}%)")


def check_logs(s: Settings, service: str, start: datetime, end: datetime) -> SignalCheck:
    during = A.fetch_logs(s, service, start, end, s.environment, limit=50)
    if during.state == SourceState.ERROR:
        return SignalCheck(signal="error_logs", source="loki", service=service, observed=None, detail=during.detail)
    before = A.fetch_logs(s, service, start - (end - start), start, s.environment, limit=50)
    n_during, n_before = len(during.records), len(before.records) if before.state != SourceState.ERROR else None
    more = n_during > 0 and (n_before is None or n_during > n_before)
    return SignalCheck(signal="error_logs", source="loki", service=service, observed=more, value=float(n_during),
                       baseline=None if n_before is None else float(n_before),
                       detail=f"{n_during} error-like lines in the window vs {n_before if n_before is not None else '?'} "
                              "in the equally long period before" + (" (capped at 50)" if n_during >= 50 else ""))


# ------------------------------------------------------------------ verification
def verify_fault(s: Settings, cfg: TelemetryConfig, topo: Topology, http: ReadOnlyHttp, scenario: str, service: str,
                 start: datetime, end: datetime | None = None) -> FaultVerification:
    scenario = scenario_id(scenario)
    if scenario not in SCENARIOS:
        raise ValueError(f"unknown scenario '{scenario}'; one of {sorted(SCENARIOS)}")
    if service not in topo:
        raise ValueError(f"unknown service '{service}'")
    now = datetime.now(timezone.utc)
    end = min(end or now, now)
    if start >= end:
        raise ValueError("start must be before end (and not in the future)")
    if end - start > MAX_WINDOW:
        raise ValueError("window longer than 60 minutes; pass the experiment's own start and end")

    callers = sorted(c for c in topo.callers(service) if topo.services[c].kind != "client")[:3]
    checks: list[SignalCheck] = []
    for e in SCENARIOS[scenario].expects:
        targets = callers if e.callers else [service]
        if not targets:
            continue
        if e.kind == "metric":
            checks.extend(check_metric(s, e.target, targets, start, end))
        elif e.kind == "events":
            checks.extend(check_events(s, cfg, http, t, e.reasons, start, end) for t in targets)
        elif e.kind == "termination":
            checks.extend(check_termination(s, http, t, e.target, start, end) for t in targets)
        elif e.kind == "throttling":
            checks.extend(check_throttling(s, t, start, end) for t in targets)
        else:
            checks.extend(check_logs(s, t, start, end) for t in targets)

    seen = [c for c in checks if c.observed]
    unknown = [c for c in checks if c.observed is None]
    if seen:
        verdict = "observed"
        summary = "Telemetry shows the fault: " + "; ".join(f"{c.service} {c.signal} ({c.detail})" for c in seen[:4])
    elif unknown:
        verdict = "inconclusive"
        summary = (f"No expected signal found, but {len(unknown)} of {len(checks)} checks could not run: "
                   + "; ".join(f"{c.service} {c.signal}: {c.detail}" for c in unknown[:3]))
    else:
        verdict = "not_observed"
        summary = f"All {len(checks)} expected signals were checked and none appeared in the window."
    return FaultVerification(scenario=scenario, service=service, window_start=start, window_end=end,
                             verdict=verdict, summary=summary, checks=checks)


def experiment_window(db, experiment_id: str) -> tuple[str, str, datetime, datetime | None]:
    """(scenario, target, start, end) of an Admin Control Center experiment. `end` is None while it is still running."""
    from app.db.models import Experiment  # Member 1's experiment history
    exp = db.get(Experiment, experiment_id)
    if exp is None:
        raise ValueError(f"unknown experiment '{experiment_id}'")
    if exp.started_at is None:
        raise ValueError(f"experiment {experiment_id} never applied its fault (status {exp.status})")
    start = exp.started_at if exp.started_at.tzinfo else exp.started_at.replace(tzinfo=timezone.utc)
    end = exp.ended_at if (exp.ended_at is None or exp.ended_at.tzinfo) else exp.ended_at.replace(tzinfo=timezone.utc)
    return exp.scenario, exp.target, start, end
