"""Monitoring worker loop (Member 3, work division: "build the monitoring worker to periodically fetch telemetry").

Runs the real worker.poll_once(): Prometheus is a fake HTTP layer that answers in Prometheus's own JSON shape (or fails),
and the worker posts to the real API in-process (the test app on the throw-away database from conftest.py). Nothing here
contacts a live system, and worker.py itself is exercised unchanged."""
from datetime import datetime, timedelta, timezone

import httpx
import pytest

from app.core.config import get_settings
from app.services.prom import CATALOG
from app.worker import poll_once
from tests.test_api import client  # noqa: F401  (fixture)

POINTS = 120          # 60 minutes of history at 30 s, what the worker asks for


@pytest.fixture(autouse=True)
def _clean_db(client):
    from app.db.session import Base, engine
    with engine.begin() as c:
        for t in reversed(Base.metadata.sorted_tables):
            c.execute(t.delete())
    yield


def series(values_by_service: dict[str, list[float]]) -> dict:
    """Prometheus query_range body: one series per service, newest sample last, 30 s apart, ending now."""
    end = datetime.now(timezone.utc)
    result = []
    for svc, vals in values_by_service.items():
        t0 = end - timedelta(seconds=30 * (len(vals) - 1))
        result.append({"metric": {"service_name": svc},
                       "values": [[(t0 + timedelta(seconds=30 * i)).timestamp(), str(v)] for i, v in enumerate(vals)]})
    return {"status": "success", "data": {"result": result}}


def jitter(level: float, n: int = POINTS) -> list[float]:
    """A quiet, slightly noisy healthy series."""
    return [level * (1 + 0.03 * ((i * 7) % 5 - 2)) for i in range(n)]


def fake_prometheus(monkeypatch, by_metric: dict[str, dict] | None = None, fail: Exception | None = None,
                    rules: list[str] | None = None, alerts: list[dict] | None = None):
    """Replace Prometheus. by_metric maps a catalog metric name to its query_range body; other metrics return no data.
    `rules` = names of TRACE alert rules Prometheus has loaded (default: none, so the worker falls back to its own rules);
    `alerts` = the alert objects /api/v1/alerts returns. `calls` records query_range queries only."""
    calls = []

    def get(url, params=None, timeout=None, **_):
        if fail and ("/api/v1/rules" in url or "/api/v1/alerts" in url):
            raise fail
        if "/api/v1/rules" in url:
            grp = [{"name": "trace-critical", "rules": [{"name": n} for n in rules]}] if rules else []
            return httpx.Response(200, json={"status": "success", "data": {"groups": grp}}, request=httpx.Request("GET", url))
        if "/api/v1/alerts" in url:
            return httpx.Response(200, json={"status": "success", "data": {"alerts": alerts or []}}, request=httpx.Request("GET", url))
        assert "/api/v1/query_range" in url, f"worker made an unexpected GET {url}"
        calls.append(params["query"])
        if fail:
            raise fail
        name = next((n for n, m in CATALOG.items() if m.promql == params["query"]), None)
        body = (by_metric or {}).get(name, {"status": "success", "data": {"result": []}})
        return httpx.Response(200, json=body, request=httpx.Request("GET", url))
    monkeypatch.setattr(httpx, "get", get)
    return calls


def healthy(**overrides) -> dict:
    """Every application service healthy and busy; overrides replace single metric bodies."""
    svcs = ["frontend", "checkoutservice", "paymentservice", "cartservice", "productcatalogservice", "currencyservice"]
    base = {
        "throughput": series({s: jitter(5.0) for s in svcs}),
        "error_rate": series({s: jitter(0.5) for s in svcs}),
        "latency_p95": series({s: jitter(120.0) for s in svcs}),
        "replicas_available": series({s: [1.0] * POINTS for s in svcs}),
    }
    base.update(overrides)
    return base


def heartbeat():
    from app.db.models import WorkerHeartbeat
    from app.db.session import SessionLocal
    db = SessionLocal()
    try:
        return db.get(WorkerHeartbeat, "monitor")
    finally:
        db.close()


def incidents(client):
    return client.get("/api/v1/incidents").json()


# ----------------------------------------------------------------------------- reading telemetry
def test_one_poll_reads_every_catalog_metric_once(client, monkeypatch):
    calls = fake_prometheus(monkeypatch, healthy())
    poll_once(get_settings(), client)
    assert sorted(calls) == sorted(m.promql for m in CATALOG.values())


def test_healthy_system_posts_nothing_and_reports_ok(client, monkeypatch):
    fake_prometheus(monkeypatch, healthy())
    res = poll_once(get_settings(), client)
    assert res["ok"] is True and res["events"] == []
    assert incidents(client)["total"] == 0
    hb = heartbeat()
    assert hb.last_error is None and hb.last_success_at is not None


# ----------------------------------------------------------------------------- unavailable / empty telemetry
def test_prometheus_down_is_reported_as_a_failed_poll_never_as_healthy(client, monkeypatch):
    fake_prometheus(monkeypatch, fail=httpx.ConnectError("connection refused"))
    res = poll_once(get_settings(), client)
    assert res["ok"] is False and res["events"] == [] and "Prometheus query failed" in res["error"]
    hb = heartbeat()
    assert hb.last_success_at is None and "Prometheus query failed" in hb.last_error
    assert incidents(client)["total"] == 0                       # a broken source never creates an incident


def test_no_series_at_all_is_reported_as_empty_not_ok(client, monkeypatch):
    fake_prometheus(monkeypatch, {})
    res = poll_once(get_settings(), client)
    assert res["ok"] is False and "EMPTY" in res["error"]
    assert heartbeat().last_success_at is None


# ----------------------------------------------------------------------------- detection -> incident
def test_service_with_no_available_replicas_opens_a_critical_incident(client, monkeypatch):
    down = {s: [1.0] * POINTS for s in ("frontend", "checkoutservice", "paymentservice", "productcatalogservice", "currencyservice")}
    down["cartservice"] = [1.0] * (POINTS - 1) + [0.0]
    fake_prometheus(monkeypatch, healthy(replicas_available=series(down)))
    res = poll_once(get_settings(), client)
    posted = [(e["service"], e["rule"], action) for e, action in res["events"]]
    assert ("cartservice", "service_unavailable", "created") in posted
    inc = incidents(client)["items"][0]
    assert inc["service"] == "cartservice" and inc["severity"] == "critical"


def test_sustained_latency_jump_raises_a_statistical_alert(client, monkeypatch):
    lat = {s: jitter(120.0) for s in ("frontend", "checkoutservice", "cartservice", "productcatalogservice", "currencyservice")}
    lat["paymentservice"] = jitter(120.0, POINTS - 3) + [2400.0, 2500.0, 2450.0]          # 3 abnormal checks in a row
    fake_prometheus(monkeypatch, healthy(latency_p95=series(lat)))
    res = poll_once(get_settings(), client)
    ev = next(e for e, _ in res["events"] if e["service"] == "paymentservice")
    assert ev["trigger"] == "statistical" and ev["metric"] == "latency_p95"
    assert ev["mad_score"] > 3.5 and ev["consecutive_checks"] == 3 and ev["ewma_confirmed"] is True


def test_a_single_spike_is_not_an_alert(client, monkeypatch):
    lat = {s: jitter(120.0) for s in ("frontend", "checkoutservice", "cartservice", "productcatalogservice", "currencyservice")}
    lat["paymentservice"] = jitter(120.0, POINTS - 1) + [2400.0]                          # one abnormal check only
    fake_prometheus(monkeypatch, healthy(latency_p95=series(lat)))
    assert poll_once(get_settings(), client)["events"] == []


def test_the_next_poll_of_the_same_fault_is_deduplicated_not_a_new_incident(client, monkeypatch):
    down = {"cartservice": [1.0] * (POINTS - 1) + [0.0], "frontend": [1.0] * POINTS}
    fake_prometheus(monkeypatch, healthy(replicas_available=series(down)))
    first = poll_once(get_settings(), client)
    second = poll_once(get_settings(), client)
    assert [a for e, a in first["events"] if e["service"] == "cartservice"] == ["created"]
    assert [a for e, a in second["events"] if e["service"] == "cartservice"] == ["deduplicated"]
    assert incidents(client)["total"] == 1


def test_services_outside_the_topology_are_ignored(client, monkeypatch):
    fake_prometheus(monkeypatch, healthy(replicas_available=series({"mystery-service": [1.0] * (POINTS - 1) + [0.0]})))
    res = poll_once(get_settings(), client)
    assert all(e["service"] != "mystery-service" for e, _ in res["events"])
    assert incidents(client)["total"] == 0


def test_event_matches_the_api_contract(client, monkeypatch):
    down = {"cartservice": [1.0] * (POINTS - 1) + [0.0]}
    fake_prometheus(monkeypatch, healthy(replicas_available=series(down)))
    ev, action = poll_once(get_settings(), client)["events"][0]
    assert action == "created"                                    # the API accepted it (a 4xx would show the status code)
    for key in ("service", "environment", "metric", "current_value", "trigger", "severity", "detected_at", "description"):
        assert key in ev


# ----------------------------------------------------------------------------- dry run
def test_dry_run_detects_but_posts_nothing(client, monkeypatch):
    down = {"cartservice": [1.0] * (POINTS - 1) + [0.0]}
    fake_prometheus(monkeypatch, healthy(replicas_available=series(down)))
    res = poll_once(get_settings(), client, dry=True)
    assert [(e["service"], a) for e, a in res["events"]] == [("cartservice", None)]
    assert incidents(client)["total"] == 0 and heartbeat() is None   # nothing reached the API, not even a heartbeat
