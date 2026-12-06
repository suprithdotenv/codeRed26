"""Fault-injection controller tests against an in-memory Kubernetes simulator (no cluster is touched)."""
import copy
import time

import pytest
from sqlalchemy import delete

from app.core.config import get_settings
from app.db.models import Alert, ChaosAudit, Experiment, Incident, utcnow
from app.db.session import SessionLocal, init_db
from app.services import chaos
from app.services.chaos import AdminError, KubeError


def merge(dst, patch):
    for k, v in patch.items():
        if v is None:
            dst.pop(k, None)
        elif isinstance(v, dict):
            merge(dst.setdefault(k, {}), v)
        elif isinstance(v, list) and v and isinstance(v[0], dict) and "name" in v[0]:
            cur = dst.setdefault(k, [])
            for item in v:
                tgt = next((x for x in cur if x["name"] == item["name"]), None)
                if tgt is None:
                    cur.append(copy.deepcopy(item))
                else:
                    merge(tgt, item)
        else:
            dst[k] = v


class FakeKube:
    def __init__(self):
        self.deps = {n: self._dep(n) for n in chaos.ALLOWED_TARGETS}
        self.pods_by = {n: [f"{n}-abc12"] for n in self.deps}
        self.patches, self.deleted, self.ephemeral = [], [], []
        self.fail_patch_n = None   # raise on the nth patch
        self.down = False
        self.pod_running_ephemeral = False

    @staticmethod
    def _dep(n):
        return {"metadata": {"name": n, "generation": 1, "annotations": {}},
                "spec": {"replicas": 1, "template": {"spec": {"containers": [{
                    "name": "server", "env": [{"name": "CURRENCY_SERVICE_ADDR", "value": "currencyservice:7000"},
                                              {"name": "PRODUCT_CATALOG_SERVICE_ADDR", "value": "productcatalogservice:3550"},
                                              {"name": "PAYMENT_SERVICE_ADDR", "value": "paymentservice:50051"}],
                    "resources": {"requests": {"cpu": "100m", "memory": "64Mi"}, "limits": {"cpu": "200m", "memory": "128Mi"}}}]}}},
                "status": {"replicas": 1, "readyReplicas": 1, "availableReplicas": 1, "updatedReplicas": 1, "observedGeneration": 1}}

    def _chk(self):
        if self.down:
            raise KubeError("Kubernetes API unreachable (ConnectError)", unavailable=True)

    def deployment(self, n):
        self._chk()
        return copy.deepcopy(self.deps[n])

    def pods(self, app=None):
        self._chk()
        return [{"metadata": {"name": p}, "status": {"phase": "Running", "ephemeralContainerStatuses":
                [{"state": {"running": {}}}] if self.pod_running_ephemeral else []}} for p in self.pods_by[app]]

    def ping_write(self):
        self._chk()
        if getattr(self, 'write_down', False):
            raise KubeError('Kubernetes API unreachable (ConnectError)', unavailable=True)

    def service_ip(self, n):
        self._chk()
        return "10.96.1.2"

    def events(self):
        return []

    def get(self, path):
        raise KubeError("not simulated")

    def patch_deployment(self, n, body):
        self._chk()
        self.patches.append((n, body))
        if self.fail_patch_n is not None and len(self.patches) == self.fail_patch_n:
            raise KubeError("Kubernetes API returned HTTP 500: boom", status=500)
        merge(self.deps[n], body)
        self.deps[n]["metadata"]["generation"] += 1
        self.deps[n]["status"]["observedGeneration"] = self.deps[n]["metadata"]["generation"]

    def delete_pod(self, name):
        self._chk()
        self.deleted.append(name)

    def add_ephemeral(self, pod, c):
        self._chk()
        self.ephemeral.append((pod, c))


@pytest.fixture()
def kube():
    init_db()
    s = SessionLocal()
    for model in (Alert, Incident, Experiment, ChaosAudit):   # other test files share this database; start clean
        s.execute(delete(model))
    s.commit(); s.close()
    k = FakeKube()
    chaos.set_kube_factory(lambda: k)
    chaos._inflight.clear()
    return k


@pytest.fixture()
def db():
    s = SessionLocal()
    yield s
    s.close()


def start(db, **kw):
    a = dict(scenario="cpu_stress", target="frontend", duration_s=60, params={}, confirm=True, confirm_target="frontend",
             actor="tester", client="127.0.0.1")
    a.update(kw)
    return chaos.start_experiment(db, **a)


def wait_status(db, eid, want, t=10):
    end = time.time() + t
    while time.time() < end:
        db.expire_all()
        e = db.get(Experiment, eid)
        if e.status in want:
            return e
        time.sleep(0.1)
    raise AssertionError(f"{eid} stuck at {e.status}")


# ---------------------------------------------------------------- validation / safety
@pytest.mark.parametrize("kw,status", [
    (dict(target="redis-cart"), 422), (dict(target="loadgenerator"), 422), (dict(target="otel-collector"), 422),
    (dict(target="frontend; rm -rf /"), 422), (dict(scenario="exec_shell"), 422), (dict(duration_s=99999), 422),
    (dict(duration_s=1), 422), (dict(params={"cpu_limit_m": 0}), 422), (dict(params={"cpu_limit_m": 100000}), 422),
    (dict(params={"cpu_limit_m": True}), 422), (dict(params={"command": "id"}), 422),
    (dict(confirm=False), 422), (dict(confirm_target="other"), 422),
    (dict(scenario="config_failure", target="adservice"), 422),
    (dict(scenario="network_latency", target="adservice", params={"downstream": "frontend"}), 422),
    (dict(scenario="network_latency", target="frontend", params={"downstream": "paymentservice"}), 422),
    (dict(scenario="memory_stress", params={"memory_limit_mi": 4}), 422),
])
def test_invalid_requests_rejected_and_audited(kube, db, kw, status):
    with pytest.raises(AdminError) as e:
        start(db, **kw)
    assert e.value.status == status
    assert kube.patches == [] and kube.deleted == [] and kube.ephemeral == []        # nothing reached the cluster
    assert db.query(ChaosAudit).filter_by(outcome="rejected").count() == 1
    assert db.query(Experiment).count() == 0


def test_disabled_flag_blocks(kube, db, monkeypatch):
    monkeypatch.setattr(get_settings(), "chaos_enabled", False)
    with pytest.raises(AdminError) as e:
        start(db)
    assert e.value.status == 403 and kube.patches == []


def test_concurrent_experiment_conflict(kube, db):
    a = start(db)
    assert a.status == "running"
    with pytest.raises(AdminError) as e:
        start(db, target="checkoutservice", confirm_target="checkoutservice")
    assert e.value.status == 409 and a.id in e.value.message


def test_unhealthy_target_refused(kube, db):
    kube.deps["frontend"]["status"]["availableReplicas"] = 0
    with pytest.raises(AdminError) as e:
        start(db)
    assert e.value.status == 409


def test_kubernetes_unavailable(kube, db):
    kube.down = True
    with pytest.raises(AdminError) as e:
        start(db)
    assert e.value.status == 503 and db.query(Experiment).count() == 0


def test_limit_must_be_below_current_limit(kube, db):
    kube.deps["frontend"]["spec"]["template"]["spec"]["containers"][0]["resources"]["limits"]["cpu"] = "10m"
    with pytest.raises(AdminError) as e:
        start(db, params={"cpu_limit_m": 20})          # 20m is not a fault when the limit is already 10m
    assert e.value.status == 422 and kube.patches == []


# ---------------------------------------------------------------- injection + rollback restores the exact original
@pytest.mark.parametrize("scenario,target,params", [
    ("cpu_stress", "frontend", {"cpu_limit_m": 20}),
    ("memory_stress", "currencyservice", {"memory_limit_mi": 24}),
    ("config_failure", "frontend", {}),
    ("config_failure", "recommendationservice", {}),
])
def test_rollback_restores_original_exactly(kube, db, scenario, target, params):
    before = copy.deepcopy(kube.deps[target]["spec"])
    e = start(db, scenario=scenario, target=target, confirm_target=target, params=params)
    assert e.status == "running" and kube.deps[target]["spec"] != before            # the fault really changed the spec
    chaos.begin_rollback(db, e, final="stopped", actor="t", wait=True)
    db.expire_all(); e = db.get(Experiment, e.id)
    assert kube.deps[target]["spec"] == before                                       # byte-for-byte restoration
    assert kube.deps[target]["metadata"]["annotations"] == {}                         # markers removed
    assert (e.status, e.rollback_status, e.recovery_status) == ("stopped", "done", "verified")
    assert e.ended_at and e.started_at and e.recovered_at


def test_pod_failure_deletes_one_pod_and_verifies(kube, db):
    e = start(db, scenario="pod_failure", target="paymentservice", confirm_target="paymentservice")
    assert kube.deleted == ["paymentservice-abc12"]
    chaos.begin_rollback(db, e, final="completed", actor="t", wait=True)
    db.expire_all()
    assert db.get(Experiment, e.id).status == "completed"


def test_latency_script_contains_only_validated_values(kube, db):
    e = start(db, scenario="network_latency", target="checkoutservice", confirm_target="checkoutservice",
              params={"delay_ms": 250, "downstream": "paymentservice"})
    pod, c = kube.ephemeral[0]
    cmd = c["command"][2]
    assert pod == "checkoutservice-abc12" and "netem delay 250ms" in cmd and "match ip dst 10.96.1.2/32" in cmd and "sleep 60" in cmd
    assert c["securityContext"]["capabilities"] == {"add": ["NET_ADMIN"]}
    kube.pod_running_ephemeral = True          # stopped early -> rule still installed -> pod must be recreated
    chaos.begin_rollback(db, e, final="stopped", actor="t", wait=True)
    assert kube.deleted == ["checkoutservice-abc12"]


# ---------------------------------------------------------------- failure handling
def test_partial_injection_failure_rolls_back_to_original(kube, db):
    before = copy.deepcopy(kube.deps["frontend"]["spec"])
    kube.fail_patch_n = 2                       # 1st patch (annotation) ok, 2nd (the fault) fails
    e = start(db)
    e = wait_status(db, e.id, ("failed", "rollback_failed"))
    assert e.status == "failed" and e.rollback_status == "done" and "injection failed" in e.error
    assert kube.deps["frontend"]["spec"] == before and kube.deps["frontend"]["metadata"]["annotations"] == {}


def test_failed_rollback_blocks_new_experiments_and_can_be_retried(kube, db):
    e = start(db)
    kube.fail_patch_n = len(kube.patches) + 1   # the restore patch fails
    chaos.begin_rollback(db, e, final="stopped", actor="t", wait=True)
    db.expire_all(); e = db.get(Experiment, e.id)
    assert e.status == "rollback_failed" and e.rollback_status == "failed"
    with pytest.raises(AdminError) as err:
        start(db, target="checkoutservice", confirm_target="checkoutservice")
    assert err.value.status == 409                                       # still blocking: cluster not known-clean
    kube.fail_patch_n = None
    chaos.rollback_experiment(db, e.id, "t")
    e = wait_status(db, e.id, ("stopped",))
    assert e.rollback_status == "done" and e.recovery_status == "verified"


def test_unrecovered_service_is_reported_not_hidden(kube, db):
    e = start(db)
    kube.deps["frontend"]["status"]["availableReplicas"] = 0              # never becomes healthy again
    chaos.begin_rollback(db, e, final="completed", actor="t", wait=True)
    db.expire_all(); e = db.get(Experiment, e.id)
    assert e.recovery_status == "unverified" and e.status == "rollback_failed"


def test_watchdog_enforces_deadline(kube, db):
    e = start(db, duration_s=10)
    e.deadline_at = utcnow().replace(microsecond=0); db.commit()          # deadline already passed (e.g. backend was down)
    chaos.watchdog_tick()
    e = wait_status(db, e.id, ("completed",))
    assert e.recovery_status == "verified" and "duration elapsed" in (e.result or "")


def test_stop_only_when_running(kube, db):
    e = start(db)
    chaos.begin_rollback(db, e, final="completed", actor="t", wait=True)
    with pytest.raises(AdminError) as err:
        chaos.stop_experiment(db, e.id, "t")
    assert err.value.status == 409
    with pytest.raises(AdminError) as err:
        chaos.stop_experiment(db, "EXP-999", "t")
    assert err.value.status == 404


def test_detection_summary_does_not_fabricate(kube, db):
    e = start(db)
    chaos.begin_rollback(db, e, final="completed", actor="t", wait=True)
    db.expire_all(); e = db.get(Experiment, e.id)
    assert e.detection["detected"] is False and e.incident_ids == [] and e.detection["reason"]


def test_reobserved_alert_is_observed_from_counter_not_inferred(kube, db):
    from datetime import timedelta
    from app.db.models import Alert, Incident
    old = utcnow() - timedelta(minutes=20)
    inc = Incident(id="INC-900", title="t", service="frontend", environment="x", severity="high", source="detector",
                   status="open", related_services=[], first_detected_at=old, last_updated_at=old)
    al = Alert(service="frontend", environment="x", metric="latency_p95", trigger="statistical", severity="high",
               detected_at=old, fingerprint="f1", duplicate_count=7)
    inc.alerts.append(al); db.add(inc); db.commit()
    e = start(db)                                               # baseline: counter == 7
    chaos.observe_detections(db, e)
    db.expire_all()
    assert not (db.get(Experiment, e.id).detection or {}).get("observed")          # nothing changed -> nothing claimed
    al = db.get(Alert, al.id); al.duplicate_count = 9; db.commit()                  # detector re-fires during the experiment
    e = db.get(Experiment, e.id); chaos.observe_detections(db, e)
    chaos.begin_rollback(db, e, final="completed", actor="t", wait=True)
    db.expire_all()
    d = chaos.exp_view(db, db.get(Experiment, e.id))["detection"]
    assert d["detected"] and not d["detected_new"] and d["alerts"][0]["kind"] == "re-observed" and d["alerts"][0]["delay_s"] is not None
    db.delete(db.get(Incident, "INC-900")); db.commit()


def test_memory_alerts_during_pod_replacement_are_not_detection(kube, db):
    from app.db.models import Alert, Incident
    e = start(db, scenario="pod_failure", target="paymentservice", confirm_target="paymentservice")
    inc = Incident(id="INC-901", title="t", service="paymentservice", environment="x", severity="medium", source="detector",
                   status="open", related_services=[], first_detected_at=utcnow(), last_updated_at=utcnow())
    inc.alerts.append(Alert(service="paymentservice", environment="x", metric="memory_pct", trigger="statistical", severity="medium",
                            detected_at=utcnow(), fingerprint="m1", duplicate_count=1))
    db.add(inc); db.commit()
    chaos.begin_rollback(db, e, final="completed", actor="t", wait=True)
    db.expire_all()
    d = chaos.exp_view(db, db.get(Experiment, e.id))["detection"]
    assert d["detected"] is False and d["alerts"][0]["side_effect"] is True and "memory" in d["reason"]
    db.delete(db.get(Incident, "INC-901")); db.commit()
