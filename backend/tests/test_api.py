import os
import tempfile
from datetime import datetime, timedelta, timezone

import pytest

_tmp = tempfile.mkdtemp()
os.environ["TRACE_DATABASE_URL"] = f"sqlite:///{_tmp}/t.db"
os.environ["TRACE_PROMETHEUS_URL"] = "http://127.0.0.1:1"  # guaranteed unreachable
os.environ["TRACE_LOKI_URL"] = "http://127.0.0.1:1"
os.environ["TRACE_JAEGER_URL"] = "http://127.0.0.1:1"
os.environ["TRACE_KUBERNETES_URL"] = "http://127.0.0.1:1"
os.environ["TRACE_KUBERNETES_ENABLED"] = "true"

from fastapi.testclient import TestClient  # noqa: E402

from app.main import app  # noqa: E402
from app.services.topology import get_topology  # noqa: E402


@pytest.fixture()
def client():
    with TestClient(app) as c:
        yield c


def ev(service, metric="error_rate", sev="critical", at=None, **kw):
    return {"service": service, "metric": metric, "trigger": "critical_rule", "severity": sev,
            "detected_at": (at or datetime.now(timezone.utc)).isoformat(), **kw}


def test_topology_is_declared_graph_only():
    t = get_topology()
    assert t.transitive_callers("paymentservice") == {"checkoutservice", "frontend", "loadgenerator"}
    assert "paymentservice" not in t.transitive_callees("checkoutservice") - {"paymentservice"}
    assert t.related("redis-cart", "checkoutservice")  # via cartservice


def test_unknown_service_rejected(client):
    assert client.post("/api/v1/incidents/events", json=ev("nope")).status_code == 422


def test_grouping_origin_and_dedup(client):
    now = datetime.now(timezone.utc)
    r1 = client.post("/api/v1/incidents/events", json=ev("checkoutservice", at=now)).json()
    assert r1["action"] == "created"
    r2 = client.post("/api/v1/incidents/events", json=ev("paymentservice", metric="db_connections", at=now + timedelta(seconds=20))).json()
    assert r2["action"] == "joined" and r2["incident_id"] == r1["incident_id"]
    r3 = client.post("/api/v1/incidents/events", json=ev("paymentservice", metric="db_connections", at=now + timedelta(seconds=50))).json()
    assert r3["action"] == "deduplicated"
    # Unrelated service (emailservice is a sibling, not on the chain of payment) must NOT join by time alone
    # ... checkout is related to email, and checkout is in the incident, so it joins; adservice is unrelated:
    r4 = client.post("/api/v1/incidents/events", json=ev("adservice", at=now + timedelta(seconds=30))).json()
    assert r4["action"] == "created" and r4["incident_id"] != r1["incident_id"]

    d = client.get(f"/api/v1/incidents/{r1['incident_id']}").json()
    assert d["service"] == "paymentservice"  # deepest alerting service = suspected origin
    roles = {a["service"]: a["role"] for a in d["alerts"]}
    assert roles == {"paymentservice": "origin", "checkoutservice": "downstream_symptom"}
    assert d["ai_investigation"] == "not_started"  # never pretends Gemini ran
    lst = client.get("/api/v1/incidents").json()
    assert lst["raw_alerts"] >= 4 and lst["total"] == 2


def test_unreachable_sources_are_errors_not_fake_data(client):
    srcs = {s["source"]: s for s in client.get("/api/v1/sources").json()}
    assert all(srcs[k]["state"] == "ERROR" for k in ("prometheus", "loki", "jaeger", "kubernetes"))
    ts = client.get("/api/v1/metrics/timeseries?metric=error_rate").json()
    assert ts["state"] == "ERROR" and ts["points"] == [] and ts["current"] is None


def test_unknown_health_without_worker_and_never_started(client):
    o = client.get("/api/v1/overview").json()
    assert o["worker"]["state"] == "never_started"
    assert o["services"]["healthy"] == 0  # no telemetry → never "healthy"


def test_worker_heartbeat_enables_healthy(client):
    assert client.post("/api/v1/worker/heartbeat").status_code == 204
    o = client.get("/api/v1/overview").json()
    assert o["worker"]["state"] == "running"
    assert o["services"]["healthy"] > 0


# --- Prometheus parsing (mocked transport; verifies parsing logic only, not live telemetry) ---
import httpx  # noqa: E402

from app.core.config import get_settings  # noqa: E402
from app.services import sources  # noqa: E402


def _fake_get(payload):
    def get(url, params=None, timeout=None):
        return httpx.Response(200, json=payload, request=httpx.Request("GET", url))
    return get


def test_prometheus_range_ok_empty_nan(monkeypatch):
    s = get_settings()
    ok = {"status": "success", "data": {"result": [{"values": [[1, "1"], [2, "3"], [3, "NaN"], [4, "5"]]}]}}
    monkeypatch.setattr(sources.httpx, "get", _fake_get(ok))
    ts = sources.prometheus_range(s, "m", "M", "x", "q")
    assert ts.state == "OK" and [p.v for p in ts.points] == [1, 3, 5] and ts.current == 5 and ts.baseline == 3

    monkeypatch.setattr(sources.httpx, "get", _fake_get({"status": "success", "data": {"result": []}}))
    ts = sources.prometheus_range(s, "m", "M", "x", "q")
    assert ts.state == "EMPTY" and "does not mean" in ts.reason
