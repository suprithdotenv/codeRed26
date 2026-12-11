"""Controlled execution of an ENGINEER-APPROVED remediation.

What this is:  a small, allowlisted adapter. The approved command was already parsed by the safety gate into a structured operation
(`scale`, `rollout restart`, `set env`, `set resources`); this module turns exactly that operation into one Kubernetes API patch of one Deployment,
sent through the same least-privilege, impersonating write proxy the chaos controller uses (never cluster-admin).

What this is not:  there is no shell, no `kubectl`, no free-form command from Gemini or from the UI. Anything the parser did not produce is refused.
`rollout undo` is parsed but NOT executable here (it needs ReplicaSet access the write identity does not have); it must be applied by hand.

Safety properties, each enforced in code below and covered by tests:
  * off unless TRACE_EXECUTION_ENABLED=true;
  * only a remediation in status `approved`, and only if what is about to run hashes to exactly what was approved (`approved_binding`);
  * the safety gate is re-run at execution time, not trusted from approval time;
  * preflight: the target exists, the write identity is allowed to patch it (SelfSubjectAccessReview), no chaos experiment is running;
  * every request made and every answer is stored in the execution row; the pre-change values are kept so a change can be rolled back;
  * success is "the API accepted the patch". It is never "recovered": recovery is judged separately, from live telemetry.
"""
from __future__ import annotations

import hashlib
import json
import threading
from datetime import datetime, timezone

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.db.models import Incident, Remediation, RemediationExecution
from app.services import chaos, safety
from app.services.topology import Topology

EXECUTABLE = {"scale", "rollout restart", "set env", "set resources"}
_LOCK = threading.Lock()


def binding(r: Remediation, parsed: dict | None) -> str:
    """Identity of exactly what is approved: this recommendation, this command, this structured operation."""
    return hashlib.sha256(json.dumps({"id": r.id, "command": (r.command or "").strip(), "op": parsed}, sort_keys=True, default=str).encode()).hexdigest()


def _now() -> datetime:
    return datetime.now(timezone.utc)


def parse(r: Remediation, topo: Topology, s: Settings) -> tuple[bool, list[dict], dict | None]:
    return safety.validate(r.command or "", topo, s.kubernetes_namespace)


def plan(parsed: dict, dep: dict) -> tuple[dict, dict, str]:
    """(patch body, pre-change snapshot, human description). Pure: reads the live Deployment it is given, writes nothing."""
    op = parsed["action"]
    c0 = dep["spec"]["template"]["spec"]["containers"][0]
    cname = c0["name"]
    if op == "scale":
        return ({"spec": {"replicas": parsed["replicas"]}}, {"replicas": dep["spec"].get("replicas")}, f"scale to {parsed['replicas']} replicas")
    if op == "rollout restart":
        stamp = _now().strftime("%Y-%m-%dT%H:%M:%SZ")
        return ({"spec": {"template": {"metadata": {"annotations": {"kubectl.kubernetes.io/restartedAt": stamp}}}}}, {"restart": True}, "rolling restart of the pods")
    if op == "set env":
        before = {e["name"]: e.get("value") for e in c0.get("env", []) if "value" in e}
        return ({"spec": {"template": {"spec": {"containers": [{"name": cname, "env": [{"name": k, "value": v} for k, v in parsed["env"].items()]}]}}}},
                {"container": cname, "env": {k: before.get(k) for k in parsed["env"]}}, "set " + ", ".join(f"{k}={v}" for k, v in parsed["env"].items()))
    if op == "set resources":
        before = c0.get("resources", {}).get("limits", {})
        return ({"spec": {"template": {"spec": {"containers": [{"name": cname, "resources": {"limits": parsed["limits"]}}]}}}},
                {"container": cname, "limits": {k: before.get(k) for k in parsed["limits"]}}, "set limits " + ", ".join(f"{k}={v}" for k, v in parsed["limits"].items()))
    raise ValueError(f"{op!r} is not executable by TRACE")


def rollback_body(snapshot: dict, parsed: dict) -> dict | None:
    """The patch that restores the snapshot, or None when the change is not reversible by patching (a restart)."""
    op = parsed["action"]
    if op == "scale":
        return {"spec": {"replicas": snapshot["replicas"]}}
    if op == "set env":
        envs = [{"name": k, "value": v} if v is not None else {"name": k, "$patch": "delete"} for k, v in snapshot["env"].items()]
        return {"spec": {"template": {"spec": {"containers": [{"name": snapshot["container"], "env": envs}]}}}}
    if op == "set resources":
        # a limit that did not exist before is removed with a null (strategic merge)
        return {"spec": {"template": {"spec": {"containers": [{"name": snapshot["container"], "resources": {"limits": dict(snapshot["limits"])}}]}}}}
    return None


def preflight(db: Session, s: Settings, topo: Topology, r: Remediation, kube) -> tuple[bool, list[dict], dict | None, dict | None]:
    """Every check is recorded, pass or fail. Returns (ok, checks, parsed, live_deployment)."""
    checks: list[dict] = []

    def chk(name: str, ok: bool, detail: str) -> bool:
        checks.append({"check": name, "pass": ok, "detail": detail})
        return ok

    if not chk("execution is enabled on this server", s.execution_enabled, "TRACE_EXECUTION_ENABLED" + ("" if s.execution_enabled else " is not set, so TRACE will not change anything")):
        return False, checks, None, None
    if not chk("recommendation is approved", r.status == "approved", f"status is {r.status!r}"):
        return False, checks, None, None
    ok, gate, parsed = parse(r, topo, s)
    if not chk("safety gate passes again now", ok, "; ".join(c["detail"] for c in gate if not c["pass"]) or "all checks pass"):
        return False, checks, None, None
    if not chk("operation is executable by TRACE", parsed["action"] in EXECUTABLE, f"{parsed['action']!r}" + ("" if parsed["action"] in EXECUTABLE else " must be applied by an engineer by hand")):
        return False, checks, parsed, None
    if not chk("what will run is what was approved", bool(r.approved_binding) and r.approved_binding == binding(r, parsed),
               "identical to the approved recommendation" if r.approved_binding == binding(r, parsed) else "the recommendation changed after approval; approve it again"):
        return False, checks, parsed, None
    from app.db.models import Experiment  # a fault experiment and a fix must not run at the same time
    running = db.scalars(select(Experiment).where(Experiment.status.in_(chaos.ACTIVE))).first()
    if not chk("no fault experiment is running", running is None, "none running" if running is None else f"experiment {running.id} is {running.status}"):
        return False, checks, parsed, None
    try:
        dep = kube.deployment(parsed["service"])
        chk("target Deployment exists", True, f"{s.kubernetes_namespace}/{parsed['service']}")
    except chaos.KubeError as e:
        chk("target Deployment exists", False, str(e))
        return False, checks, parsed, None
    try:
        allowed = kube.can_i("patch", "deployments", parsed["service"])
    except chaos.KubeError as e:
        chk("write identity may patch it", False, f"could not check: {e}")
        return False, checks, parsed, dep
    chk("write identity may patch it", allowed, "the least-privilege write identity is allowed to patch this Deployment" if allowed else "the write identity is not allowed to patch this Deployment")
    chk("rollback is available", parsed["action"] != "rollout restart", "the previous values are stored and can be restored" if parsed["action"] != "rollout restart" else "a restart has nothing to roll back; it only replaces pods")
    return allowed, checks, parsed, dep


def execute(db: Session, s: Settings, topo: Topology, inc: Incident, r: Remediation, actor: str, kube) -> RemediationExecution:
    with _LOCK:
        prior = db.scalars(select(RemediationExecution).where(RemediationExecution.remediation_id == r.id, RemediationExecution.status == "executed")).first()
        if prior:
            raise ValueError("this recommendation has already been executed")
        ok, checks, parsed, dep = preflight(db, s, topo, r, kube)
        ex = RemediationExecution(incident_id=inc.id, remediation_id=r.id, binding=r.approved_binding or "", operation=parsed or {}, status="preflight_failed",
                                  preflight=checks, log=[], snapshot={}, actor=actor, started_at=_now())
        db.add(ex)
        if not ok or parsed is None or dep is None:
            ex.finished_at = _now()
            db.commit()
            return ex
        body, snap, what = plan(parsed, dep)
        ex.snapshot = snap
        ex.log = [{"t": _now().isoformat(), "msg": f"PATCH deployments/{parsed['service']} ({what})", "body": body}]
        db.commit()
        try:
            kube.patch_deployment(parsed["service"], body)
            ex.log = [*ex.log, {"t": _now().isoformat(), "msg": "Kubernetes accepted the patch"}]
            ex.status = "executed"
            r.status = "applied"
            inc.recovery_status = "monitoring"          # recovery is now judged from telemetry; it is NOT assumed
        except chaos.KubeError as e:
            ex.log = [*ex.log, {"t": _now().isoformat(), "msg": f"failed: {e}"}]
            ex.status = "failed"
        ex.finished_at = _now()
        inc.last_updated_at = _now()
        db.commit()
        return ex


def roll_back(db: Session, s: Settings, topo: Topology, ex: RemediationExecution, r: Remediation, kube) -> RemediationExecution:
    with _LOCK:
        if ex.status != "executed":
            raise ValueError(f"only an executed change can be rolled back (this one is {ex.status})")
        body = rollback_body(ex.snapshot, ex.operation)
        if body is None:
            raise ValueError("this change cannot be rolled back by patching")
        if not s.execution_enabled:
            raise ValueError("execution is disabled on this server")
        ex.log = [*ex.log, {"t": _now().isoformat(), "msg": f"PATCH deployments/{ex.operation['service']} (restore the previous values)", "body": body}]
        try:
            kube.patch_deployment(ex.operation["service"], body)
            ex.log = [*ex.log, {"t": _now().isoformat(), "msg": "Kubernetes accepted the rollback patch"}]
            ex.status = "rolled_back"
        except chaos.KubeError as e:
            ex.log = [*ex.log, {"t": _now().isoformat(), "msg": f"rollback failed: {e}"}]
        db.commit()
        return ex


def workload(kube, service: str) -> dict | None:
    """The live state of the target, read now. Used to show readiness; never to declare recovery."""
    try:
        d = kube.deployment(service)
    except chaos.KubeError:
        return None
    st, sp = d.get("status", {}), d.get("spec", {})
    return {"service": service, "desired": sp.get("replicas"), "updated": st.get("updatedReplicas", 0), "ready": st.get("readyReplicas", 0),
            "available": st.get("availableReplicas", 0), "generation_observed": d["metadata"].get("generation") == st.get("observedGeneration")}
