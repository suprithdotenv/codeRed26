"""Engineer context and questions during an investigation, and the engineer's 'applied' attestation. Gemini's transport is MOCKED: these prove the
backend rules (what is sent, round limit, redaction, hold), not how well Gemini answers."""
import json

import httpx
import pytest

from app.db.models import EngineerMessage, Incident, InvestigationRound
from app.db.session import SessionLocal
from app.services import evidence as E
from app.services import investigation as I
from app.services.topology import get_topology
from tests.test_api import client  # noqa: F401
from tests.test_follow_up import _remediation
from tests.test_investigation import FakeAdapters, _clean_db, _incident, _reply, _settings  # noqa: F401


def _first_round(client, monkeypatch, bodies, replies):
    monkeypatch.setattr(E, "collect_initial", FakeAdapters.collect)
    iid = _incident(client)
    it = iter(replies)

    def handler(r):
        raw = json.loads(r.content)
        text = raw["contents"][0]["parts"][0]["text"]        # the evidence package, as the model receives it
        try:
            bodies.append(json.loads(text))
        except ValueError:
            bodies.append({"_raw": text})
        return httpx.Response(200, json=next(it))
    tr = httpx.MockTransport(handler)
    db = SessionLocal()
    try:
        I.investigate(db, _settings(), db.get(Incident, iid), get_topology(), transport=tr, sleep=lambda _: None, step=True)
    finally:
        db.close()
    return iid, tr


def test_a_question_starts_a_real_round_with_the_message_attached_and_the_answer_stored(client, monkeypatch):
    bodies = []
    iid, tr = _first_round(client, monkeypatch, bodies, [_reply(status="investigating"), _reply(status="concluded", answer_to_engineer="EV-001 shows the pool limit was hit.")])
    db = SessionLocal()
    try:
        m = I.add_engineer_message(db, _settings(), db.get(Incident, iid), "question", "Why does EV-001 support the pool claim?")
        res = I.continue_investigation(db, _settings(), db.get(Incident, iid), get_topology(), transport=tr, sleep=lambda _: None, engineer_turn=True, message_id=m.id)
        rounds = db.query(InvestigationRound).filter_by(incident_id=iid).order_by(InvestigationRound.round).all()
    finally:
        db.close()
    assert res["status"] == "completed" and [r.round for r in rounds] == [1, 2]
    assert rounds[1].engineer_answer == "EV-001 shows the pool limit was hit." and rounds[1].trigger_message_id == m.id
    sent = bodies[1]
    assert sent["engineer_messages"] == [{"after_round": 1, "kind": "question", "text": "Why does EV-001 support the pool claim?"}]
    assert "previous_rounds" in sent and len(sent["previous_rounds"]) == 1, "earlier rounds travel with the question"
    assert "engineer_messages" not in bodies[0]


def test_context_notes_wait_for_the_next_round_and_cost_nothing(client, monkeypatch):
    bodies = []
    iid, tr = _first_round(client, monkeypatch, bodies, [_reply()])
    db = SessionLocal()
    try:
        I.add_engineer_message(db, _settings(), db.get(Incident, iid), "context", "We deployed checkout v2 at 10:02.")
        used = I.follow_up_state(db, _settings(), iid)["rounds_used"]
        n = db.query(EngineerMessage).count()
    finally:
        db.close()
    assert used == 1 and n == 1 and len(bodies) == 1, "no Gemini call and no round for a note"


def test_secrets_in_a_message_are_redacted_and_bad_input_is_refused(client, monkeypatch):
    bodies = []
    iid, _ = _first_round(client, monkeypatch, bodies, [_reply()])
    db = SessionLocal()
    try:
        inc = db.get(Incident, iid)
        m = I.add_engineer_message(db, _settings(), inc, "context", "the key is AIzaSyA1234567890abcdefghijklmnopqrstuv and token=abcdef123456")
        assert "AIzaSy" not in m.text
        for kind, text in [("context", "no"), ("context", "x" * 1001), ("chat", "hello there")]:
            with pytest.raises(I.FollowUpError):
                I.add_engineer_message(db, _settings(), inc, kind, text)
    finally:
        db.close()


def test_questions_respect_the_three_round_limit_and_hold(client, monkeypatch):
    bodies = []
    iid, tr = _first_round(client, monkeypatch, bodies, [_reply(), _reply(), _reply()])
    db = SessionLocal()
    try:
        for n in range(2):
            m = I.add_engineer_message(db, _settings(), db.get(Incident, iid), "question", f"question number {n}?")
            I.continue_investigation(db, _settings(), db.get(Incident, iid), get_topology(), transport=tr, sleep=lambda _: None, engineer_turn=True, message_id=m.id)
        assert I.follow_up_state(db, _settings(), iid)["rounds_used"] == 3
        with pytest.raises(I.FollowUpError):
            I.add_engineer_message(db, _settings(), db.get(Incident, iid), "question", "a fourth round?")
        db.get(Incident, iid).investigation_hold = "defer"
        db.commit()
        with pytest.raises(I.FollowUpError):
            I.add_engineer_message(db, _settings(), db.get(Incident, iid), "context", "while deferred")
    finally:
        db.close()


def test_messages_endpoint_and_applied_attestation_rules(client, monkeypatch):
    bodies = []
    iid, _ = _first_round(client, monkeypatch, bodies, [_reply()])
    assert client.post(f"/api/v1/incidents/{iid}/investigation/messages", json={"kind": "context", "text": "Traffic doubled at 10:00"}).status_code == 202
    fu = client.get(f"/api/v1/incidents/{iid}/investigation/follow-up").json()
    assert [m["kind"] for m in fu["messages"]] == ["context"]
    assert client.post(f"/api/v1/incidents/{iid}/investigation/messages", json={"kind": "chat", "text": "hello there"}).status_code == 422
    rid, verdict = _remediation(client, iid)
    # 'applied' is refused until the recommendation is approved, and approval itself requires a reviewed diagnosis
    assert client.post(f"/api/v1/incidents/{iid}/remediations/{rid}/decision", json={"decision": "applied"}).status_code == 409
    if verdict == "allowed":
        client.post(f"/api/v1/incidents/{iid}/decision", json={"decision": "confirm"})
        assert client.post(f"/api/v1/incidents/{iid}/remediations/{rid}/decision", json={"decision": "approve"}).status_code == 200
        r = client.post(f"/api/v1/incidents/{iid}/remediations/{rid}/decision", json={"decision": "applied", "note": "ran it by hand"})
        assert r.status_code == 200 and r.json()["status"] == "applied" and r.json()["executes_automatically"] is False
        assert client.post(f"/api/v1/incidents/{iid}/remediations/{rid}/decision", json={"decision": "applied"}).status_code == 409
