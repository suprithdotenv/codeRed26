"""Alert cooldown (services/cooldown.py). Every test starts from empty tables and goes through the real API endpoint
POST /api/v1/incidents/events, exactly like the monitoring worker does."""
from datetime import datetime, timedelta, timezone

import pytest

from tests.test_api import client, ev  # noqa: F401  (fixtures/helpers)

NOW = datetime.now(timezone.utc)
COOLDOWN = 300  # the default in core/config.py


@pytest.fixture(autouse=True)
def _clean_db(client):
    from app.db.session import Base, engine
    with engine.begin() as c:
        for t in reversed(Base.metadata.sorted_tables):
            c.execute(t.delete())
    yield


def post(client, service, metric="latency_p95", at=None, trigger="statistical", sev="medium"):
    return client.post("/api/v1/incidents/events",
                       json=ev(service, metric=metric, sev=sev, at=at or NOW, trigger=trigger)).json()


def set_status(iid, status, at):
    """Simulate what recovery.check_recovery() does on resolution: set the status and stamp last_updated_at."""
    from app.db.models import Incident
    from app.db.session import SessionLocal
    db = SessionLocal()
    try:
        inc = db.get(Incident, iid)
        inc.status, inc.last_updated_at = status, at
        db.commit()
    finally:
        db.close()


def resolved_incident(client, service="paymentservice", metric="latency_p95"):
    """An incident for service+metric, resolved at NOW."""
    first = post(client, service, metric, at=NOW - timedelta(minutes=10))
    assert first["action"] == "created"
    set_status(first["incident_id"], "resolved", NOW)
    return first["incident_id"]


def count_incidents(client):
    return client.get("/api/v1/incidents").json()["total"]


# ----------------------------------------------------------------------------- the snooze itself
def test_same_statistical_alert_right_after_resolution_is_suppressed(client):
    iid = resolved_incident(client)
    r = post(client, "paymentservice", "latency_p95", at=NOW + timedelta(seconds=60))
    assert r["action"] == "suppressed"
    assert r["incident_id"] == iid                     # points at the incident that is holding it back
    assert "cooldown" in r["reason"]
    assert count_incidents(client) == 1                # no INC-002 was opened


def test_suppression_writes_nothing(client):
    iid = resolved_incident(client)
    before = client.get(f"/api/v1/incidents/{iid}").json()
    post(client, "paymentservice", "latency_p95", at=NOW + timedelta(seconds=60))
    after = client.get(f"/api/v1/incidents/{iid}").json()
    assert after["status"] == "resolved"               # the resolved incident is not reopened or changed
    assert len(after["alerts"]) == len(before["alerts"])


def test_after_the_cooldown_the_same_alert_opens_a_new_incident(client):
    iid = resolved_incident(client)
    r = post(client, "paymentservice", "latency_p95", at=NOW + timedelta(seconds=COOLDOWN + 1))
    assert r["action"] == "created" and r["incident_id"] != iid


def test_the_boundary_second_is_no_longer_in_cooldown(client):
    resolved_incident(client)
    r = post(client, "paymentservice", "latency_p95", at=NOW + timedelta(seconds=COOLDOWN))
    assert r["action"] == "created"


# ----------------------------------------------------------------------------- what is never snoozed
def test_critical_rules_are_never_suppressed(client):
    iid = resolved_incident(client, metric="error_rate")
    r = post(client, "paymentservice", "error_rate", at=NOW + timedelta(seconds=30), trigger="critical_rule", sev="critical")
    assert r["action"] == "created" and r["incident_id"] != iid


def test_manual_alerts_are_never_suppressed(client):
    resolved_incident(client)
    r = post(client, "paymentservice", "latency_p95", at=NOW + timedelta(seconds=30), trigger="manual")
    assert r["action"] == "created"


def test_another_metric_of_the_same_service_is_not_suppressed(client):
    resolved_incident(client, metric="latency_p95")
    r = post(client, "paymentservice", "cpu", at=NOW + timedelta(seconds=30))
    assert r["action"] == "created"


def test_another_service_is_not_suppressed(client):
    resolved_incident(client, service="paymentservice")
    r = post(client, "adservice", "latency_p95", at=NOW + timedelta(seconds=30))
    assert r["action"] == "created"


def test_a_rejected_incident_does_not_start_a_cooldown(client):
    first = post(client, "paymentservice", at=NOW - timedelta(minutes=10))
    set_status(first["incident_id"], "rejected", NOW)
    r = post(client, "paymentservice", at=NOW + timedelta(seconds=30))
    assert r["action"] == "created"


# ----------------------------------------------------------------------------- interaction with existing behaviour
def test_an_active_incident_still_deduplicates_as_before(client):
    first = post(client, "paymentservice", at=NOW)
    again = post(client, "paymentservice", at=NOW + timedelta(seconds=30))
    assert again["action"] == "deduplicated" and again["incident_id"] == first["incident_id"]


def test_cooldown_zero_switches_the_feature_off(client, monkeypatch):
    from app.core.config import get_settings
    monkeypatch.setattr(get_settings(), "alert_cooldown_s", 0)
    resolved_incident(client)
    r = post(client, "paymentservice", "latency_p95", at=NOW + timedelta(seconds=30))
    assert r["action"] == "created"
