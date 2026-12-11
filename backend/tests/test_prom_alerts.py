"""Prometheus alerting rules and how their alerts reach TRACE.

Prometheus is a fake HTTP layer answering in Prometheus's own JSON shape (same approach as test_worker.py); the worker posts to
the real API in-process. These tests prove TRACE's handling of Prometheus alerts. They do not prove that a live Prometheus
fires them: that was checked against the real cluster (docs/verification/COMPLETE_FRONTEND_FUNCTIONAL_AUDIT.md)."""
from pathlib import Path

import httpx
import yaml

from app.core.config import get_settings
from app.services import detection as det
from app.services import prom_rules as PR
from app.services.prom import CATALOG
from app.services.topology import get_topology
from app.worker import forward_prometheus_alerts, poll_once
from tests.test_api import client  # noqa: F401  (fixture)
from tests.test_worker import POINTS, _clean_db, fake_prometheus, healthy, incidents, series  # noqa: F401


def firing(service="checkoutservice", name="TraceErrorRateHigh", value="100", state="firing", active="2026-12-10T12:00:00.123456789Z"):
    return {"labels": {"alertname": name, "service_name": service, "trace": "1", "trace_metric": PR.BY_ALERT[name].metric,
                       "trace_rule": PR.BY_ALERT[name].rule, "severity": PR.BY_ALERT[name].severity},
            "annotations": {}, "state": state, "activeAt": active, "value": value}


# ----------------------------------------------------------------------------- the rules themselves
def test_rendered_rules_are_valid_yaml_built_from_the_catalog():
    doc = yaml.safe_load(PR.render())
    rules = doc["groups"][0]["rules"]
    assert doc["groups"][0]["name"] == PR.GROUP and len(rules) == 5
    by = {r["alert"]: r for r in rules}
    assert CATALOG["error_rate"].promql in by["TraceErrorRateHigh"]["expr"]          # the worker's query, not a retyped copy
    assert CATALOG["replicas_available"].promql in by["TraceServiceUnavailable"]["expr"]
    assert f">= {det.RULE_ERROR_RATE_PCT:g}" in by["TraceErrorRateHigh"]["expr"]      # same thresholds as detection.evaluate_rules
    assert f"* 60 >= {det.RULE_MIN_FAILED_CALLS:g}" in by["TraceErrorRateHigh"]["expr"]
    for r in rules:
        assert r["labels"]["trace"] == "1" and "for" not in r, "critical rules fire immediately: Prometheus adds no wait of its own"
        assert r["labels"]["trace_metric"] in CATALOG


def test_every_covered_rule_name_is_a_real_detection_rule():
    # evaluate_rules emits these rule names; a typo here would make the worker double-report a covered rule
    emitted = {"error_rate>=20%", "memory>=95%", "repeated_crashes", "service_unavailable", "rollout_not_ready"}
    assert PR.COVERED_RULES == emitted


def test_the_manifest_ships_exactly_the_rules_the_code_generates():
    """infra/observability/20-prometheus.yaml carries a copy; if the code changes without regenerating it, this fails."""
    root = Path(__file__).resolve().parents[2]
    docs = [d for d in yaml.safe_load_all((root / "infra/observability/20-prometheus.yaml").read_text()) if d]
    cm = next(d for d in docs if d["kind"] == "ConfigMap" and d["metadata"]["name"] == "prometheus-config")
    import re
    norm = lambda t: re.sub(r'namespace=\\"[a-z0-9-]+\\"', 'namespace=\\"NS\\"', t)   # the namespace is deployment-specific (TRACE_KUBERNETES_NAMESPACE)
    assert norm(cm["data"]["alerts.yml"]) == norm(PR.render())
    assert 'namespace=\\"online-boutique\\"' in cm["data"]["alerts.yml"], "the shipped rules must watch the demo namespace"
    assert "/etc/prometheus/alerts.yml" in yaml.safe_load(cm["data"]["prometheus.yml"])["rule_files"]


# ----------------------------------------------------------------------------- mapping a firing alert
def test_a_firing_alert_becomes_an_event_that_keeps_the_prometheus_facts():
    from datetime import datetime, timezone
    now = datetime(2026, 12, 10, 12, 0, 20, tzinfo=timezone.utc)
    ev = PR.to_event(get_settings(), firing(), now, get_topology().services)
    assert ev["service"] == "checkoutservice" and ev["metric"] == "error_rate" and ev["trigger"] == "critical_rule"
    assert ev["rule"] == "error_rate>=20%" and ev["current_value"] == 100.0 and ev["unit"] == "%"
    assert ev["prometheus_alert"] == "TraceErrorRateHigh" and ev["prometheus_active_at"].startswith("2026-12-10T12:00:00")
    assert ev["detected_at"] == now.isoformat(), "detected_at is when TRACE received it; Prometheus's own time is prometheus_active_at"


def test_an_alert_for_an_unknown_service_or_rule_is_ignored_not_guessed():
    from datetime import datetime, timezone
    now, svcs = datetime.now(timezone.utc), get_topology().services
    assert PR.to_event(get_settings(), firing(service="not-a-service"), now, svcs) is None
    odd = firing(); odd["labels"]["alertname"] = "SomeoneElsesAlert"
    assert PR.to_event(get_settings(), odd, now, svcs) is None
    nan = PR.to_event(get_settings(), firing(value="abc"), now, svcs)
    assert nan["current_value"] is None      # an unparseable value is missing, never 0


# ----------------------------------------------------------------------------- reading Prometheus
def test_only_firing_trace_alerts_are_forwarded(client, monkeypatch):
    other = firing(); other["labels"].pop("trace")                  # an alert some other team's rule raised
    fake_prometheus(monkeypatch, alerts=[firing(state="pending"), other, firing(service="frontend", name="TraceServiceUnavailable", value="0")])
    out = forward_prometheus_alerts(get_settings(), client=None, dry=True)
    assert out["answered"] and out["firing"] == 1
    assert [(e["service"], e["prometheus_alert"]) for e, _ in out["events"]] == [("frontend", "TraceServiceUnavailable")]


def test_prometheus_not_answering_is_reported_not_treated_as_no_alerts(client, monkeypatch):
    fake_prometheus(monkeypatch, fail=httpx.ConnectError("down"))
    out = forward_prometheus_alerts(get_settings(), client=None, dry=True)
    assert out["answered"] is False and out["events"] == []


# ----------------------------------------------------------------------------- reaching TRACE
class _Api:
    """Lets the worker's httpx.Client talk to the in-process API."""
    def __init__(self, tc):
        self.tc = tc

    def post(self, url, json=None, params=None):
        return self.tc.post(url.replace(get_settings().trace_api_url, ""), json=json, params=params)


def test_a_prometheus_alert_creates_an_incident_with_the_prometheus_timestamps(client, monkeypatch):
    fake_prometheus(monkeypatch, alerts=[firing()])
    out = forward_prometheus_alerts(get_settings(), _Api(client))
    assert out["events"][0][1] == "created"
    inc = client.get(f"/api/v1/incidents/{incidents(client)['items'][0]['id']}").json()
    a = inc["alerts"][0]
    assert a["prometheus_alert"] == "TraceErrorRateHigh" and a["prometheus_active_at"].startswith("2026-12-10T12:00:00")
    assert a["trigger"] == "critical_rule" and a["rule"] == "error_rate>=20%"


def test_repeated_polls_of_the_same_firing_alert_do_not_open_new_incidents(client, monkeypatch):
    fake_prometheus(monkeypatch, alerts=[firing()])
    for _ in range(3):
        forward_prometheus_alerts(get_settings(), _Api(client))
    d = incidents(client)
    assert d["total"] == 1
    assert client.get(f"/api/v1/incidents/{d['items'][0]['id']}").json()["alerts"][0]["duplicate_count"] == 3


def test_when_prometheus_covers_a_rule_the_worker_does_not_report_it_twice(client, monkeypatch):
    down = {"cartservice": [1.0] * (POINTS - 1) + [0.0]}
    fake_prometheus(monkeypatch, healthy(replicas_available=series(down)), rules=["TraceServiceUnavailable"])
    res = poll_once(get_settings(), _Api(client))
    assert res["events"] == [], "Prometheus evaluates service_unavailable, so it is Prometheus's alert to forward, not the worker's"
    assert "cartservice" in res["signals"], "the worker still sees the signal; it just does not duplicate the alert"


def test_without_the_prometheus_rules_the_worker_still_detects_the_same_fault(client, monkeypatch):
    down = {"cartservice": [1.0] * (POINTS - 1) + [0.0]}
    fake_prometheus(monkeypatch, healthy(replicas_available=series(down)), rules=None)
    res = poll_once(get_settings(), _Api(client))
    assert [(e["service"], e["rule"]) for e, _ in res["events"]] == [("cartservice", "service_unavailable")]


def test_statistical_alerts_are_never_suppressed_by_prometheus_rules(client, monkeypatch):
    from tests.test_worker import jitter
    lat = {"checkoutservice": jitter(120.0, POINTS - 6) + [900.0] * 6}
    fake_prometheus(monkeypatch, healthy(latency_p95=series(lat)), rules=[r.alert for r in PR.RULES])
    res = poll_once(get_settings(), _Api(client))
    assert any(e["trigger"] == "statistical" and e["metric"] == "latency_p95" for e, _ in res["events"])


def test_a_prometheus_alert_arriving_after_the_workers_own_adds_its_timestamps_to_the_same_alert(client, monkeypatch):
    # the worker's fallback rule opens the incident first ...
    down = {"checkoutservice": [1.0] * (POINTS - 1) + [0.0]}
    fake_prometheus(monkeypatch, healthy(replicas_available=series(down)), rules=None)
    poll_once(get_settings(), _Api(client))
    iid = incidents(client)["items"][0]["id"]
    assert client.get(f"/api/v1/incidents/{iid}").json()["alerts"][0]["prometheus_alert"] is None
    # ... then Prometheus's alert for the same service+metric arrives: same alert, now with the Prometheus facts
    fake_prometheus(monkeypatch, alerts=[firing(name="TraceServiceUnavailable", value="0")])
    forward_prometheus_alerts(get_settings(), _Api(client))
    a = client.get(f"/api/v1/incidents/{iid}").json()["alerts"][0]
    assert incidents(client)["total"] == 1 and a["prometheus_alert"] == "TraceServiceUnavailable" and a["duplicate_count"] == 2
