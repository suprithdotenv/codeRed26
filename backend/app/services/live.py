"""Live state for the dashboard: predicted impact of an injected fault, and the watcher that turns database changes into bus events.

PREDICTED IMPACT is not telemetry. When a fault is injected into service X, the services that CALL X (directly, then transitively) are the ones that could see
it, because an arrow in the dependency graph points from a caller to the service it calls. `impact_steps` walks the graph from X outward through callers,
breadth-first, so the order is the real dependency order and unrelated services are never touched. The reach times are a deterministic function of when the
fault was applied (so the same fault always plays the same sequence, and a client that reconnects or navigates away computes exactly the same state).
It never changes a service's HEALTH: health stays what each service's own alerts show. A predicted service becomes Degraded only when it raises an alert.
"""
from __future__ import annotations

import asyncio
import logging
from datetime import datetime, timedelta, timezone

from sqlalchemy import select

from app.core.config import get_settings
from app.db.models import Experiment, Incident
from app.db.session import SessionLocal
from app.services import chaos, events
from app.services import incident_manager as im
from app.services import overview as ov
from app.services.topology import Topology, get_topology

log = logging.getLogger("trace.live")
ANALYZE_S = 1.0     # the dependency analysis step
STEP_S = 1.2        # pause between one hop of the call graph and the next, so the cascade can be followed


def impact_steps(topo: Topology, source: str) -> list[dict]:
    """Breadth-first over CALLERS: depth 1 = direct callers of `source`, depth 2 = their callers, and so on. `via` is the callee it was reached through."""
    seen, out, frontier, depth = {source}, [], [source], 0
    while frontier:
        depth += 1
        nxt: list[str] = []
        for callee in sorted(frontier):
            for caller in sorted(topo.callers(callee)):
                if caller in seen:
                    continue
                seen.add(caller)
                out.append({"service": caller, "depth": depth, "via": callee})
                nxt.append(caller)
        frontier = nxt
    return out


def propagation(db, topo: Topology, now: datetime | None = None) -> dict | None:
    """The current predicted-impact sequence for the active fault experiment, or None. Pure function of (experiment, now)."""
    now = now or datetime.now(timezone.utc)
    exp = db.scalars(select(Experiment).where(Experiment.status.in_(chaos.ACTIVE)).order_by(Experiment.created_at)).first()
    if exp is None or exp.target not in topo.services:
        return None
    steps = impact_steps(topo, exp.target)
    start = exp.started_at
    if start is not None and start.tzinfo is None:
        start = start.replace(tzinfo=timezone.utc)
    out_steps = []
    for st in steps:
        reach = (start + timedelta(seconds=ANALYZE_S + (st["depth"] - 1) * STEP_S)) if start else None
        out_steps.append({**st, "reach_at": reach.isoformat() if reach else None, "reached": bool(reach and now >= reach)})
    reached = sum(1 for x in out_steps if x["reached"])
    if start is None:
        phase = "injecting"
    elif now < start + timedelta(seconds=ANALYZE_S):
        phase = "analyzing"
    elif reached < len(out_steps):
        phase = "propagating"
    else:
        phase = "complete"
    inc = db.scalars(select(Incident).where(Incident.status.in_([x.value for x in im.ACTIVE]), Incident.first_detected_at >= exp.created_at - timedelta(seconds=5))).all()
    related = [i.id for i in inc if exp.target in {i.service, *i.related_services}]
    if phase == "complete" and related:
        phase = "detected"
    return {"experiment_id": exp.id, "source": exp.target, "scenario": exp.scenario, "experiment_status": exp.status, "phase": phase,
            "injected_at": start.isoformat() if start else None, "steps": out_steps, "reached": reached, "total": len(out_steps), "incident_ids": related,
            "kind": "predicted_impact",
            "note": "Predicted from the dependency graph: services that call the faulted service could see it. Not measured. A service is shown Degraded only when it raises its own alert."}


STAGES = [("prepare", "Preparing experiment"), ("inject", "Injecting fault into the selected service"), ("telemetry", "Waiting for telemetry"),
          ("alert", "Detecting the alert"), ("incident", "Creating or updating the TRACE incident"), ("publish", "Publishing the live incident update")]
RECENT_S = 600          # an experiment that ended is still reported (outcome, failure, rollback) for this long


def injection_progress(db, now: datetime | None = None) -> dict | None:
    """Where the newest fault experiment is, from FACTS ONLY: the experiment row, the detection already computed from stored alerts/incidents, and
    whether the bus really published the incident event. No stage is ever advanced by a timer; a stage that has not happened is current or pending,
    and a run that ended without it is reported as having failed to reach it. Pure function of stored state, so a reload or another page gets the same answer."""
    now = now or datetime.now(timezone.utc)
    exp = db.scalars(select(Experiment).where(Experiment.status.in_(chaos.ACTIVE)).order_by(Experiment.created_at.desc())).first() \
        or db.scalars(select(Experiment).order_by(Experiment.created_at.desc())).first()
    if exp is None:
        return None
    ended = exp.ended_at if exp.ended_at and exp.ended_at.tzinfo else (exp.ended_at.replace(tzinfo=timezone.utc) if exp.ended_at else None)
    created = exp.created_at if exp.created_at.tzinfo else exp.created_at.replace(tzinfo=timezone.utc)
    active = exp.status in chaos.ACTIVE
    if not active and (now - (ended or created)).total_seconds() > RECENT_S:
        return None
    det = chaos.detection_summary(db, exp) if exp.started_at else {"detected": False, "incident_ids": [], "alerts": []}
    real = [a for a in det["alerts"] if not a.get("side_effect")]
    inc = db.get(Incident, det["incident_ids"][0]) if det["incident_ids"] else None
    pub = events.bus.find(("incident.created", "incident.updated"), incident_id=inc.id) if inc else None
    if inc is not None and pub is None and inc.first_detected_at.replace(tzinfo=timezone.utc) < events.bus.started_at and (inc.last_alert_at or inc.first_detected_at).replace(tzinfo=timezone.utc) < events.bus.started_at:
        pub = {"note": "published before this API process started; the incident is already readable over REST"}
    done = {"prepare": True, "inject": bool(exp.started_at), "telemetry": bool(exp.started_at) and bool(real), "alert": bool(det["detected"]),
            "incident": inc is not None, "publish": pub is not None}
    failed_inject = exp.status == "failed" and not exp.started_at
    stages, current_set = [], False
    for sid, label in STAGES:
        if done[sid]:
            state = "done"
        elif not current_set and not failed_inject and active:
            state, current_set = "current", True
        elif failed_inject and sid == "inject":
            state = "failed"
        elif not active and not failed_inject and sid in ("telemetry", "alert", "incident", "publish") and not current_set:
            state, current_set = "failed", True            # the run is over and this never happened
        else:
            state = "pending"
        stages.append({"id": sid, "label": label, "state": state})
    start = exp.started_at
    waited = (now - (start if start.tzinfo else start.replace(tzinfo=timezone.utc))).total_seconds() if start else None
    outcome = ("failed" if exp.status == "failed" or exp.error else "detected" if inc else "running" if active else "no_detection")
    return {
        "experiment_id": exp.id, "scenario": exp.scenario, "target": exp.target, "duration_s": exp.duration_s, "status": exp.status,
        "rollback_status": exp.rollback_status, "recovery_status": exp.recovery_status, "error": exp.error, "result": exp.result,
        "created_at": created.isoformat(), "started_at": exp.started_at.isoformat() if exp.started_at else None,
        "ended_at": ended.isoformat() if ended else None, "elapsed_s": round(((ended or now) - created).total_seconds(), 1),
        "waiting_for_alert_s": round(waited, 1) if waited is not None and not det["detected"] and active else None,
        "stages": stages, "outcome": outcome, "can_stop": exp.status == "running", "can_rollback": exp.status in ("rollback_failed", "failed"),
        "incident": ({"id": inc.id, "title": inc.title, "severity": inc.severity, "service": inc.service,
                      "alerting_services": sorted({a.service for a in inc.alerts}),
                      "alert": {"metric": real[0]["metric"], "service": real[0]["service"], "trigger": real[0]["trigger"],
                                "name": next((a.prom_alert for a in inc.alerts if a.prom_alert), None) or real[0]["metric"], "delay_s": real[0]["delay_s"]} if real else None}
                     if inc else None),
        "reason": None if det["detected"] else det.get("reason"),
    }


class Watcher:
    """Compares authoritative state with what it saw last time and publishes the differences. One place, so no code path can forget to publish."""

    def __init__(self) -> None:
        self.health: dict[str, str] | None = None
        self.incidents: dict[str, tuple] | None = None
        self.experiments: dict[str, tuple] | None = None
        self.reached: dict[str, set[str]] = {}
        self.phase: dict[str, str] = {}
        self.inj: tuple | None = None

    def tick(self) -> None:
        topo = get_topology()
        db = SessionLocal()
        try:
            self._health(db, topo)
            self._incidents(db)
            self._experiments(db)
            self._propagation(db, topo)
            self._injection(db)
        finally:
            db.close()

    def _health(self, db, topo) -> None:
        nodes = {n.id: n for n in ov.build_topology(db, topo, get_settings()).nodes}
        cur = {k: v.health.value for k, v in nodes.items()}
        if self.health is not None:
            for sid, new in cur.items():
                old = self.health.get(sid)
                if old is not None and old != new:
                    events.publish("service.health.changed", service_id=sid, previous_status=old, new_status=new, incident_ids=nodes[sid].active_incident_ids[:5],
                                   basis="observed", reason=nodes[sid].health_reason[:200])
        self.health = cur

    def _incidents(self, db) -> None:
        cur = {i.id: (i.status, bool(i.acknowledged_at), len(i.alerts), i.recovery_status, i.service, sum(a.duplicate_count for a in i.alerts)) for i in db.scalars(select(Incident)).all()}
        if self.incidents is not None:
            for iid, st in cur.items():
                old = self.incidents.get(iid)
                if old is None:
                    events.publish("incident.created", incident_id=iid, service_id=st[4])
                    continue
                if old[1] != st[1] and st[1]:
                    events.publish("incident.acknowledged", incident_id=iid)
                if old[0] != st[0] and st[0] == "resolved":
                    events.publish("incident.resolved", incident_id=iid)
                if old[3] != st[3]:
                    events.publish("incident.recovery.changed", incident_id=iid, previous=old[3], recovery_status=st[3])
                if old[2] != st[2] or old[0] != st[0] or old[5] != st[5]:      # a new alert, a status change, or the detector re-firing an alert
                    events.publish("incident.updated", incident_id=iid, status=st[0], alert_count=st[2])
        self.incidents = cur

    def _experiments(self, db) -> None:
        cur = {e.id: (e.status, e.recovery_status, len(e.steps or [])) for e in db.scalars(select(Experiment).order_by(Experiment.created_at.desc()).limit(20)).all()}
        if self.experiments is not None:
            for eid, st in cur.items():
                old = self.experiments.get(eid)
                if old != st:
                    exp = db.get(Experiment, eid)
                    events.publish("experiment.updated", experiment_id=eid, service_id=exp.target, scenario=exp.scenario, status=st[0], recovery_status=st[1])
                    if st[0] == "running" and (old is None or old[0] != "running"):
                        events.publish("fault.injected", experiment_id=eid, service_id=exp.target, scenario=exp.scenario)
                    if old and old[1] != "verified" and st[1] == "verified":
                        events.publish("service.recovered", experiment_id=eid, service_id=exp.target)
        self.experiments = cur

    def _injection(self, db) -> None:
        p = injection_progress(db)
        sig = None if p is None else (p["experiment_id"], tuple(s["state"] for s in p["stages"]), p["outcome"], p["incident"]["id"] if p["incident"] else None)
        if sig != self.inj and p is not None and (self.inj is None or sig[0] != self.inj[0] or sig[1:] != self.inj[1:]):
            events.publish("injection.progress", experiment_id=p["experiment_id"], service_id=p["target"], incident_id=sig[3], outcome=p["outcome"],
                           stages={s["id"]: s["state"] for s in p["stages"]})
        self.inj = sig

    def _propagation(self, db, topo) -> None:
        p = propagation(db, topo)
        live_ids = {p["experiment_id"]} if p else set()
        for gone in [k for k in self.reached if k not in live_ids]:
            events.publish("impact.ended", experiment_id=gone)
            self.reached.pop(gone, None); self.phase.pop(gone, None)
        if not p:
            return
        eid = p["experiment_id"]
        seen = self.reached.setdefault(eid, set())
        for st in p["steps"]:
            if st["reached"] and st["service"] not in seen:
                seen.add(st["service"])
                events.publish("impact.reached", experiment_id=eid, source_service_id=p["source"], service_id=st["service"], via_service_id=st["via"], depth=st["depth"], basis="predicted")
        if self.phase.get(eid) != p["phase"]:
            self.phase[eid] = p["phase"]
            events.publish("impact.phase", experiment_id=eid, service_id=p["source"], phase=p["phase"], reached=p["reached"], total=p["total"])


async def run_watcher(period_s: float = 1.0) -> None:
    """Publishes state changes for the live WebSocket. A tick reads the whole state (dozens of queries), so it only runs while at least one
    browser is connected: with nobody listening it would cost the database (and, on a hosted database, a network round trip per query) for
    nothing, and it competes with real requests for connections and CPU. Events are only hints and the REST API stays authoritative, so a
    client that connects later is correct without them; the first tick after a connection publishes whatever changed meanwhile."""
    w = Watcher()
    while True:
        if not events.bus.has_subscribers():
            await asyncio.sleep(period_s)
            continue
        try:
            await asyncio.to_thread(w.tick)
        except asyncio.CancelledError:
            raise
        except Exception:                    # a bad tick must not stop live updates
            log.exception("live watcher tick failed")
        await asyncio.sleep(period_s)
