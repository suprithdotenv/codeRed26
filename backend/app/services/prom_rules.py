"""Prometheus alerting rules for TRACE's critical conditions, and the code that reads them back.

Why this exists: the monitoring worker used to be the only thing that detected a fault. Prometheus itself evaluated nothing.
These rules make Prometheus evaluate the same critical conditions every `evaluation_interval` (15 s) and expose the firing
ones on /api/v1/alerts; the worker then forwards each firing alert to TRACE (see worker.forward_prometheus_alerts).

The expressions are BUILT from prom.CATALOG, the exact queries the worker uses, with the same thresholds as
detection.evaluate_rules. They are generated, not retyped, so the two cannot drift apart. A test compares this module with
the copy that ships in infra/observability/20-prometheus.yaml.

`for:` is omitted on purpose. These are the critical rules that were always "fire immediately"; Prometheus adds no wait of its own.
Statistical (MAD + EWMA) detection and `traffic_near_zero` need history and a baseline, which PromQL cannot express, so they stay in the worker.

    python -m app.services.prom_rules            print the rules file (alerts.yml)
"""
from __future__ import annotations

import json
import logging
from dataclasses import dataclass
from datetime import datetime, timezone

import httpx

from app.core.config import Settings
from app.services import detection as det
from app.services.prom import CATALOG, _ALL, _ERR

log = logging.getLogger("trace.prom_rules")
GROUP = "trace-critical"
LABEL = "trace"          # every TRACE rule carries trace="1"; other alerts in the same Prometheus are ignored


@dataclass(frozen=True)
class Rule:
    alert: str          # Prometheus alert name
    metric: str         # prom.CATALOG metric it concerns
    rule: str           # detection rule name it mirrors (Alert.rule in TRACE)
    expr: str
    severity: str
    summary: str


def _m(name: str) -> str:
    return CATALOG[name].promql


RULES: list[Rule] = [
    Rule("TraceErrorRateHigh", "error_rate", "error_rate>=20%",
         f"({_m('error_rate')} >= {det.RULE_ERROR_RATE_PCT:g})"
         f" and on (service_name) (sum by (service_name)(rate({_ALL}[1m])) >= 0.05)"
         f" and on (service_name) (sum by (service_name)(rate({_ERR}[1m])) * 60 >= {det.RULE_MIN_FAILED_CALLS:g})",
         "critical", "error rate {{ printf \"%.1f\" $value }}% (>= 20%) on {{ $labels.service_name }}"),
    Rule("TraceServiceUnavailable", "replicas_available", "service_unavailable",
         f"({_m('replicas_available')} < 0.5)", "critical",
         "no available replicas of {{ $labels.service_name }}"),
    Rule("TracePodsNotReady", "pods_unready", "rollout_not_ready",
         f"({_m('pods_unready')} >= {det.RULE_UNREADY_PODS:g}) and on (service_name) ({_m('replicas_available')} >= 0.5)",
         "medium", "{{ printf \"%.0f\" $value }} pod(s) of {{ $labels.service_name }} replaced or not ready in the last 2 minutes"),
    Rule("TraceMemoryNearLimit", "memory_pct", "memory>=95%",
         f"({_m('memory_pct')} >= {det.RULE_MEMORY_PCT:g})", "critical",
         "memory {{ printf \"%.1f\" $value }}% of its limit on {{ $labels.service_name }}"),
    Rule("TraceRepeatedRestarts", "restarts_5m", "repeated_crashes",
         f"({_m('restarts_5m')} >= {det.RULE_RESTARTS_5M:g})", "critical",
         "{{ printf \"%.0f\" $value }} container restarts in 5 minutes on {{ $labels.service_name }}"),
]
BY_ALERT = {r.alert: r for r in RULES}
COVERED_RULES = {r.rule for r in RULES}


def render() -> str:
    """The rules file Prometheus loads (rule_files: /etc/prometheus/alerts.yml)."""
    out = ["groups:", f"- name: {GROUP}", "  rules:"]
    for r in RULES:
        out += [f"  - alert: {r.alert}", f"    expr: {json.dumps(r.expr)}", "    labels:", f"      {LABEL}: \"1\"",
                f"      trace_metric: {r.metric}", f"      trace_rule: {json.dumps(r.rule)}", f"      severity: {r.severity}",
                "    annotations:", f"      summary: {json.dumps(r.summary)}"]
    return "\n".join(out) + "\n"


# --------------------------------------------------------------------------------------- reading Prometheus back
def _get(s: Settings, path: str) -> dict | None:
    try:
        r = httpx.get(s.prometheus_url.rstrip("/") + path, timeout=s.source_probe_timeout_s * 3)
        r.raise_for_status()
        body = r.json()
        return body.get("data") if body.get("status") == "success" else None
    except (httpx.HTTPError, ValueError):
        return None


def loaded_rules(s: Settings) -> tuple[bool, set[str], dict | None]:
    """(prometheus answered, names of TRACE alert rules loaded in it, raw group for the UI)."""
    data = _get(s, "/api/v1/rules?type=alert")
    if data is None:
        return False, set(), None
    for g in data.get("groups", []):
        if g.get("name") == GROUP:
            return True, {r["name"] for r in g.get("rules", []) if r.get("name")}, g
    return True, set(), None


def firing_alerts(s: Settings) -> tuple[bool, list[dict]]:
    """(prometheus answered, the TRACE alerts that are firing right now). Pending ones are not alerts yet."""
    data = _get(s, "/api/v1/alerts")
    if data is None:
        return False, []
    return True, [a for a in data.get("alerts", []) if a.get("state") == "firing" and a.get("labels", {}).get(LABEL) == "1"]


def _parse(ts: str | None) -> datetime | None:
    if not ts:
        return None
    try:
        d = datetime.fromisoformat(ts.replace("Z", "+00:00"))
    except ValueError:
        return None
    return d if d.tzinfo else d.replace(tzinfo=timezone.utc)


def to_event(s: Settings, alert: dict, now: datetime, services) -> dict | None:
    """A firing Prometheus alert as the compact event the incident API takes. None if it cannot be mapped honestly."""
    lab = alert.get("labels", {})
    name, svc = lab.get("alertname"), lab.get("service_name")
    rule = BY_ALERT.get(name or "")
    if rule is None or svc not in services:
        return None
    try:
        value = float(alert.get("value"))
    except (TypeError, ValueError):
        value = None
    m = CATALOG[rule.metric]
    active = _parse(alert.get("activeAt"))
    return {
        "service": svc, "environment": s.environment, "metric": rule.metric, "current_value": value, "baseline": None,
        "unit": m.unit, "trigger": "critical_rule", "rule": rule.rule, "severity": rule.severity, "detected_at": now.isoformat(),
        "window_seconds": 300, "prometheus_alert": rule.alert, "prometheus_active_at": active.isoformat() if active else None,
        "description": f"Prometheus alert {rule.alert} is firing: {m.label} {('%.2f' % value) if value is not None else 'n/a'} {m.unit}".strip()[:990],
    }


if __name__ == "__main__":
    print(render(), end="")
