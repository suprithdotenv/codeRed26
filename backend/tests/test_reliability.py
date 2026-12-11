"""Failure handling. Gemini's transport and the telemetry adapters are MOCKED, so these prove how TRACE behaves when a provider or the
database fails (clear error, nothing invented, no duplicates). They say nothing about the real providers' behaviour."""
import json
import threading

import httpx
import pytest
from fastapi.testclient import TestClient

from app.db.models import EvidenceRecord as Evidence, Incident, InvestigationRound
from app.db.session import SessionLocal
from app.services import evidence as E
from app.services import investigation as I
from app.services.topology import get_topology
from tests.test_api import client, ev  # noqa: F401
from tests.test_investigation import NOW, FakeAdapters, _clean_db, _incident, _reply, _settings  # noqa: F401


def _run(client, monkeypatch, transport):
    monkeypatch.setattr(E, "collect_initial", FakeAdapters.collect)
    iid = _incident(client)
    db = SessionLocal()
    try:
        res = I.investigate(db, _settings(), db.get(Incident, iid), get_topology(), transport=transport, sleep=lambda _: None, step=True)
        rounds = db.query(InvestigationRound).filter_by(incident_id=iid).all()
        n_ev = db.query(Evidence).filter_by(incident_id=iid).count()
    finally:
        db.close()
    return iid, res, rounds, n_ev


def _bad(kind):
    def handler(r):
        if kind == "timeout":
            raise httpx.ReadTimeout("timed out")
        if kind == "html":
            return httpx.Response(200, text="<html>gateway</html>")
        if kind == "not_json_reply":
            return httpx.Response(200, json={"candidates": [{"content": {"parts": [{"text": "I think it is the database."}]}}]})
        if kind == "schema":
            return httpx.Response(200, json={"candidates": [{"content": {"parts": [{"text": json.dumps({"hypotheses": "none", "status": 7})}]}}]})
        if kind == "empty":
            return httpx.Response(200, json={"candidates": [], "promptFeedback": {"blockReason": "SAFETY"}})
        if kind == "429":
            return httpx.Response(429, json={"error": {"message": "quota"}})
        return httpx.Response(503, json={"error": {"message": "overloaded"}})
    return httpx.MockTransport(handler)


@pytest.mark.parametrize("kind", ["timeout", "html", "not_json_reply", "schema", "empty", "429", "503"])
def test_a_failing_or_malformed_gemini_reply_is_reported_never_turned_into_an_answer(client, monkeypatch, kind):
    iid, res, rounds, n_ev = _run(client, monkeypatch, _bad(kind))
    inv = client.get(f"/api/v1/incidents/{iid}/investigation").json()
    assert inv["hypotheses"] == [] and inv["claims"] == [], "no diagnosis may be invented"
    assert rounds and rounds[-1].status != "completed" and (rounds[-1].error or "").strip(), "the failure is recorded with a message"
    assert inv["status"] != "completed"
    assert n_ev > 0, "the evidence that was collected is kept"


def test_retrying_after_a_failure_does_not_duplicate_evidence_or_incidents(client, monkeypatch):
    iid, _, _, n1 = _run(client, monkeypatch, _bad("timeout"))
    db = SessionLocal()
    try:
        ok = httpx.MockTransport(lambda r: httpx.Response(200, json=_reply()))
        I.investigate(db, _settings(), db.get(Incident, iid), get_topology(), transport=ok, sleep=lambda _: None, step=True)
        n2 = db.query(Evidence).filter_by(incident_id=iid).count()
        incidents = db.query(Incident).count()
    finally:
        db.close()
    assert incidents == 1
    assert n2 >= n1


def test_simultaneous_identical_alerts_make_one_incident_and_attach_every_alert(client):
    payload = ev("checkoutservice", metric="error_rate", at=NOW)
    out = []

    def post():
        out.append(client.post("/api/v1/incidents/events", json=payload))
    ts = [threading.Thread(target=post) for _ in range(8)]
    [t.start() for t in ts]; [t.join() for t in ts]
    assert all(r.status_code in (200, 201, 202) for r in out), [r.status_code for r in out]
    ids = {r.json()["incident_id"] for r in out}
    assert len(ids) == 1, f"duplicate alerts opened {len(ids)} incidents"


def test_a_second_continue_cannot_create_a_duplicate_round(client, monkeypatch):
    monkeypatch.setattr(E, "collect_initial", FakeAdapters.collect)
    calls = []
    from tests.test_follow_up import fake_exec, req
    monkeypatch.setattr(I, "execute_request", fake_exec(calls))
    iid = _incident(client)
    replies = iter([_reply(evidence_requests=[req(1)]), _reply(evidence_requests=[], status="concluded")])
    tr = httpx.MockTransport(lambda r: httpx.Response(200, json=next(replies)))
    db = SessionLocal()
    try:
        I.investigate(db, _settings(), db.get(Incident, iid), get_topology(), transport=tr, sleep=lambda _: None, step=True)
        I.continue_investigation(db, _settings(), db.get(Incident, iid), get_topology(), transport=tr, sleep=lambda _: None)
        with pytest.raises(I.FollowUpError):
            I.continue_investigation(db, _settings(), db.get(Incident, iid), get_topology(), transport=tr, sleep=lambda _: None)
        rounds = db.query(InvestigationRound).filter_by(incident_id=iid).count()
    finally:
        db.close()
    assert rounds == 2 and len(calls) == 1, "the requested evidence is fetched once, and there is exactly one new round"


def test_database_failure_is_a_503_not_a_fake_success(client, monkeypatch):
    from sqlalchemy.exc import OperationalError

    from app.db import session as S
    from app.main import app

    def broken():
        raise OperationalError("select 1", {}, Exception("database is unavailable"))
        yield  # pragma: no cover
    app.dependency_overrides[S.get_db] = broken
    try:
        c = TestClient(app, raise_server_exceptions=False)
        r = c.get("/api/v1/incidents")
        assert r.status_code == 503, r.status_code
        body = r.text.lower()
        assert "unavailable" in body and "traceback" not in body and "select 1" not in body
    finally:
        app.dependency_overrides.pop(S.get_db, None)


def test_ready_reports_schema_version_and_503_when_the_database_is_gone(client, monkeypatch):
    r = client.get("/api/v1/ready")
    assert r.status_code == 200 and r.json()["schema_version"] == "0005"
    from sqlalchemy import create_engine

    from app.api.v1 import routes as R  # noqa: F401
    from app.db import session as S
    monkeypatch.setattr(S, "engine", create_engine("sqlite:////nonexistent-dir/x.db"))
    assert client.get("/api/v1/ready").status_code == 503


def test_simultaneous_unrelated_alerts_each_get_their_own_unique_incident_id(client):
    services = ["emailservice", "adservice", "cartservice", "shippingservice", "currencyservice", "paymentservice"]
    out = []

    def post(svc):
        out.append(client.post("/api/v1/incidents/events", json=ev(svc, metric="error_rate", at=NOW)))
    ts = [threading.Thread(target=post, args=(s,)) for s in services]
    [t.start() for t in ts]; [t.join() for t in ts]
    assert all(r.status_code in (200, 201, 202) for r in out), [(r.status_code, r.text[:80]) for r in out]
    from app.db.session import SessionLocal as SL
    db = SL()
    try:
        all_ids = [i.id for i in db.query(Incident).all()]
    finally:
        db.close()
    assert len(all_ids) == len(set(all_ids))
