"""Fault-injection controller for the Admin Control Center.

Design rules (all enforced here, never in the browser):
  * Only the predefined scenarios in SCENARIOS exist; every parameter is range-checked. There is no code path that
    accepts a command, a manifest or a label selector from a caller.
  * Only ALLOWED_TARGETS can be targeted. TRACE itself, the observability stack, redis-cart and the load generator cannot.
  * Writes go through KubeClient.write -> a kubectl proxy that impersonates the least-privilege ServiceAccount in
    infra/chaos/rbac.yaml, so the API server enforces the same limits independently of this code.
  * The pre-fault state is snapshotted into the experiment row (and mirrored as deployment annotations) BEFORE anything
    is changed, so rollback never depends on the injection having succeeded.
  * One active experiment at a time. A rollback_failed experiment keeps blocking new ones until it is resolved.
  * Every experiment has a hard deadline enforced by a watchdog thread, including after a backend restart.
"""
from __future__ import annotations

import ipaddress
import json
import logging
import re
import threading
import time
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from typing import Any, Callable

import httpx
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.config import Settings, get_settings
from app.db.models import Alert, ChaosAudit, Experiment, Incident, utcnow
from app.db.session import SessionLocal
from app.services.redaction import redact
from app.services.topology import get_topology

log = logging.getLogger("trace.chaos")

# Never includes: redis-cart (stateful), loadgenerator (it is the traffic source), anything outside `default`.
ALLOWED_TARGETS = [
    "adservice", "cartservice", "checkoutservice", "currencyservice", "emailservice", "frontend",
    "paymentservice", "productcatalogservice", "recommendationservice", "shippingservice",
]
SETTLE_S = 100  # detection summary stays live this long after rollback, then is frozen
ACTIVE = ("injecting", "running", "rolling_back", "rollback_failed")
NS = get_settings().kubernetes_namespace  # namespace of the monitored app (TRACE_KUBERNETES_NAMESPACE)
CONTAINER = "server"
STRATEGIC = "application/strategic-merge-patch+json"

# Predefined, reversible invalid configurations: (env var, invalid value). The value points at a non-existent host, so the
# process starts normally and fails only when it uses the dependency. The original value is restored from the snapshot.
CONFIG_FAULTS: dict[str, tuple[str, str]] = {
    "frontend": ("CURRENCY_SERVICE_ADDR", "currencyservice-unavailable.invalid:7000"),
    "recommendationservice": ("PRODUCT_CATALOG_SERVICE_ADDR", "productcatalogservice-unavailable.invalid:3550"),
    "checkoutservice": ("PAYMENT_SERVICE_ADDR", "paymentservice-unavailable.invalid:50051"),
}


@dataclass
class Scenario:
    id: str
    label: str
    summary: str
    default_duration_s: int
    max_duration_s: int
    risk: str
    rollback: str
    params: list[dict] = field(default_factory=list)
    targets: list[str] = field(default_factory=lambda: list(ALLOWED_TARGETS))
    min_duration_s: int = 10


SCENARIOS: dict[str, Scenario] = {s.id: s for s in [
    Scenario("pod_failure", "Pod failure",
             "Deletes one pod of the target. Kubernetes should recreate it; the window is how long TRACE observes the recovery.",
             60, 180, "Brief unavailability of the target while its pod is replaced.",
             "Nothing to undo — rollback verifies the replacement pod is Ready."),
    Scenario("cpu_stress", "CPU stress (limit throttling)",
             "Lowers the container CPU limit so the service is throttled under load, then restores the original limits. "
             "This throttles the service itself; it does not burn node CPU.",
             120, 300, "Latency rises and requests may time out while throttled.",
             "Original CPU requests/limits are restored from the snapshot (rolling restart).",
             [{"name": "cpu_limit_m", "label": "CPU limit (millicores)", "type": "int", "min": 5, "max": 100, "default": 20}]),
    Scenario("memory_stress", "Memory stress (low limit)",
             "Lowers the container memory limit below its working set so it is OOM-killed, then restores the original limits. "
             "Can only lower memory, never raise node usage.",
             240, 300, "Container OOM-kills and restarts while the limit is low (the rolling update usually keeps the old pod serving).",
             "Original memory requests/limits are restored from the snapshot (rolling restart).",
             [{"name": "memory_limit_mi", "label": "Memory limit (MiB)", "type": "int", "min": 16, "max": 128, "default": 24}]),
    Scenario("network_latency", "Network latency",
             "Adds fixed delay (tc netem) to the target's outgoing traffic towards ONE downstream service, via a short-lived "
             "self-cleaning container. Other traffic is unaffected.",
             120, 300, "Calls from the target to the chosen downstream become slower.",
             "The injected container removes the rule when the duration ends; early rollback recreates the pod, which clears it.",
             [{"name": "delay_ms", "label": "Added delay (ms)", "type": "int", "min": 50, "max": 1000, "default": 300},
              {"name": "downstream", "label": "Downstream service", "type": "downstream"}]),
    Scenario("config_failure", "Configuration failure",
             "Points one dependency address of the target at a non-existent host (predefined per service), then restores the "
             "original value.",
             120, 300, "Calls that depend on the broken address fail until rollback.",
             "The original environment variable is restored from the snapshot (rolling restart).",
             targets=list(CONFIG_FAULTS)),
]}


class AdminError(Exception):
    def __init__(self, status: int, message: str):
        super().__init__(message)
        self.status, self.message = status, message


class KubeError(Exception):
    def __init__(self, message: str, status: int | None = None, unavailable: bool = False):
        super().__init__(message)
        self.status, self.unavailable = status, unavailable


# ------------------------------------------------------------------------------------------------ Kubernetes access
class KubeClient:
    """Reads via the read-only proxy, writes via the impersonating proxy. Only the verbs below exist."""

    def __init__(self, s: Settings):
        self.read_url = s.kubernetes_url.rstrip("/")
        self.write_url = s.chaos_k8s_url.rstrip("/")

    def _call(self, method: str, url: str, **kw) -> dict:
        try:
            r = httpx.request(method, url, timeout=15, **kw)
        except httpx.HTTPError as e:
            raise KubeError(f"Kubernetes API unreachable ({type(e).__name__})", unavailable=True) from e
        if r.status_code >= 400:
            msg = ""
            try:
                msg = r.json().get("message", "")
            except ValueError:
                pass
            raise KubeError(f"Kubernetes API returned HTTP {r.status_code}: {msg[:200]}", status=r.status_code)
        return r.json() if r.content else {}

    # reads
    def get(self, path: str) -> dict:
        return self._call("GET", self.read_url + path)

    def deployment(self, name: str) -> dict:
        return self.get(f"/apis/apps/v1/namespaces/{NS}/deployments/{name}")

    def pods(self, app: str | None = None) -> list[dict]:
        q = f"?labelSelector=app%3D{app}" if app else ""
        return self.get(f"/api/v1/namespaces/{NS}/pods{q}").get("items", [])

    def service_ip(self, name: str) -> str:
        return self.get(f"/api/v1/namespaces/{NS}/services/{name}")["spec"]["clusterIP"]

    def events(self) -> list[dict]:
        return self.get(f"/api/v1/namespaces/{NS}/events").get("items", [])

    def ping_write(self) -> None:
        """The write proxy must be reachable BEFORE an experiment is created (a GET through it, impersonating the SA)."""
        self._call("GET", f"{self.write_url}/apis/apps/v1/namespaces/{NS}/deployments/frontend")

    def can_i(self, verb: str, resource: str, name: str) -> bool:
        """Ask the API server whether the WRITE identity may do this (SelfSubjectAccessReview through the impersonating proxy). Reads nothing sensitive."""
        body = {"apiVersion": "authorization.k8s.io/v1", "kind": "SelfSubjectAccessReview",
                "spec": {"resourceAttributes": {"namespace": NS, "verb": verb, "group": "apps", "resource": resource, "name": name}}}
        return bool(self._call("POST", f"{self.write_url}/apis/authorization.k8s.io/v1/selfsubjectaccessreviews", json=body).get("status", {}).get("allowed"))

    # writes (the only ones the controller has)
    def patch_deployment(self, name: str, body: dict) -> dict:
        return self._call("PATCH", f"{self.write_url}/apis/apps/v1/namespaces/{NS}/deployments/{name}", json=body,
                          headers={"Content-Type": STRATEGIC})

    def delete_pod(self, name: str) -> None:
        self._call("DELETE", f"{self.write_url}/api/v1/namespaces/{NS}/pods/{name}")

    def add_ephemeral(self, pod: str, container: dict) -> None:
        self._call("PATCH", f"{self.write_url}/api/v1/namespaces/{NS}/pods/{pod}/ephemeralcontainers",
                   json={"spec": {"ephemeralContainers": [container]}}, headers={"Content-Type": STRATEGIC})


_kube_factory: Callable[[], Any] = lambda: KubeClient(get_settings())


def get_kube():
    return _kube_factory()


def set_kube_factory(f: Callable[[], Any]) -> None:  # tests only
    global _kube_factory
    _kube_factory = f


# ------------------------------------------------------------------------------------------------ helpers
def parse_cpu_m(v: str | None) -> int | None:
    if not v:
        return None
    return int(v[:-1]) if v.endswith("m") else int(float(v) * 1000)


def parse_mem_mi(v: str | None) -> float | None:
    if not v:
        return None
    units = {"Ki": 1 / 1024, "Mi": 1, "Gi": 1024, "K": 1000 / 1048576, "M": 1e6 / 1048576, "G": 1e9 / 1048576}
    for u, f in units.items():
        if v.endswith(u):
            return float(v[: -len(u)]) * f
    return float(v) / 1048576


def _audit(db: Session, actor: str, action: str, outcome: str, exp_id: str | None = None, **detail) -> None:
    db.add(ChaosAudit(actor=actor[:60], action=action, outcome=outcome, experiment_id=exp_id, detail=detail))
    db.commit()


def _step(db: Session, exp: Experiment, msg: str) -> None:
    exp.steps = [*(exp.steps or []), {"t": utcnow().isoformat(), "msg": msg}]
    db.commit()
    log.info("%s %s", exp.id, msg)


def active_experiment(db: Session) -> Experiment | None:
    return db.scalars(select(Experiment).where(Experiment.status.in_(ACTIVE)).order_by(Experiment.created_at)).first()


def _next_id(db: Session) -> str:
    last = db.scalars(select(Experiment.id).order_by(Experiment.id.desc())).first()
    return f"EXP-{(int(last.split('-')[1]) + 1) if last else 1:03d}"


def scenario_catalog() -> dict:
    topo = get_topology()
    downstream = {}
    for a, b in topo.edges:
        if a in ALLOWED_TARGETS and b in ALLOWED_TARGETS:
            downstream.setdefault(a, []).append(b)
    out = []
    for s in SCENARIOS.values():
        d = {k: getattr(s, k) for k in ("id", "label", "summary", "default_duration_s", "min_duration_s", "max_duration_s",
                                        "risk", "rollback", "params", "targets")}
        if s.id == "network_latency":
            d["targets"] = sorted(downstream)
            d["downstream_options"] = downstream
        if s.id == "config_failure":
            d["config_faults"] = {k: v[0] for k, v in CONFIG_FAULTS.items()}
        out.append(d)
    return {"scenarios": out, "allowed_targets": ALLOWED_TARGETS, "excluded": {
        "redis-cart": "stateful datastore", "loadgenerator": "traffic source for detection",
        "observability namespace": "monitoring stack", "TRACE": "the controller itself"}}


# ------------------------------------------------------------------------------------------------ validation
def validate_request(scenario: str, target: str, duration_s: int, params: dict) -> tuple[Scenario, dict]:
    sc = SCENARIOS.get(scenario)
    if not sc:
        raise AdminError(422, f"Unknown scenario '{scenario}'. Allowed: {', '.join(SCENARIOS)}")
    if target not in ALLOWED_TARGETS:
        raise AdminError(422, f"Service '{target}' is not an approved fault target.")
    if target not in sc.targets:
        raise AdminError(422, f"Scenario '{scenario}' is not available for '{target}'. Available: {', '.join(sc.targets)}")
    if not (sc.min_duration_s <= duration_s <= sc.max_duration_s):
        raise AdminError(422, f"Duration must be {sc.min_duration_s}–{sc.max_duration_s} s for '{scenario}' (got {duration_s}).")
    clean: dict = {}
    declared = {p["name"] for p in sc.params}
    extra = set(params) - declared
    if extra:
        raise AdminError(422, f"Unexpected parameter(s): {', '.join(sorted(extra))}")
    for p in sc.params:
        if p["type"] == "int":
            v = params.get(p["name"], p["default"])
            if isinstance(v, bool) or not isinstance(v, int) or not (p["min"] <= v <= p["max"]):
                raise AdminError(422, f"{p['name']} must be an integer {p['min']}–{p['max']}.")
            clean[p["name"]] = v
    if scenario == "network_latency":
        ds = params.get("downstream")
        topo = get_topology()
        options = [b for a, b in topo.edges if a == target and b in ALLOWED_TARGETS]
        if not options:
            raise AdminError(422, f"'{target}' has no downstream service to delay.")
        if ds not in options:
            raise AdminError(422, f"downstream must be one of: {', '.join(options)}")
        clean["downstream"] = ds
    return sc, clean


# ------------------------------------------------------------------------------------------------ injection per scenario
def _container(dep: dict) -> dict:
    cs = dep["spec"]["template"]["spec"]["containers"]
    c = next((x for x in cs if x["name"] == CONTAINER), None)
    if c is None:
        raise AdminError(409, f"Deployment has no '{CONTAINER}' container; refusing to guess.")
    return c


def _healthy(dep: dict) -> bool:
    st, want = dep.get("status", {}), dep["spec"].get("replicas", 1)
    return want > 0 and st.get("availableReplicas", 0) == want and st.get("readyReplicas", 0) == want and st.get("replicas", 0) == want


def _snapshot(kube, sc: Scenario, target: str, params: dict) -> dict:
    dep = kube.deployment(target)
    if not _healthy(dep):
        raise AdminError(409, f"'{target}' is not fully available right now; refusing to start an experiment on an unhealthy service.")
    c = _container(dep)
    snap: dict = {"replicas": dep["spec"].get("replicas", 1), "generation": dep["metadata"].get("generation"),
                  "pods": sorted(p["metadata"]["name"] for p in kube.pods(target))}
    if sc.id in ("cpu_stress", "memory_stress"):
        snap["resources"] = json.loads(json.dumps(c.get("resources", {})))
        res, key = snap["resources"], ("cpu" if sc.id == "cpu_stress" else "memory")
        cur = (res.get("limits") or {}).get(key)
        if sc.id == "cpu_stress" and cur and parse_cpu_m(cur) <= params["cpu_limit_m"]:
            raise AdminError(422, f"cpu_limit_m must be below the current limit ({cur}) for this to be a fault.")
        if sc.id == "memory_stress" and cur and parse_mem_mi(cur) <= params["memory_limit_mi"]:
            raise AdminError(422, f"memory_limit_mi must be below the current limit ({cur}) for this to be a fault.")
    if sc.id == "config_failure":
        name = CONFIG_FAULTS[target][0]
        snap["env_name"] = name
        snap["env_entry"] = next((e for e in c.get("env", []) if e["name"] == name), None)
        if snap["env_entry"] is None:
            raise AdminError(409, f"Expected env var {name} not found on {target}; refusing to guess.")
    if sc.id == "network_latency":
        snap["downstream_ip"] = kube.service_ip(params["downstream"])
        ipaddress.ip_address(snap["downstream_ip"])  # validate before it goes near a shell script
    return snap


def _resources_patch(res_changes: dict[str, dict[str, str | None]]) -> dict:
    return {"spec": {"template": {"spec": {"containers": [{"name": CONTAINER, "resources": res_changes}]}}}}


def _mark(exp_id: str | None, snap: dict | None = None) -> dict:
    """Deployment annotations (not part of the pod template, so no rollout) for out-of-band recovery."""
    if exp_id is None:
        return {"trace.dev/experiment": None, "trace.dev/original": None}
    return {"trace.dev/experiment": exp_id, "trace.dev/original": json.dumps(snap, separators=(",", ":"))[:6000]}


def _inject(kube, exp: Experiment, sc: Scenario) -> dict:
    t, p, snap = exp.target, exp.params, exp.original
    kube.patch_deployment(t, {"metadata": {"annotations": _mark(exp.id, {k: v for k, v in snap.items() if k not in ("pods", "open_incidents_at_start", "dup_baseline")})}})
    if sc.id == "pod_failure":
        pods = kube.pods(t)
        if not pods:
            raise AdminError(409, "No pod found for target.")
        victim = sorted(x["metadata"]["name"] for x in pods)[0]
        kube.delete_pod(victim)
        return {"deleted_pod": victim}
    if sc.id == "cpu_stress":
        m = p["cpu_limit_m"]
        orig_req = parse_cpu_m((snap["resources"].get("requests") or {}).get("cpu"))
        req = f"{min(orig_req, m) if orig_req else m}m"
        kube.patch_deployment(t, _resources_patch({"limits": {"cpu": f"{m}m"}, "requests": {"cpu": req}}))
        return {"cpu_limit": f"{m}m", "cpu_request": req}
    if sc.id == "memory_stress":
        m = p["memory_limit_mi"]
        orig_req = parse_mem_mi((snap["resources"].get("requests") or {}).get("memory"))
        req = f"{int(min(orig_req, m)) if orig_req else m}Mi"
        kube.patch_deployment(t, _resources_patch({"limits": {"memory": f"{m}Mi"}, "requests": {"memory": req}}))
        return {"memory_limit": f"{m}Mi", "memory_request": req}
    if sc.id == "config_failure":
        name, bad = CONFIG_FAULTS[t]
        kube.patch_deployment(t, {"spec": {"template": {"spec": {"containers": [{"name": CONTAINER, "env": [{"name": name, "value": bad}]}]}}}})
        return {"env": name, "value": bad}
    if sc.id == "network_latency":
        pods = [x for x in kube.pods(t) if x["status"].get("phase") == "Running"]
        if len(pods) != 1:
            raise AdminError(409, f"Expected exactly one running pod for {t}, found {len(pods)}.")
        pod = pods[0]["metadata"]["name"]
        ip, d, dur = snap["downstream_ip"], int(p["delay_ms"]), int(exp.duration_s)
        # every interpolated value is an int or a validated IP address — nothing caller-supplied reaches the shell as text
        script = (
            "apk add --no-cache iproute2-tc >/dev/null 2>&1 || exit 1; "
            "tc qdisc add dev eth0 root handle 1: prio || exit 1; "
            f"tc qdisc add dev eth0 parent 1:3 handle 30: netem delay {d}ms || exit 1; "
            f"tc filter add dev eth0 protocol ip parent 1:0 prio 3 u32 match ip dst {ip}/32 flowid 1:3 || exit 1; "
            "trap 'tc qdisc del dev eth0 root 2>/dev/null; exit 0' TERM INT; "
            f"sleep {dur} & wait $!; tc qdisc del dev eth0 root 2>/dev/null; exit 0")
        name = "trace-netem-" + exp.id.split("-")[1]
        kube.add_ephemeral(pod, {
            "name": name, "image": "alpine:3.20", "imagePullPolicy": "IfNotPresent", "command": ["sh", "-c", script],
            "securityContext": {"runAsUser": 0, "runAsNonRoot": False, "allowPrivilegeEscalation": False,
                                "capabilities": {"add": ["NET_ADMIN"]}}})
        return {"pod": pod, "ephemeral_container": name, "delay_ms": d, "downstream": p["downstream"], "downstream_ip": ip}
    raise AdminError(500, "unhandled scenario")


def _restore(kube, exp: Experiment) -> list[str]:
    """Idempotent: puts every field the scenario touched back to the snapshot. Safe after a partial injection."""
    t, snap, did = exp.target, exp.original, []
    if exp.scenario in ("cpu_stress", "memory_stress"):
        key = "cpu" if exp.scenario == "cpu_stress" else "memory"
        orig = snap["resources"]
        kube.patch_deployment(t, _resources_patch({
            "limits": {key: (orig.get("limits") or {}).get(key)}, "requests": {key: (orig.get("requests") or {}).get(key)}}))
        did.append(f"restored {key} requests/limits")
    elif exp.scenario == "config_failure":
        entry = snap["env_entry"]
        kube.patch_deployment(t, {"spec": {"template": {"spec": {"containers": [{"name": CONTAINER, "env": [entry]}]}}}})
        did.append(f"restored env {snap['env_name']}")
    elif exp.scenario == "network_latency":
        pod = (exp.applied or {}).get("pod")
        if pod:
            try:
                live = next((x for x in kube.pods(t) if x["metadata"]["name"] == pod), None)
                running = False
                if live:
                    for st in live["status"].get("ephemeralContainerStatuses", []):
                        running = running or "running" in st.get("state", {})
                if running:  # stopped early: the rule is still installed, recreating the pod removes it
                    kube.delete_pod(pod)
                    did.append("deleted pod to clear the netem rule")
                else:
                    did.append("netem container already exited (rule removed by itself)")
            except KubeError as e:
                if e.status != 404:
                    raise
    elif exp.scenario == "pod_failure":
        did.append("nothing to restore")
    kube.patch_deployment(t, {"metadata": {"annotations": _mark(None)}})
    return did


def wait_recovered(kube, target: str, timeout_s: int) -> tuple[bool, str]:
    end = time.monotonic() + timeout_s
    last = "no data"
    while time.monotonic() < end:
        try:
            dep = kube.deployment(target)
            st, want, gen = dep.get("status", {}), dep["spec"].get("replicas", 1), dep["metadata"].get("generation", 0)
            ready = (st.get("observedGeneration", 0) >= gen and st.get("updatedReplicas", 0) == want
                     and st.get("availableReplicas", 0) == want and st.get("readyReplicas", 0) == want and st.get("replicas", 0) == want)
            last = f"ready {st.get('readyReplicas', 0)}/{want}, updated {st.get('updatedReplicas', 0)}, total {st.get('replicas', 0)}"
            if ready:
                return True, last
        except KubeError as e:
            last = str(e)
        time.sleep(2)
    return False, f"not recovered within {timeout_s}s ({last})"


# ------------------------------------------------------------------------------------------------ evidence of the experiment
def collect_events(kube, exp: Experiment) -> list[dict]:
    if not exp.started_at:
        return []
    since = exp.started_at - timedelta(seconds=5)
    out = []
    for e in kube.events():
        obj = e.get("involvedObject", {}).get("name", "")
        if not (obj == exp.target or obj.startswith(exp.target + "-")):
            continue
        ts = e.get("lastTimestamp") or e.get("eventTime") or e.get("metadata", {}).get("creationTimestamp")
        try:
            when = datetime.fromisoformat(ts.replace("Z", "+00:00"))
        except (AttributeError, ValueError):
            continue
        if when >= since:
            out.append({"at": when.isoformat(), "type": e.get("type"), "reason": e.get("reason"), "object": obj,
                        "count": e.get("count", 1), "message": redact(e.get("message", ""))[:300]})
    return sorted(out, key=lambda x: x["at"])[:60]


def _relevant_services(target: str) -> set[str]:
    return {target} | {a for a, b in get_topology().edges if b == target}


def open_detector_incidents(db: Session, target: str) -> list[str]:
    rel = _relevant_services(target)
    return [i.id for i in db.scalars(select(Incident).where(Incident.status.in_(("open", "awaiting_review", "investigating")),
                                                            Incident.source == "detector")).all()
            if i.service in rel or target in (i.related_services or [])]


def observe_detections(db: Session, exp: Experiment) -> None:
    """Called every few seconds by the watchdog while an experiment runs (and briefly after).

    The incident manager de-duplicates a repeated alert by incrementing its counter, so a detection of an alert that was
    ALREADY open leaves no new row. We therefore watch the counters: a counter that rises above its value at experiment
    start, on the target or a direct caller, is a real re-detection and is stamped with the time we saw it."""
    if not exp.started_at:
        return
    base = (exp.original or {}).get("dup_baseline")
    if base is None:
        return
    rel = _relevant_services(exp.target)
    det = dict(exp.detection or {})
    seen = dict(det.get("observed") or {})
    changed = False
    now = utcnow()
    for a in db.scalars(select(Alert).where(Alert.service.in_(rel))).all():
        inc = db.get(Incident, a.incident_id)
        if inc is None or inc.source == "manual" or str(a.id) not in base or str(a.id) in seen:
            continue
        if a.duplicate_count > base[str(a.id)]:
            seen[str(a.id)] = {"alert_id": a.id, "incident_id": inc.id, "service": a.service, "metric": a.metric, "trigger": a.trigger,
                               "severity": a.severity, "first_detected_at": a.detected_at.isoformat(), "seen_at": now.isoformat(),
                               "delay_s": round((now - exp.started_at).total_seconds(), 1)}
            changed = True
    if changed:
        det["observed"] = seen
        exp.detection = det
        db.commit()


def detection_summary(db: Session, exp: Experiment) -> dict:
    """What TRACE's detector actually did around this experiment (stored incidents/alerts + observed counters only).

    * new         - an alert first raised inside the window: a real detection with a measurable delay.
    * re-observed - the detector re-fired an alert that was already open before the experiment; its counter rose while we were
                    watching (see observe_detections), so it carries a real, time-stamped delay (resolution ~ the watchdog tick).
    """
    if not exp.started_at:
        return {"detected": False, "reason": "Fault was never applied.", "incident_ids": [], "alerts": [], "preexisting_open": []}
    start = exp.started_at - timedelta(seconds=5)
    end = (exp.ended_at or utcnow()) + timedelta(seconds=60)  # detection lags the fault; later alerts are not credited to it
    rel = _relevant_services(exp.target)
    rows, ids = [], []
    for a in db.scalars(select(Alert).order_by(Alert.detected_at)).all():
        inc = db.get(Incident, a.incident_id)
        if inc is None or inc.source == "manual" or a.service not in rel or not (start <= a.detected_at <= end):
            continue  # a hand-submitted alert is not detection; symptoms must be on the target or its direct callers
        rows.append({"incident_id": inc.id, "service": a.service, "metric": a.metric, "trigger": a.trigger, "severity": a.severity,
                     "kind": "new", "first_detected_at": a.detected_at.isoformat(),
                     "delay_s": round((a.detected_at - exp.started_at).total_seconds(), 1)})
        ids.append(inc.id) if inc.id not in ids else None
    observed = (exp.detection or {}).get("observed") or {}
    for o in sorted(observed.values(), key=lambda x: x["delay_s"]):
        rows.append({k: o[k] for k in ("incident_id", "service", "metric", "trigger", "severity", "first_detected_at", "delay_s")} | {"kind": "re-observed"})
        ids.append(o["incident_id"]) if o["incident_id"] not in ids else None
    # A freshly started pod has little memory, so every pod replacement trips the statistical memory check. That is a side
    # effect of replacing the pod, not detection of the injected fault, so it is shown but never counted as detection
    # (except for the memory scenario, where memory really is the fault).
    for r in rows:
        r["side_effect"] = r["metric"] == "memory_pct" and exp.scenario != "memory_stress"
    real = [r for r in rows if not r["side_effect"]]
    new_rows = [r for r in real if r["kind"] == "new"]
    pre = (exp.original or {}).get("open_incidents_at_start", [])
    delays = [r["delay_s"] for r in real if r["delay_s"] is not None]
    if new_rows:
        reason = None
    elif real:
        reason = ("The detector re-fired alerts that were already open before this experiment "
                  f"({', '.join(pre) or 'earlier incident'}); the delay is when its counter was first seen to rise.")
    elif rows:
        reason = ("Only memory alerts fired, and those accompany any pod replacement (a new pod starts with little memory). "
                  "They are not counted as detection of this fault.")
    else:
        reason = ("No detector alert on the target or its direct callers was raised or re-fired during the window. "
                  "The fault may have been too mild or short for the detector; this is reported as measured.")
    ids = [i for i in ids if any(r["incident_id"] == i for r in real)]
    return {"detected": bool(real), "detected_new": bool(new_rows), "incident_ids": ids, "alerts": rows[:20],
            "first_alert_delay_s": min(delays, default=None), "reason": reason, "preexisting_open": pre, "observed": observed,
            "frozen": (exp.detection or {}).get("frozen", False)}


# ------------------------------------------------------------------------------------------------ lifecycle
def start_experiment(db: Session, *, scenario: str, target: str, duration_s: int, params: dict, confirm: bool,
                     confirm_target: str, actor: str, client: str | None) -> Experiment:
    s = get_settings()

    def reject(status: int, msg: str):
        _audit(db, actor, "start", "rejected", None, scenario=scenario, target=target, reason=msg, client=client)
        raise AdminError(status, msg)

    if not s.chaos_enabled:
        reject(403, "Fault injection is disabled. Set TRACE_CHAOS_ENABLED=true on the backend to allow it.")
    try:
        sc, clean = validate_request(scenario, target, duration_s, params)
    except AdminError as e:
        reject(e.status, e.message)
    if confirm is not True or confirm_target != target:
        reject(422, f"Explicit confirmation required: set confirm=true and confirm_target='{target}'.")
    with _start_lock:
        cur = active_experiment(db)
        if cur:
            reject(409, f"Experiment {cur.id} ({cur.scenario} on {cur.target}) is still {cur.status}. Only one experiment may be active.")
        kube = get_kube()
        try:
            kube.ping_write()
            snap = _snapshot(kube, sc, target, clean)
        except AdminError as e:
            reject(e.status, e.message)
        except KubeError as e:
            reject(503 if e.unavailable else 502, str(e))
        snap["open_incidents_at_start"] = open_detector_incidents(db, target)
        snap["dup_baseline"] = {str(a.id): a.duplicate_count for a in db.scalars(select(Alert)).all()}
        exp = Experiment(id=_next_id(db), scenario=scenario, target=target, params=clean, duration_s=duration_s,
                         status="injecting", triggered_by=actor[:60], client=client, original=snap, steps=[])
        db.add(exp)
        db.commit()
    _audit(db, actor, "start", "accepted", exp.id, scenario=scenario, target=target, params=clean, duration_s=duration_s, client=client)
    _step(db, exp, f"snapshot taken ({sc.label} on {target}); injecting")
    try:
        exp.applied = _inject(kube, exp, sc)
        exp.started_at = utcnow()
        exp.deadline_at = exp.started_at + timedelta(seconds=duration_s)
        exp.status = "running"
        db.commit()
        _step(db, exp, f"fault applied: {json.dumps(exp.applied)}; auto-rollback at {exp.deadline_at.isoformat()}")
    except (KubeError, AdminError) as e:
        msg = e.message if isinstance(e, AdminError) else str(e)
        exp.error = f"injection failed: {msg}"
        db.commit()
        _step(db, exp, f"injection failed ({msg}); rolling back whatever was applied")
        _audit(db, actor, "inject", "error", exp.id, error=msg)
        begin_rollback(db, exp, final="failed", actor="system")
    return exp


_start_lock = threading.Lock()
_inflight: set[str] = set()
_inflight_lock = threading.Lock()


def begin_rollback(db: Session, exp: Experiment, final: str, actor: str, reason: str | None = None, wait: bool = False) -> None:
    """Marks the experiment rolling_back and runs the rollback in a worker thread (or inline when wait=True)."""
    with _inflight_lock:
        if exp.id in _inflight:
            return
        _inflight.add(exp.id)
    exp.status = "rolling_back"
    exp.rollback_status = "in_progress"
    exp.rollback_attempts = (exp.rollback_attempts or 0) + 1
    exp.result = exp.result or reason
    db.commit()
    _audit(db, actor, "rollback", "accepted", exp.id, final=final, reason=reason)
    if wait:
        _do_rollback(exp.id, final)
    else:
        threading.Thread(target=_do_rollback, args=(exp.id, final), name=f"rollback-{exp.id}", daemon=True).start()


def _do_rollback(exp_id: str, final: str) -> None:
    db = SessionLocal()
    try:
        exp = db.get(Experiment, exp_id)
        kube, s = get_kube(), get_settings()
        try:
            did = _restore(kube, exp)
            exp.ended_at = utcnow()
            exp.rollback_status = "done"
            _step(db, exp, "rollback applied: " + "; ".join(did))
            ok, detail = wait_recovered(kube, exp.target, s.chaos_recovery_timeout_s)
            exp.recovery_status = "verified" if ok else "unverified"
            exp.recovered_at = utcnow() if ok else None
            _step(db, exp, f"recovery {'verified' if ok else 'NOT verified'}: {detail}")
            exp.k8s_events = collect_events(kube, exp)
            exp.detection = detection_summary(db, exp)
            exp.incident_ids = exp.detection.get("incident_ids", [])
            exp.status = final if ok or final == "failed" else "rollback_failed"
            if not ok:
                exp.status = "rollback_failed"
                exp.error = (exp.error or "") + f" recovery not verified: {detail}"
            exp.result = (f"{exp.result}. " if exp.result else "") + _result_text(exp)
            db.commit()
            _audit(db, "system", "finalize", "accepted" if ok else "error", exp.id, status=exp.status, recovery=detail)
        except (KubeError, AdminError, KeyError) as e:
            exp.rollback_status = "failed"
            exp.status = "rollback_failed"
            exp.error = (exp.error or "").split(" rollback error:")[0] + f" rollback error (attempt {exp.rollback_attempts}): {e}"
            db.commit()
            _step(db, exp, f"ROLLBACK FAILED: {e} — will retry; manual rollback is available")
            _audit(db, "system", "rollback", "error", exp.id, error=str(e))
    finally:
        db.close()
        with _inflight_lock:
            _inflight.discard(exp_id)


def detection_text(d: dict) -> str:
    inc = ", ".join(d.get("incident_ids", []))
    if d.get("detected_new"):
        return f"TRACE raised a new alert {d['first_alert_delay_s']} s after injection (incidents {inc})"
    if d.get("detected"):
        return f"TRACE re-fired an already-open alert {d['first_alert_delay_s']} s after injection (incidents {inc})"
    return "TRACE raised no detector alert"


def _result_text(exp: Experiment) -> str:
    return f"{exp.status}; rollback {exp.rollback_status}; recovery {exp.recovery_status}; {detection_text(exp.detection or {})}."


def stop_experiment(db: Session, exp_id: str, actor: str) -> Experiment:
    exp = db.get(Experiment, exp_id)
    if not exp:
        raise AdminError(404, f"Experiment {exp_id} not found.")
    if exp.status not in ("running", "injecting"):
        raise AdminError(409, f"Experiment is {exp.status}; only a running experiment can be stopped.")
    begin_rollback(db, exp, final="stopped", actor=actor, reason="stopped by engineer")
    return exp


def rollback_experiment(db: Session, exp_id: str, actor: str) -> Experiment:
    exp = db.get(Experiment, exp_id)
    if not exp:
        raise AdminError(404, f"Experiment {exp_id} not found.")
    if exp.status == "rolling_back":
        raise AdminError(409, "Rollback is already in progress.")
    if exp.status not in ("running", "injecting", "rollback_failed", "failed") and exp.recovery_status == "verified":
        raise AdminError(409, f"Experiment is {exp.status} and already recovered; nothing to roll back.")
    begin_rollback(db, exp, final="stopped" if exp.status != "failed" else "failed", actor=actor, reason="manual rollback")
    return exp


# ------------------------------------------------------------------------------------------------ watchdog
_watchdog_started = False


def watchdog_tick() -> None:
    db = SessionLocal()
    try:
        now = utcnow()
        for exp in db.scalars(select(Experiment).where(Experiment.started_at.is_not(None))).all():
            if exp.status in ("running", "rolling_back") or (exp.ended_at and now - exp.ended_at < timedelta(seconds=SETTLE_S)):
                observe_detections(db, exp)
        # freeze the detection summary once the settling window after rollback has passed (one-shot, idempotent)
        for exp in db.scalars(select(Experiment).where(Experiment.status.in_(("completed", "stopped")), Experiment.ended_at.is_not(None))).all():
            if now - exp.ended_at >= timedelta(seconds=SETTLE_S) and not (exp.detection or {}).get("frozen"):
                d = detection_summary(db, exp)
                d["frozen"] = True
                exp.detection, exp.incident_ids = d, d.get("incident_ids", [])
                exp.result = (exp.result.split("TRACE ")[0] if exp.result and "TRACE " in exp.result else (exp.result or "")) + detection_text(d) + "."
                db.commit()
        for exp in db.scalars(select(Experiment).where(Experiment.status.in_(("running", "injecting", "rollback_failed")))).all():
            if exp.status == "running" and exp.deadline_at and now >= exp.deadline_at:
                begin_rollback(db, exp, final="completed", actor="watchdog", reason="duration elapsed")
            elif exp.status == "injecting" and exp.created_at and now - exp.created_at > timedelta(seconds=60):
                begin_rollback(db, exp, final="failed", actor="watchdog", reason="stuck while injecting")
            elif exp.status == "rollback_failed" and (exp.rollback_attempts or 0) < 5:
                begin_rollback(db, exp, final="stopped", actor="watchdog", reason="retrying failed rollback")
    finally:
        db.close()


def start_watchdog() -> None:
    global _watchdog_started
    if _watchdog_started:
        return
    _watchdog_started = True

    def loop():
        while True:
            try:
                watchdog_tick()
            except Exception:  # never let the safety loop die
                log.exception("watchdog tick failed")
            time.sleep(3)

    threading.Thread(target=loop, name="chaos-watchdog", daemon=True).start()


# ------------------------------------------------------------------------------------------------ views
def exp_view(db: Session, e: Experiment, live: bool = True) -> dict:
    dur = None
    if e.started_at:
        dur = round(((e.ended_at or utcnow()) - e.started_at).total_seconds(), 1)
    det = e.detection or {}
    settling = e.ended_at is not None and (utcnow() - e.ended_at) < timedelta(seconds=SETTLE_S)
    if live and e.started_at and (e.status in ("running", "rolling_back") or settling):
        det = detection_summary(db, e)  # in flight / settling: live. Afterwards the frozen summary below is authoritative.
    now = utcnow()
    remaining = max(0, int((e.deadline_at - now).total_seconds())) if e.deadline_at and e.status == "running" else None
    return {
        "id": e.id, "scenario": e.scenario, "label": SCENARIOS[e.scenario].label if e.scenario in SCENARIOS else e.scenario,
        "target": e.target, "params": e.params, "planned_duration_s": e.duration_s, "actual_duration_s": dur,
        "status": e.status, "rollback_status": e.rollback_status, "recovery_status": e.recovery_status,
        "triggered_by": e.triggered_by, "created_at": e.created_at, "started_at": e.started_at, "deadline_at": e.deadline_at,
        "ended_at": e.ended_at, "recovered_at": e.recovered_at, "remaining_s": remaining, "applied": e.applied,
        "steps": e.steps, "k8s_events": e.k8s_events, "detection": det, "incident_ids": det.get("incident_ids", e.incident_ids),
        "result": (e.result.split("TRACE ")[0] + detection_text(det) + ".") if e.result and "TRACE " in e.result and e.started_at else e.result, "error": e.error, "rollback_attempts": e.rollback_attempts,
    }


def cluster_overview(kube) -> dict:
    nodes = []
    for n in kube.get("/api/v1/nodes").get("items", []):
        ready = next((c for c in n["status"].get("conditions", []) if c["type"] == "Ready"), {})
        al = n["status"].get("allocatable", {})
        nodes.append({"name": n["metadata"]["name"], "ready": ready.get("status") == "True", "kubelet": n["status"]["nodeInfo"]["kubeletVersion"],
                      "cpu": al.get("cpu"), "memory_mi": round(parse_mem_mi(al.get("memory")) or 0),
                      "conditions": {c["type"]: c["status"] for c in n["status"].get("conditions", []) if c["type"] != "Ready"}})
    pods = kube.get(f"/api/v1/namespaces/{NS}/pods").get("items", [])
    deps = {d["metadata"]["name"]: d for d in kube.get(f"/apis/apps/v1/namespaces/{NS}/deployments").get("items", [])}
    by_app: dict[str, list[dict]] = {}
    pod_rows = []
    for p in pods:
        cs = p["status"].get("containerStatuses", [])
        row = {"name": p["metadata"]["name"], "app": p["metadata"].get("labels", {}).get("app"), "phase": p["status"].get("phase"),
               "ready": bool(cs) and all(c.get("ready") for c in cs), "restarts": sum(c.get("restartCount", 0) for c in cs),
               # a reason is only reported while the pod is NOT ready; old terminations of a healthy pod are history, not status
               "reason": None if (cs and all(c.get("ready") for c in cs)) else (
                   next((c["state"]["waiting"]["reason"] for c in cs if "waiting" in c.get("state", {})), None)
                   or next((c["lastState"]["terminated"]["reason"] for c in cs if "terminated" in c.get("lastState", {})), None)),
               "started_at": p["status"].get("startTime"), "node": p["spec"].get("nodeName")}
        pod_rows.append(row)
        by_app.setdefault(row["app"] or "?", []).append(row)
    services = []
    for name, d in sorted(deps.items()):
        st, want = d.get("status", {}), d["spec"].get("replicas", 1)
        avail = st.get("availableReplicas", 0)
        ps = by_app.get(name, [])
        state = "healthy" if avail == want and want > 0 else ("failing" if avail == 0 else "degraded")
        services.append({"service": name, "desired": want, "available": avail, "state": state, "pods": ps,
                         "restarts": sum(x["restarts"] for x in ps), "faultable": name in ALLOWED_TARGETS})
    failed = [r for r in pod_rows if r["phase"] in ("Failed", "Unknown", "Pending") or (r["phase"] == "Running" and not r["ready"])]
    return {"nodes": nodes, "pods": {"total": len(pod_rows), "running": sum(1 for r in pod_rows if r["phase"] == "Running"),
                                     "ready": sum(1 for r in pod_rows if r["ready"]), "failed": failed, "restarts": sum(r["restarts"] for r in pod_rows)},
            "services": services, "healthy": all(n["ready"] for n in nodes) and all(s["state"] == "healthy" for s in services) and not failed}
