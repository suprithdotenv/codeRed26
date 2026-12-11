"""Incident activity: live / quiet / closed.

An open incident whose last alert is older than `health_fresh_window_s` no longer colours its service (topology health) but stays
open until the engineer decides. The API exposes that as `activity` so every page reports the same thing, and the overview counts
live and quiet incidents separately. Nothing here closes an incident automatically."""
from datetime import datetime, timedelta, timezone

import pytest
from fastapi.testclient import TestClient

from app.core.config import get_settings
from app.db.models import Incident
from app.db.session import SessionLocal
from app.main import app


@pytest.fixture()
def client():
    with TestClient(app) as c:
        yield c


def _event(service="adservice", metric="error_rate"):
    return {"service": service, "metric": metric, "trigger": "critical_rule", "severity": "critical",
            "detected_at": datetime.now(timezone.utc).isoformat()}


def _age(incident_id: str, seconds: int) -> None:
    db = SessionLocal()
    try:
        inc = db.get(Incident, incident_id)
        then = datetime.now(timezone.utc) - timedelta(seconds=seconds)
        inc.last_updated_at = then
        inc.last_alert_at = then
        db.commit()
    finally:
        db.close()


def _row(client, incident_id):
    return next(i for i in client.get("/api/v1/incidents").json()["items"] if i["id"] == incident_id)


def test_new_incident_is_live_then_quiet_without_being_closed(client):
    iid = client.post("/api/v1/incidents/events", json=_event()).json()["incident_id"]
    assert _row(client, iid)["activity"] == "live"
    assert client.get(f"/api/v1/incidents/{iid}").json()["activity"] == "live"

    _age(iid, get_settings().health_fresh_window_s + 60)
    row = _row(client, iid)
    assert row["activity"] == "quiet"
    assert row["status"] == "open", "a quiet incident must stay open: only the engineer closes it"
    assert client.get(f"/api/v1/incidents/{iid}").json()["activity"] == "quiet"


def test_overview_counts_live_and_quiet_separately_and_matches_the_list(client):
    live = client.post("/api/v1/incidents/events", json=_event("emailservice", "latency_p95")).json()["incident_id"]
    quiet = client.post("/api/v1/incidents/events", json=_event("shippingservice", "latency_p95")).json()["incident_id"]
    _age(quiet, get_settings().health_fresh_window_s + 60)

    counts = client.get("/api/v1/overview").json()["incidents"]
    items = client.get("/api/v1/incidents").json()["items"]
    open_items = [i for i in items if i["status"] in ("open", "investigating", "awaiting_review")]
    assert counts["active"] == len(open_items)
    assert counts["live"] == sum(1 for i in open_items if i["activity"] == "live")
    assert counts["quiet"] == sum(1 for i in open_items if i["activity"] == "quiet")
    assert counts["live"] + counts["quiet"] == counts["active"]
    assert _row(client, live)["activity"] == "live" and _row(client, quiet)["activity"] == "quiet"


def test_activity_filter_and_agreement_with_service_health(client):
    iid = client.post("/api/v1/incidents/events", json=_event("currencyservice", "latency_p95")).json()["incident_id"]
    _age(iid, get_settings().health_fresh_window_s + 60)

    assert iid in [i["id"] for i in client.get("/api/v1/incidents?activity=quiet").json()["items"]]
    assert iid not in [i["id"] for i in client.get("/api/v1/incidents?activity=live").json()["items"]]
    assert client.get("/api/v1/incidents?activity=bogus").status_code == 422

    # Topology health uses the same rule: a quiet incident does not make its service failing, but it stays linked.
    node = next(n for n in client.get("/api/v1/topology").json()["nodes"] if n["id"] == "currencyservice")
    assert iid in node["active_incident_ids"]
    assert "Suspected origin of " + iid not in node["health_reason"]


@pytest.mark.parametrize("terminal", ["resolved", "rejected"])
def test_terminal_incident_is_closed(client, terminal):
    """Closing happens through the recovery lifecycle (not exercised here); this checks how a terminal incident is reported."""
    iid = client.post("/api/v1/incidents/events", json=_event("paymentservice", "latency_p95")).json()["incident_id"]
    db = SessionLocal()
    try:
        db.get(Incident, iid).status = terminal
        db.commit()
    finally:
        db.close()
    assert _row(client, iid)["activity"] == "closed"
    assert client.get("/api/v1/incidents?activity=closed").json()["total"] >= 1


def test_engineer_actions_do_not_make_a_quiet_incident_live(client):
    """Regression: decisions and remediation moved last_updated_at, which made a recovered service look failing for the next
    150 s. Only an ingested alert counts as 'alerting now'."""
    iid = client.post("/api/v1/incidents/events", json=_event("recommendationservice", "latency_p95")).json()["incident_id"]
    _age(iid, get_settings().health_fresh_window_s + 60)
    assert _row(client, iid)["activity"] == "quiet"

    assert client.post(f"/api/v1/incidents/{iid}/decision", json={"decision": "confirm", "note": "reviewed"}).status_code == 201
    row = _row(client, iid)
    assert row["activity"] == "quiet", "recording a decision must not turn a quiet incident live"
    assert row["engineer_decision"] == "confirm"
    # ...while a new alert for it does.
    client.post("/api/v1/incidents/events", json=_event("recommendationservice", "latency_p95"))
    assert _row(client, iid)["activity"] == "live"


def test_missing_last_alert_at_column_is_added_and_backfilled(tmp_path):
    from sqlalchemy import create_engine, inspect, text

    from app.db.session import _add_missing_columns

    eng = create_engine(f"sqlite:///{tmp_path}/old.db")
    with eng.begin() as cx:
        cx.execute(text("CREATE TABLE incidents (id VARCHAR(16) PRIMARY KEY, last_updated_at DATETIME)"))
        cx.execute(text("INSERT INTO incidents VALUES ('INC-001', '2026-12-01 10:00:00')"))
    _add_missing_columns(eng)
    _add_missing_columns(eng)  # idempotent
    assert "last_alert_at" in {c["name"] for c in inspect(eng).get_columns("incidents")}
    with eng.connect() as cx:
        assert cx.execute(text("SELECT last_alert_at FROM incidents")).scalar() == "2026-12-01 10:00:00"
