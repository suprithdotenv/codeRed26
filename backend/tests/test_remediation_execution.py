"""Controlled execution of an engineer-approved remediation. The Kubernetes API is a FAKE here: these tests prove TRACE's own rules
(off by default, bound to what was approved, allowlisted, logged, never declares recovery). They do not prove a real cluster accepts the patch."""
import copy

from app.core.config import get_settings
from app.db.models import Incident, Remediation, RemediationExecution
from app.db.session import SessionLocal
from app.services import chaos
from app.services import investigation as I
from app.services.topology import get_topology
from tests.test_api import client, ev  # noqa: F401
from tests.test_follow_up import _incident, _settings

NS = get_settings().kubernetes_namespace


class Kube:
    def __init__(self, can=True):
        self.can, self.patches = can, []
        self.dep = {"metadata": {"name": "checkoutservice", "generation": 1}, "spec": {"replicas": 1, "template": {"spec": {"containers": [{
            "name": "server", "env": [{"name": "LOG_LEVEL", "value": "info"}], "resources": {"limits": {"cpu": "200m", "memory": "128Mi"}}}]}}},
            "status": {"replicas": 1, "readyReplicas": 1, "availableReplicas": 1, "updatedReplicas": 1, "observedGeneration": 1}}

    def deployment(self, n):
        return copy.deepcopy(self.dep)

    def can_i(self, verb, resource, name):
        return self.can

    def patch_deployment(self, n, body):
        self.patches.append((n, body))


def _approved(client, command, monkeypatch, enabled=True, kube=None):
    iid = _incident(client)
    db = SessionLocal()
    try:
        r = I.propose_remediation(db, _settings(), db.get(Incident, iid), get_topology(), action="Fix it", rationale="x", command=command,
                                  risks=[], expected_outcome="y", source="gemini", evidence=[])
        rid = r.id
        assert r.safety_verdict == "allowed", r.safety_reasons
    finally:
        db.close()
    client.post(f"/api/v1/incidents/{iid}/decision", json={"decision": "confirm"})
    assert client.post(f"/api/v1/incidents/{iid}/remediations/{rid}/decision", json={"decision": "approve"}).status_code == 200
    monkeypatch.setattr(get_settings(), "execution_enabled", enabled, raising=False)
    k = kube or Kube()
    monkeypatch.setattr(chaos, "get_kube", lambda: k)
    return iid, rid, k


def _run(client, iid, rid, confirm=True):
    return client.post(f"/api/v1/incidents/{iid}/remediations/{rid}/execute", json={"confirm": confirm})


def test_off_by_default_and_needs_explicit_confirmation(client, monkeypatch):
    iid, rid, k = _approved(client, f"kubectl scale deployment/checkoutservice --replicas=2 -n {NS}", monkeypatch, enabled=False)
    assert _run(client, iid, rid).status_code == 403 and k.patches == []
    monkeypatch.setattr(get_settings(), "execution_enabled", True, raising=False)
    assert _run(client, iid, rid, confirm=False).status_code == 422 and k.patches == []


def test_scale_executes_exactly_the_approved_operation_and_never_claims_recovery(client, monkeypatch):
    iid, rid, k = _approved(client, f"kubectl scale deployment/checkoutservice --replicas=2 -n {NS}", monkeypatch)
    r = _run(client, iid, rid)
    assert r.status_code == 200 and r.json()["status"] == "executed", r.text
    assert k.patches == [("checkoutservice", {"spec": {"replicas": 2}})]               # one patch, nothing else
    assert r.json()["snapshot"] == {"replicas": 1} and r.json()["reversible"] is True
    assert all(c["pass"] for c in r.json()["preflight"])
    inc = client.get(f"/api/v1/incidents/{iid}").json()
    assert inc["recovery_status"] != "recovered"                                         # applying is not recovery
    assert {x["id"]: x["status"] for x in client.get(f"/api/v1/incidents/{iid}/remediations").json()}[rid] == "applied"
    assert _run(client, iid, rid).status_code == 409                                     # cannot run twice
    ex = client.get(f"/api/v1/incidents/{iid}/executions").json()
    assert ex["enabled"] is True and len(ex["items"]) == 1 and ex["workload"]["service"] == "checkoutservice"


def test_a_recommendation_changed_after_approval_is_refused(client, monkeypatch):
    iid, rid, k = _approved(client, f"kubectl scale deployment/checkoutservice --replicas=2 -n {NS}", monkeypatch)
    db = SessionLocal()
    try:
        db.get(Remediation, rid).command = f"kubectl scale deployment/checkoutservice --replicas=5 -n {NS}"   # edited after the engineer approved
        db.commit()
    finally:
        db.close()
    out = _run(client, iid, rid).json()
    assert out["status"] == "preflight_failed" and k.patches == []
    assert any(c["check"] == "what will run is what was approved" and not c["pass"] for c in out["preflight"])


def test_unapproved_unsupported_and_unauthorised_are_refused_without_a_write(client, monkeypatch):
    # not approved
    iid = _incident(client)
    db = SessionLocal()
    try:
        r = I.propose_remediation(db, _settings(), db.get(Incident, iid), get_topology(), action="Fix", rationale="x", command=f"kubectl rollout restart deployment/checkoutservice -n {NS}",
                                  risks=[], expected_outcome="y", source="gemini", evidence=[])
        rid = r.id
    finally:
        db.close()
    monkeypatch.setattr(get_settings(), "execution_enabled", True, raising=False)
    k = Kube(); monkeypatch.setattr(chaos, "get_kube", lambda: k)
    assert _run(client, iid, rid).json()["status"] == "preflight_failed" and k.patches == []
    # rollout undo: allowed by the safety gate, but not executable by TRACE
    iid, rid, k = _approved(client, f"kubectl rollout undo deployment/checkoutservice -n {NS}", monkeypatch)
    out = _run(client, iid, rid).json()
    assert out["status"] == "preflight_failed" and k.patches == [] and any("executable" in c["check"] and not c["pass"] for c in out["preflight"])
    # the write identity may not patch
    iid, rid, k = _approved(client, f"kubectl scale deployment/checkoutservice --replicas=2 -n {NS}", monkeypatch, kube=Kube(can=False))
    out = _run(client, iid, rid).json()
    assert out["status"] == "preflight_failed" and k.patches == []


def test_rollback_restores_the_previous_values(client, monkeypatch):
    iid, rid, k = _approved(client, f"kubectl set env deployment/checkoutservice LOG_LEVEL=debug NEW_FLAG=1 -n {NS}", monkeypatch)
    ex = _run(client, iid, rid).json(); assert ex["status"] == "executed", ex
    back = client.post(f"/api/v1/incidents/{iid}/executions/{ex['id']}/rollback", json={"confirm": True}).json()
    assert back["status"] == "rolled_back"
    restore = k.patches[-1][1]["spec"]["template"]["spec"]["containers"][0]["env"]
    assert {"name": "LOG_LEVEL", "value": "info"} in restore and {"name": "NEW_FLAG", "$patch": "delete"} in restore


def test_a_restart_has_no_rollback(client, monkeypatch):
    iid, rid, k = _approved(client, f"kubectl rollout restart deployment/checkoutservice -n {NS}", monkeypatch)
    ex = _run(client, iid, rid).json(); assert ex["status"] == "executed" and ex["reversible"] is False
    assert client.post(f"/api/v1/incidents/{iid}/executions/{ex['id']}/rollback", json={"confirm": True}).status_code == 409
