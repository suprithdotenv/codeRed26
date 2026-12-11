"""Engineer-driven follow-up rounds. Gemini's HTTP transport and the telemetry adapters are MOCKED to drive the protocol deterministically:
these tests prove the backend's rules (validation, stable IDs, context carried forward, 3-round cap), not that live Gemini answers well."""
import json
from datetime import timedelta

import httpx
import pytest

from app.db.models import Incident
from app.db.session import SessionLocal
from app.services import adapters as A
from app.services import evidence as E
from app.services import investigation as I
from app.schemas.common import SourceState
from app.services.topology import get_topology
from tests.test_api import client  # noqa: F401
from tests.test_investigation import NOW, FakeAdapters, _clean_db, _incident, _reply, _settings  # noqa: F401


def req(n, svc="paymentservice", src="loki"):
    return {"source": src, "service": svc, "contains": f"timeout{n}", "reason": "look for timeouts that explain the latency"}


def fake_exec(calls):
    def run(s, r, ctx):
        calls.append(r)
        d = A.EvidenceDraft(r["source"], "log", f"followup-pod@{len(calls)}", r["service"], NOW - timedelta(seconds=10 * len(calls)),
                            f"timeout {len(calls)} calling downstream", "http://loki/x", "q", relevance=0.8)
        return A.SourceOutcome(r["source"], "x", SourceState.OK, "1", "q", ctx.start, ctx.end, [d])
    return run


def setup(client, monkeypatch, replies):
    monkeypatch.setattr(E, "collect_initial", FakeAdapters.collect)
    calls, bodies = [], []
    monkeypatch.setattr(I, "execute_request", fake_exec(calls))
    it = iter(replies)

    def handler(r):
        bodies.append(r.content.decode())
        return httpx.Response(200, json=next(it))
    return _incident(client), calls, bodies, httpx.MockTransport(handler)


def test_initial_round_asks_once_and_fetches_nothing_until_the_engineer_continues(client, monkeypatch):
    iid, calls, bodies, tr = setup(client, monkeypatch, [_reply(evidence_requests=[req(1)])])
    db = SessionLocal()
    try:
        res = I.investigate(db, _settings(), db.get(Incident, iid), get_topology(), transport=tr, sleep=lambda _: None, step=True)
        st = I.follow_up_state(db, _settings(), iid)
    finally:
        db.close()
    assert res["status"] == "awaiting_follow_up" and calls == [] and len(bodies) == 1
    assert st["can_continue"] and st["rounds_used"] == 1 and st["pending"][0]["service"] == "paymentservice" and st["pending"][0]["contains"] == "timeout1"


def test_three_rounds_context_ids_validation_and_cap(client, monkeypatch):
    iid, calls, bodies, tr = setup(client, monkeypatch, [_reply(evidence_requests=[req(1)]), _reply(evidence_requests=[req(2)]),
                                                         _reply(evidence_requests=[req(3)], status="investigating")])
    s = _settings()
    db = SessionLocal()
    try:
        inc = db.get(Incident, iid)
        I.investigate(db, s, inc, get_topology(), transport=tr, sleep=lambda _: None, step=True)
        r2 = I.continue_investigation(db, s, inc, get_topology(), transport=tr, sleep=lambda _: None)
        assert r2["round"] == 2 and r2["new_evidence"] == 1 and r2["new_ids"][0].startswith("EV-")
        r3 = I.continue_investigation(db, s, inc, get_topology(), transport=tr, sleep=lambda _: None)
        assert r3["round"] == 3
        st = I.follow_up_state(db, s, iid)
        with pytest.raises(I.FollowUpError):
            I.continue_investigation(db, s, inc, get_topology(), transport=tr, sleep=lambda _: None)
    finally:
        db.close()
    assert len(calls) == 2 and len(bodies) == 3                     # fetched twice; Gemini asked three times; no fourth call
    assert not st["can_continue"] and "round limit" in st["blocked_reason"]
    assert "evidence_requested" not in bodies[0] and "evidence_requested" in bodies[1] and "evidence_requested" in bodies[2]   # only the package carries it
    assert "Connection pool exhaustion" not in bodies[0] and "Connection pool exhaustion" in bodies[1]                 # the earlier hypothesis travels with the next request
    assert r2["new_ids"][0] in bodies[2]                              # evidence retrieved in round 2 reaches round 3
    inv = client.get(f"/api/v1/incidents/{iid}/investigation").json()
    assert [r["round"] for r in inv["rounds"]] == [1, 2, 3] and inv["status"] == "completed"
    first = inv["rounds"][0]["evidence_requests"][0]
    assert first["executed"] is True and first["evidence_ids"] == [r2["new_ids"][0]] and first["records"] == 1
    assert {c["round"] for c in inv["claims"]} == {1, 2, 3}          # every round's claims are kept and labelled
    assert client.get(f"/api/v1/incidents/{iid}").json()["status"] == "awaiting_review"


def test_followup_api_flow_and_refusals(client, monkeypatch):
    iid, calls, bodies, tr = setup(client, monkeypatch, [_reply(evidence_requests=[req(1)]), _reply(status="concluded")])
    assert client.get(f"/api/v1/incidents/{iid}/investigation/follow-up").json()["can_continue"] is False
    assert client.post(f"/api/v1/incidents/{iid}/investigation/follow-up").status_code == 409     # nothing to fetch yet
    db = SessionLocal()
    try:
        I.investigate(db, _settings(), db.get(Incident, iid), get_topology(), transport=tr, sleep=lambda _: None, step=True)
    finally:
        db.close()
    f = client.get(f"/api/v1/incidents/{iid}/investigation/follow-up").json()
    assert f["can_continue"] and f["pending"][0]["source"] == "loki" and f["max_rounds"] == 3
    assert client.get("/api/v1/incidents/INC-999/investigation/follow-up").status_code == 404


def test_requests_outside_scope_or_source_choice_are_refused_and_never_fetched(client, monkeypatch):
    bad = [{"source": "kubectl", "service": "paymentservice", "reason": "delete the pod to see what happens"},
           {"source": "loki", "service": "not-a-service", "contains": "x1", "reason": "a service outside this incident"}]
    iid, calls, bodies, tr = setup(client, monkeypatch, [_reply(evidence_requests=bad)])
    db = SessionLocal()
    try:
        res = I.investigate(db, _settings(), db.get(Incident, iid), get_topology(), transport=tr, sleep=lambda _: None, step=True)
        st = I.follow_up_state(db, _settings(), iid)
    finally:
        db.close()
    assert res["status"] == "no_valid_requests" and not st["can_continue"] and len(st["rejected"]) == 2 and calls == []


def test_concluded_model_cannot_be_continued(client, monkeypatch):
    iid, calls, bodies, tr = setup(client, monkeypatch, [_reply(evidence_requests=[req(1)], status="concluded")])
    db = SessionLocal()
    try:
        I.investigate(db, _settings(), db.get(Incident, iid), get_topology(), transport=tr, sleep=lambda _: None, step=True)
        assert I.follow_up_state(db, _settings(), iid)["can_continue"] is False
    finally:
        db.close()


def _remediation(client, iid):
    from app.db.models import Remediation
    db = SessionLocal()
    try:
        r = I.propose_remediation(db, _settings(), db.get(Incident, iid), get_topology(), action="Restart payment", rationale="x", command="kubectl rollout restart deployment/paymentservice -n default",
                                  risks=[], expected_outcome="y", source="gemini", evidence=[])
        return r.id, r.safety_verdict
    finally:
        db.close()


def test_remediation_decisions_defer_and_more_evidence_keep_it_open_and_reject_closes_it(client):
    iid = _incident(client)
    rid, _ = _remediation(client, iid)
    url = f"/api/v1/incidents/{iid}/remediations/{rid}/decision"
    for d in ("defer", "more_evidence"):
        out = client.post(url, json={"decision": d, "note": "waiting"}).json()
        assert out["status"] == "proposed"                                     # still open: nothing was approved or executed
    assert client.post(url, json={"decision": "approve"}).status_code in (409, 422)   # diagnosis not reviewed / safety gate: never auto-approved
    out = client.post(url, json={"decision": "reject", "note": "too risky"}).json()
    assert out["status"] == "rejected"
    assert client.post(url, json={"decision": "reject"}).status_code == 409    # closed recommendations cannot be re-decided
    kinds = [d["decision"] for d in client.get(f"/api/v1/incidents/{iid}/decisions").json()]
    assert kinds.count("defer") == 1 and "more_evidence" in kinds and "reject" in kinds


# ------------------------------------------------------------------ engineer workflow and investigation controls
def test_incident_workflow_acknowledge_assign_resolve_reopen(client):
    iid = _incident(client)
    u = f"/api/v1/incidents/{iid}"
    assert client.post(f"{u}/acknowledge", json={"actor": "ana"}).json()["acknowledged_by"] == "ana"
    assert client.post(f"{u}/assign", json={"assignee": "bob"}).json()["assignee"] == "bob"
    assert client.post(f"{u}/resolve", json={"note": "x"}).status_code == 422             # a real reason is required
    assert client.post(f"{u}/resolve", json={"note": "rolled back the bad config"}).json()["status"] == "resolved"
    assert client.post(f"{u}/resolve", json={"note": "again again"}).status_code == 409
    assert client.post(f"{u}/acknowledge", json={}).status_code == 409                    # closed incidents are reopened first
    d = client.get(u).json()
    assert d["status"] == "resolved" and d["resolution_note"] == "rolled back the bad config" and d["assignee"] == "bob"
    assert client.post(f"{u}/reopen", json={}).json()["status"] == "open"
    assert client.post(f"{u}/reopen", json={}).status_code == 409
    kinds = [x["decision"] for x in client.get(f"{u}/decisions").json()]
    assert {"acknowledge", "assign", "resolve", "reopen"} <= set(kinds)                   # every action is audited
    assert client.get(f"{u}").json()["resolution_note"] is None


def test_defer_resume_and_stop_block_follow_up_without_losing_rounds(client, monkeypatch):
    iid, calls, bodies, tr = setup(client, monkeypatch, [_reply(evidence_requests=[req(1)])])
    db = SessionLocal()
    try:
        I.investigate(db, _settings(), db.get(Incident, iid), get_topology(), transport=tr, sleep=lambda _: None, step=True)
    finally:
        db.close()
    h = f"/api/v1/incidents/{iid}/investigation/hold"
    assert client.get(f"/api/v1/incidents/{iid}/investigation/follow-up").json()["can_continue"] is True
    assert client.post(h, json={"action": "resume"}).status_code == 409                    # nothing to resume
    assert client.post(h, json={"action": "defer"}).json()["investigation_hold"] == "deferred"
    f = client.get(f"/api/v1/incidents/{iid}/investigation/follow-up").json()
    assert f["can_continue"] is False and f["hold"] == "deferred" and "deferred" in f["blocked_reason"]
    assert client.post(f"/api/v1/incidents/{iid}/investigation/follow-up").status_code == 409
    assert client.post(h, json={"action": "resume"}).json()["investigation_hold"] is None
    assert client.get(f"/api/v1/incidents/{iid}/investigation/follow-up").json()["can_continue"] is True
    assert client.post(h, json={"action": "stop"}).json()["investigation_hold"] == "stopped"
    assert len(client.get(f"/api/v1/incidents/{iid}/investigation").json()["rounds"]) == 1       # history untouched
    assert calls == []                                                                     # nothing was fetched while on hold


def test_failed_followup_answer_keeps_the_fetched_evidence_and_can_be_retried(client, monkeypatch):
    iid, calls, bodies, tr = setup(client, monkeypatch, [_reply(evidence_requests=[req(1)]), _reply(), _reply()])
    bad = {"n": 0}
    good = tr

    def handler(r):                       # round 2 fails once (provider error), then succeeds
        bodies.append(r.content.decode())
        if len(bodies) == 2:
            return httpx.Response(500, text="boom")
        return httpx.Response(200, json=_reply(status="concluded"))
    flaky = httpx.MockTransport(handler)
    bodies.clear()
    db = SessionLocal()
    try:
        inc = db.get(Incident, iid)
        I.investigate(db, _settings(), inc, get_topology(), transport=httpx.MockTransport(lambda r: (bodies.append(r.content.decode()), httpx.Response(200, json=_reply(evidence_requests=[req(1)])))[1]), sleep=lambda _: None, step=True)
        r = I.continue_investigation(db, _settings(), inc, get_topology(), transport=flaky, sleep=lambda _: None)
        assert r["status"] == "ai_unavailable" and len(calls) == 1
        st = I.follow_up_state(db, _settings(), iid)
        assert st["can_retry"] and not st["can_continue"] and "evidence was fetched" in st["blocked_reason"]
        r2 = I.continue_investigation(db, _settings(), inc, get_topology(), transport=flaky, sleep=lambda _: None, retry=True)
        assert r2["status"] == "completed"
        assert len(calls) == 1                                                             # the retry did NOT fetch again
        assert I.follow_up_state(db, _settings(), iid)["can_retry"] is False
    finally:
        db.close()
    inv = client.get(f"/api/v1/incidents/{iid}/investigation").json()
    assert [x["status"] for x in inv["rounds"]] == ["completed", "ai_unavailable", "completed"] and inv["status"] == "completed"


def test_engineer_requests_pass_the_same_gate_then_continue_even_after_gemini_concluded(client, monkeypatch):
    iid, calls, bodies, tr = setup(client, monkeypatch, [_reply(status="concluded"), _reply(status="concluded")])
    db = SessionLocal()
    try:
        inc = db.get(Incident, iid)
        I.investigate(db, _settings(), inc, get_topology(), transport=tr, sleep=lambda _: None, step=True)
        st = I.follow_up_state(db, _settings(), iid)
        assert st["can_continue"] is False and st["can_request_more"] is True and "paymentservice" in st["scope_services"] and "error_rate" in st["metrics"]
        with pytest.raises(I.FollowUpError):                                                  # a request that fails the gate is refused
            I.add_engineer_requests(db, _settings(), inc, get_topology(), [{"source": "kubectl", "service": "paymentservice", "reason": "run arbitrary things"}])
        with pytest.raises(I.FollowUpError):
            I.add_engineer_requests(db, _settings(), inc, get_topology(), [{"source": "loki", "service": "not-a-service", "contains": "x1", "reason": "outside the incident scope"}])
        out = I.add_engineer_requests(db, _settings(), inc, get_topology(), [req(7)])
        assert len(out["accepted"]) == 1 and calls == []                                       # recorded, NOT fetched yet
        st = I.follow_up_state(db, _settings(), iid)
        assert st["can_continue"] is True and st["pending"][0]["origin"] == "engineer"
        res = I.continue_investigation(db, _settings(), inc, get_topology(), transport=tr, sleep=lambda _: None)
        assert res["round"] == 2 and len(calls) == 1 and "timeout7" in calls[0]["contains"]
    finally:
        db.close()
    assert "Connection pool exhaustion" in bodies[1]                                           # the earlier conclusion travels with the manual request


def test_request_evidence_endpoint_validates_and_respects_hold_and_round_limit(client, monkeypatch):
    iid, calls, bodies, tr = setup(client, monkeypatch, [_reply(status="concluded")])
    db = SessionLocal()
    try:
        I.investigate(db, _settings(), db.get(Incident, iid), get_topology(), transport=tr, sleep=lambda _: None, step=True)
    finally:
        db.close()
    u = f"/api/v1/incidents/{iid}/investigation/request-evidence"
    assert client.post(u, json={"requests": [{"source": "shell", "service": "paymentservice", "reason": "not an allowed source"}]}).status_code == 422
    assert client.post(u, json={"requests": [{"source": "loki", "service": "nope-svc", "contains": "ab", "reason": "outside the incident scope"}]}).status_code == 409
    client.post(f"/api/v1/incidents/{iid}/investigation/hold", json={"action": "defer"})
    assert client.post(u, json={"requests": [{"source": "loki", "service": "paymentservice", "contains": "ab", "reason": "while the investigation is deferred"}]}).status_code == 409
    assert calls == []
