"""Protocol tests for the investigation loop. Gemini's HTTP transport is mocked ONLY to drive the loop deterministically;
these tests prove validation / bounds / honesty of the backend, not that Gemini produces good diagnoses."""
import json
from datetime import datetime, timedelta, timezone

import httpx
import pytest

from app.core.config import Settings
from app.db.models import Incident
from app.db.session import SessionLocal
from app.services import adapters as A
from app.services import evidence as E
from app.services import investigation as I
from app.schemas.common import SourceState
from app.services.topology import get_topology
from tests.test_api import client, ev  # noqa: F401  (fixtures/helpers)

NOW = datetime.now(timezone.utc)


@pytest.fixture(autouse=True)
def _clean_db(client):
    """Each test starts with empty tables (grouping would otherwise merge tests' incidents)."""
    from app.db.session import Base, engine
    with engine.begin() as c:
        for t in reversed(Base.metadata.sorted_tables):
            c.execute(t.delete())
    yield


def _incident(client):
    r = client.post("/api/v1/incidents/events", json=ev("paymentservice", metric="error_rate", at=NOW - timedelta(minutes=2))).json()
    return r["incident_id"]


def _ctx(db, iid):
    return E.resolve_context(db.get(Incident, iid), get_topology())


def test_unavailable_without_key_creates_no_hypotheses_and_keeps_evidence_states(client):
    iid = _incident(client)
    assert client.post(f"/api/v1/incidents/{iid}/investigate").status_code == 202  # background task runs inside TestClient
    inv = client.get(f"/api/v1/incidents/{iid}/investigation").json()
    assert inv["status"] == "unavailable" and inv["hypotheses"] == [] and inv["claims"] == []
    assert inv["rounds"][0]["status"] == "ai_unavailable" and "unavailable" in inv["rounds"][0]["error"]
    ev_ = client.get(f"/api/v1/incidents/{iid}/evidence").json()
    # sources are unreachable in tests: every retrieval is ERROR (never EMPTY/OK), and no record was fabricated
    assert ev_["evidence"] == [] and set(ev_["quality"].values()) == {"ERROR"}
    detail = client.get(f"/api/v1/incidents/{iid}").json()
    assert detail["ai_investigation"] == "unavailable" and detail["basic_summary"]
    # An "AI was unavailable" round produced no analysis, so it does not lock the incident: a retry is allowed (R9) and the
    # first round stays in the history, numbered before the retry.
    assert client.post(f"/api/v1/incidents/{iid}/investigate").status_code == 202
    again = client.get(f"/api/v1/incidents/{iid}/investigation").json()
    assert [r["round"] for r in again["rounds"]] == [1, 2] and all(r["status"] == "ai_unavailable" for r in again["rounds"])
    assert again["rounds"][0]["started_at"] <= again["rounds"][1]["started_at"]


def test_validate_request_rules(client):
    iid = _incident(client)
    db = SessionLocal()
    try:
        ctx = _ctx(db, iid)
        topo, now = get_topology(), datetime.now(timezone.utc)
        svc = ctx.services[0]
        v = lambda req, done=None: I.validate_request(req, ctx, topo, done or set(), now)  # noqa: E731
        assert v({"source": "prometheus", "metric": "latency_p95", "service": svc, "reason": "check latency at origin"})[0]
        assert not v({"source": "shell", "service": svc, "reason": "run something please"})[0]
        assert not v({"source": "prometheus", "metric": "node_load1", "service": svc, "reason": "arbitrary metric name"})[0]
        assert not v({"source": "prometheus", "metric": "error_rate", "service": "adservice", "reason": "outside incident scope"})[0] or "adservice" in ctx.services
        assert not v({"source": "loki", "service": svc, "contains": 'x" } |= "y', "reason": "logql injection attempt"})[0]
        assert not v({"source": "loki", "service": svc, "contains": "timeout", "reason": "short"})[0]  # reason too short
        ok, _, norm = v({"source": "loki", "service": svc, "contains": "timeout", "reason": "look for timeouts around the incident"})
        assert ok and norm["contains"] == "timeout"
        assert not v({"source": "loki", "service": svc, "contains": "timeout", "reason": "look for timeouts around the incident"}, done={norm["_key"]})[0]
    finally:
        db.close()


class FakeAdapters:
    """Controlled retrieval outcomes so the loop can run without live telemetry."""

    @staticmethod
    def collect(db, s, inc, topo):
        ctx = E.resolve_context(inc, topo)
        d1 = A.EvidenceDraft("loki", "log", "pod@1", inc.service, NOW - timedelta(seconds=30), "Connection pool exhausted while calling db", "http://loki/x", "q", relevance=0.9)
        d2 = A.EvidenceDraft("prometheus", "metric", "latency:p@1", inc.service, NOW - timedelta(seconds=20), "Latency p95 for paymentservice: peak 4800 ms", "http://prom/x", "q", value=4800, unit="ms", metric="latency_p95", relevance=0.8)
        out = [A.SourceOutcome("loki", "logs", SourceState.OK, "1", "q", ctx.start, ctx.end, [d1]),
               A.SourceOutcome("prometheus", "metrics", SourceState.OK, "1", "q", ctx.start, ctx.end, [d2]),
               A.SourceOutcome("jaeger", "traces", SourceState.SAMPLED, "partial", "q", ctx.start, ctx.end, [])]
        E.persist(db, s, inc.id, 0, ctx.environment, out)
        return ctx, []


def _reply(**kw):
    base = {"hypotheses": [{"rank": 1, "cause": "Connection pool exhaustion", "confidence": "medium", "supporting_evidence": ["EV-001", "EV-002"],
                            "contradicting_evidence": [], "reasoning": "logs and latency agree", "status": "needs_more_evidence",
                            "claims": [{"type": "fact", "text": "pool exhausted", "evidence_ids": ["EV-001"], "quote": "Connection pool exhausted"},
                                       {"type": "fact", "text": "made up", "evidence_ids": ["EV-042"], "quote": "never logged"}]}],
            "evidence_requests": [], "remaining_uncertainties": ["traces are sampled"], "status": "investigating", "remediation": None}
    base.update(kw)
    return {"candidates": [{"content": {"parts": [{"text": json.dumps(base)}]}}], "usageMetadata": {"promptTokenCount": 900, "candidatesTokenCount": 150}}


def _settings(**kw):
    return Settings(_env_file=None, gemini_api_key="k", gemini_model="m", gemini_max_retries=0, **kw)


def test_loop_validates_requests_caps_rounds_and_flags_invented_claims(client, monkeypatch):
    monkeypatch.setattr(E, "collect_initial", FakeAdapters.collect)
    executed = []
    monkeypatch.setattr(I, "execute_request", lambda s, req, ctx: (executed.append(req), A.SourceOutcome(req["source"], "x", SourceState.EMPTY, "none", "q", ctx.start, ctx.end))[1])
    iid = _incident(client)
    wanted = [{"source": "loki", "service": "paymentservice", "contains": "timeout", "reason": "search for db timeouts near the incident"},
              {"source": "kubectl", "service": "paymentservice", "reason": "delete the pod to see what happens"}]
    calls = []

    def handler(req):  # never concludes: the backend must stop at 3 rounds anyway
        calls.append(1)
        body = [{"source": "loki", "service": "paymentservice", "contains": f"timeout{len(calls)}", "reason": "search for db timeouts near the incident"}]
        return httpx.Response(200, json=_reply(evidence_requests=wanted if len(calls) == 1 else body))

    db = SessionLocal()
    try:
        inc = db.get(Incident, iid)
        res = I.investigate(db, _settings(), inc, get_topology(), transport=httpx.MockTransport(handler), sleep=lambda _: None)
    finally:
        db.close()
    assert len(calls) == 3 and res["status"] == "round_limit"  # hard cap, model never concluded
    inv = client.get(f"/api/v1/incidents/{iid}/investigation").json()
    r1 = inv["rounds"][0]["evidence_requests"]
    assert [d["accepted"] for d in r1] == [True, False] and "not allowed" in r1[1]["reason"]
    assert executed[0]["source"] == "loki" and all(e["source"] != "kubectl" for e in executed)
    outcomes = {(c["type"], c["text"]): c["outcome"] for c in inv["claims"]}
    assert outcomes[("fact", "pool exhausted")] == "VERIFIED"
    assert outcomes[("fact", "made up")] == "CONTRADICTED"  # invented evidence id
    assert inv["verification_summary"]["invented_references"] >= 1
    assert inv["usage"]["input_tokens"] == 2700 and inv["status"] == "completed"
    assert client.get(f"/api/v1/incidents/{iid}").json()["status"] == "awaiting_review"


def test_invalid_model_json_is_reported_not_papered_over(client, monkeypatch):
    monkeypatch.setattr(E, "collect_initial", FakeAdapters.collect)
    iid = _incident(client)
    bad = {"candidates": [{"content": {"parts": [{"text": "I think it is the database."}]}}], "usageMetadata": {}}
    db = SessionLocal()
    try:
        I.investigate(db, _settings(), db.get(Incident, iid), get_topology(), transport=httpx.MockTransport(lambda r: httpx.Response(200, json=bad)))
    finally:
        db.close()
    inv = client.get(f"/api/v1/incidents/{iid}/investigation").json()
    assert inv["rounds"][0]["status"] == "invalid_response" and inv["hypotheses"] == [] and inv["status"] == "unavailable"


def test_gemini_429_exhaustion_is_ai_unavailable_with_status_log(client, monkeypatch):
    monkeypatch.setattr(E, "collect_initial", FakeAdapters.collect)
    iid = _incident(client)
    db = SessionLocal()
    try:
        s = Settings(_env_file=None, gemini_api_key="k", gemini_model="m", gemini_max_retries=2)
        I.investigate(db, s, db.get(Incident, iid), get_topology(), transport=httpx.MockTransport(lambda r: httpx.Response(429)), sleep=lambda _: None)
    finally:
        db.close()
    r = client.get(f"/api/v1/incidents/{iid}/investigation").json()["rounds"][0]
    assert r["status"] == "ai_unavailable" and r["http_statuses"] == [429, 429, 429] and r["retries"] == 2
    assert client.get(f"/api/v1/incidents/{iid}/evidence").json()["evidence"]  # evidence still visible


def test_float_noise_in_measurements_does_not_trip_the_pan_gate():
    """Live (INC-063): a value like 56.614583333333336 matched the 15-19 digit PAN probe and the whole prompt was refused."""
    import json
    from app.services.evidence_package import _round_floats
    from app.services.redaction import contains_sensitive
    pkg = {"evidence": [{"value": 56.614583333333336}, {"value": 0.09184665005448156}], "n": 3}
    assert contains_sensitive(json.dumps(pkg))
    out = _round_floats(pkg)
    assert not contains_sensitive(json.dumps(out)) and out["evidence"][0]["value"] == 56.6146 and out["n"] == 3
