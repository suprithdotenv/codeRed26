"""Evidence package (services/evidence_package.py) and its read-only endpoint GET /incidents/{id}/evidence/package.
Evidence rows are written straight into the throw-away test database (conftest.py), exactly in the shape the evidence
engine stores them; telemetry sources are unreachable in tests, so nothing live is ever queried."""
import json
from datetime import datetime, timedelta, timezone

import pytest

from tests.test_api import client, ev  # noqa: F401  (fixtures/helpers)

NOW = datetime.now(timezone.utc)


@pytest.fixture(autouse=True)
def _clean_db(client):
    from app.db.session import Base, engine
    with engine.begin() as c:
        for t in reversed(Base.metadata.sorted_tables):
            c.execute(t.delete())
    yield


def incident(client, service="paymentservice", metric="error_rate"):
    return client.post("/api/v1/incidents/events", json=ev(service, metric=metric, at=NOW)).json()["incident_id"]


def add_evidence(iid, n, *, relevance=None, content=None, source="loki"):
    """n stored evidence records EV-001..EV-00n; by default relevance rises with the number."""
    from app.db.models import EvidenceRecord
    from app.db.session import SessionLocal
    db = SessionLocal()
    try:
        for i in range(1, n + 1):
            db.add(EvidenceRecord(
                incident_id=iid, evidence_id=f"EV-{i:03d}", round=0, source=source, kind="log",
                source_record_id=f"paymentservice-7d9f@{1765000000 + i}", service="paymentservice", environment="local",
                timestamp=NOW - timedelta(seconds=n - i), content=content or f"ERROR line {i}",
                source_ref="http://127.0.0.1:8001/loki/api/v1/query_range?query=...", query='{service="paymentservice"}',
                relevance=relevance if relevance is not None else i / n))
        db.commit()
    finally:
        db.close()


def add_source_state(iid, source, state, detail):
    from app.db.models import SourceResultRow
    from app.db.session import SessionLocal
    db = SessionLocal()
    try:
        db.add(SourceResultRow(incident_id=iid, round=0, source=source, label=f"{source}: paymentservice", state=state,
                               detail=detail, query="q", window_start=NOW - timedelta(minutes=5), window_end=NOW))
        db.commit()
    finally:
        db.close()


def package(client, iid, **params):
    r = client.get(f"/api/v1/incidents/{iid}/evidence/package", params=params)
    assert r.status_code == 200, r.text
    return r.json()


# ----------------------------------------------------------------------------- shape and content
def test_unknown_incident_is_404(client):
    assert client.get("/api/v1/incidents/INC-999/evidence/package").status_code == 404


def test_round_outside_the_investigation_bound_is_rejected(client):
    iid = incident(client)
    assert client.get(f"/api/v1/incidents/{iid}/evidence/package", params={"round": 4}).status_code == 422
    assert client.get(f"/api/v1/incidents/{iid}/evidence/package", params={"round": 0}).status_code == 422


def test_no_evidence_yet_is_reported_not_hidden(client):
    iid = incident(client)
    body = package(client, iid)
    assert body["collected_at"] is None and body["stale"] is True
    assert body["package"]["evidence"] == [] and body["package"]["omitted_evidence"] == 0


def test_every_record_carries_its_id_time_and_a_locator_most_relevant_first(client):
    iid = incident(client)
    add_evidence(iid, 3)
    items = package(client, iid)["package"]["evidence"]
    assert [e["id"] for e in items] == ["EV-003", "EV-002", "EV-001"]          # highest relevance first
    for e in items:
        assert e["timestamp"].endswith("Z") and e["source_record_id"].startswith("paymentservice-7d9f@")
        assert "source_ref" not in e and "query" not in e                       # long internal URLs never go to the model


def test_package_has_every_section_the_investigation_engine_expects(client):
    iid = incident(client)
    pkg = package(client, iid, round=2)["package"]
    for key in ("incident", "anomalies", "related_services", "dependency_hint", "window", "evidence", "evidence_quality",
                "evidence_gaps", "allowed_metrics", "investigation_round", "maximum_rounds", "omitted_evidence", "package_version"):
        assert key in pkg
    assert pkg["incident"]["id"] == iid and pkg["investigation_round"] == 2 and pkg["maximum_rounds"] == 3


# ----------------------------------------------------------------------------- origin vs symptom
def test_each_anomaly_says_whether_it_is_the_origin_or_a_symptom(client):
    iid = incident(client, "paymentservice", "error_rate")
    joined = client.post("/api/v1/incidents/events",
                         json=ev("checkoutservice", metric="latency_p95", at=NOW + timedelta(seconds=30))).json()
    assert joined["incident_id"] == iid                                        # checkout calls payment: grouped
    roles = {a["service"]: a["role"] for a in package(client, iid)["package"]["anomalies"]}
    assert roles == {"paymentservice": "origin", "checkoutservice": "downstream_symptom"}


# ----------------------------------------------------------------------------- safety: redaction, size, gaps
def test_sensitive_data_is_redacted_before_it_reaches_the_package(client):
    from app.services.redaction import assert_clean
    iid = incident(client)
    add_evidence(iid, 1, content="charge failed for alice@example.com card 4111 1111 1111 1111 from 10.0.0.12")
    pkg = package(client, iid)["package"]
    text = pkg["evidence"][0]["content"]
    assert "alice@example.com" not in text and "4111" not in text and "10.0.0.12" not in text
    assert_clean(pkg)                                                          # the same last gate Gemini's client applies


def test_oversized_package_drops_the_least_relevant_and_counts_what_it_dropped(client, monkeypatch):
    from app.core.config import get_settings
    iid = incident(client)
    add_evidence(iid, 40, content="x" * 200)
    full = package(client, iid)["package"]
    assert full["omitted_evidence"] == 0 and len(full["evidence"]) == 40
    monkeypatch.setattr(get_settings(), "max_prompt_chars", 6000)
    body = package(client, iid)
    kept, dropped = body["package"]["evidence"], body["package"]["omitted_evidence"]
    assert dropped > 0 and len(kept) + dropped == 40
    assert body["package_chars"] <= 6000
    assert kept[0]["id"] == "EV-040"                                           # the most relevant record survives


def test_failed_and_sampled_sources_are_listed_as_gaps(client):
    iid = incident(client)
    add_source_state(iid, "loki", "OK", "12 lines")
    add_source_state(iid, "jaeger", "SAMPLED", "traces sampled at 10%")
    add_source_state(iid, "kubernetes", "ERROR", "API unreachable")
    pkg = package(client, iid)["package"]
    assert pkg["evidence_quality"] == {"loki": "OK", "jaeger": "SAMPLED", "kubernetes": "ERROR"}
    assert {(g["source"], g["state"]) for g in pkg["evidence_gaps"]} == {("jaeger", "SAMPLED"), ("kubernetes", "ERROR")}


# ----------------------------------------------------------------------------- read-only + integration with Member 4
def test_the_endpoint_is_read_only(client):
    iid = incident(client)
    add_evidence(iid, 2)
    before = client.get(f"/api/v1/incidents/{iid}/evidence").json()
    package(client, iid)
    package(client, iid)
    after = client.get(f"/api/v1/incidents/{iid}/evidence").json()
    assert before["evidence"] == after["evidence"] and before["retrievals"] == after["retrievals"]


def test_investigation_engine_sends_exactly_this_package(client):
    """Member 4's investigation.build_package must now delegate to the Member 3 package builder."""
    from app.core.config import get_settings
    from app.db.models import Incident
    from app.db.session import SessionLocal
    from app.services import evidence as E
    from app.services import investigation as inv
    from app.services.topology import get_topology
    iid = incident(client)
    add_evidence(iid, 3)
    db = SessionLocal()
    try:
        inc = db.get(Incident, iid)
        ctx = E.resolve_context(inc, get_topology())
        sent = inv.build_package(db, get_settings(), inc, ctx, 1)
    finally:
        db.close()
    shown = package(client, iid)["package"]
    # The window ends at "now" while an incident is young, so two builds a second apart may differ only there.
    sent.pop("window"), shown.pop("window")
    assert json.dumps(sent, sort_keys=True, default=str) == json.dumps(shown, sort_keys=True, default=str)


def test_route_is_registered_and_get_only(client):
    from app.main import app
    ops = app.openapi()["paths"]["/api/v1/incidents/{incident_id}/evidence/package"]
    assert set(ops) == {"get"}
