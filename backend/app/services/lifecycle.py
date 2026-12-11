"""Incident lifecycle: when each stage from fault to verified recovery actually happened.

Every timestamp here is either READ from something TRACE stored when it happened, or COMPUTED from Prometheus data and labelled
as computed. A stage that was never recorded (an incident that predates the column, a stage that has not happened yet, a fault that
was not an experiment) is returned with `at: null` and a plain-English `note`. Nothing is estimated, defaulted or back-filled.

    fault_injected        Experiment.started_at (the fault was actually applied), when an experiment is linked to the incident
    first_abnormal        COMPUTED: first Prometheus sample outside the metric's learned normal range (see first_abnormal)
    alert_fired           the Prometheus alert's activeAt, when a Prometheus alerting rule raised the first alert
    alert_received        when TRACE took in the first alert (Alert.detected_at)
    incident_created      Incident.created_at
    evidence_started/completed   Incident.evidence_started_at / evidence_completed_at (first collection)
    gemini_started/completed     InvestigationRound.started_at, and started_at + the measured Gemini call duration
    fault_removed         Experiment.ended_at (the experiment's rollback), when linked
    recovery_started      first RecoveryCheck.checked_at
    recovery_verified     the check at which TRACE confirmed recovery, only if it did
"""
from __future__ import annotations

import logging
import re
from datetime import datetime, timedelta, timezone

import httpx
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.db.models import Experiment, Incident, InvestigationRound, RecoveryCheck
from app.schemas.common import SourceState
from app.services import detection as det
from app.services.prom import CATALOG, service_series

log = logging.getLogger("trace.lifecycle")
PROM_RETENTION = timedelta(minutes=115)       # Prometheus keeps 2 h (--storage.tsdb.retention.time=2h); stay clear of the edge
DISCRETE = {"replicas_available", "pods_unready", "restarts_5m"}    # counts: ANY move away from the normal value is abnormal


def _utc(d: datetime | None) -> datetime | None:
    if d is None:
        return None
    return d if d.tzinfo else d.replace(tzinfo=timezone.utc)


def first_abnormal(s: Settings, metric: str, service: str, ref: datetime, until: datetime, now: datetime | None = None) -> dict:
    """First Prometheus sample at/after `ref` that is outside the normal range learned from the 30 minutes before `ref`.

    "Outside the normal range" is the project's own definition (detection.py): a robust z-score beyond 3.5 in the metric's
    abnormal direction. Counts (available replicas, unready pods, restarts) have no spread, so any change from the normal value counts.
    Returns {state: computed|unavailable|not_determinable|not_found, at, value, baseline, detail}."""
    now = now or datetime.now(timezone.utc)
    m = CATALOG.get(metric)
    if m is None:
        return {"state": "unavailable", "detail": f"{metric} is not a metric TRACE measures"}
    ref, until = _utc(ref), _utc(until)
    if ref < now - PROM_RETENTION:
        return {"state": "unavailable", "detail": "older than Prometheus retention (2 h), so the samples no longer exist"}
    start, end = max(ref - timedelta(minutes=30), now - PROM_RETENTION), min(now, until + timedelta(seconds=60))
    # Anchor the 15 s query grid to the epoch, not to the (alert-derived) start, so a reported instant is not an artifact of when we asked.
    start = datetime.fromtimestamp(int(start.timestamp()) // 15 * 15, tz=timezone.utc)
    res = service_series(s, metric, service, start, end, 15)
    if res.state != SourceState.OK:
        return {"state": "unavailable", "detail": res.detail}
    pts = res.series[service]
    before = [v for t, v in pts if t < ref]
    base = det.compute_baseline(before, m.scale_floor)
    if base is None:
        return {"state": "not_determinable", "detail": f"only {len(before)} samples before the fault; {det.MIN_BASELINE_POINTS} are needed to learn a normal range"}
    for t, v in pts:
        if t < ref:
            continue
        bad = (v < base.median if m.direction == "down" else v > base.median) if metric in DISCRETE else det._directional(det.robust_z(v, base), m.direction)
        if bad:
            return {"state": "computed", "at": t, "value": v, "baseline": base.median, "unit": m.unit, "metric": metric,
                    "detail": f"{m.label} {v:.3g} {m.unit} vs a normal ~{base.median:.3g} (range learned from the 30 minutes before)"}
    return {"state": "not_found", "detail": "no sample left the normal range before the alert fired (the alert may have come from a different window)"}


def prometheus_intervals(s: Settings) -> dict | None:
    """Scrape and rule-evaluation intervals as Prometheus itself reports them (/api/v1/status/config)."""
    try:
        r = httpx.get(s.prometheus_url.rstrip("/") + "/api/v1/status/config", timeout=s.source_probe_timeout_s * 3)
        r.raise_for_status()
        text = r.json()["data"]["yaml"]
    except (httpx.HTTPError, ValueError, KeyError):
        return None
    out = {}
    for key in ("scrape_interval", "evaluation_interval"):
        mt = re.search(rf"^\s*{key}:\s*(\d+)s", text, re.M)
        if mt:
            out[key + "_s"] = int(mt.group(1))
    return out or None


def _stage(sid: str, label: str, at: datetime | None, state: str, source: str, note: str = "", **extra) -> dict:
    return {"id": sid, "label": label, "at": _utc(at), "state": state, "source": source, "note": note, **extra}


def build(db: Session, s: Settings, inc: Incident, now: datetime | None = None) -> dict:
    now = now or datetime.now(timezone.utc)
    alerts = sorted(inc.alerts, key=lambda a: a.detected_at)
    first = alerts[0] if alerts else None
    exps = [e for e in db.scalars(select(Experiment)) if inc.id in (e.incident_ids or [])]
    exp = min((e for e in exps if e.started_at), key=lambda e: e.started_at, default=None)
    st: list[dict] = []

    # 1. fault injected
    if exp:
        st.append(_stage("fault_injected", "Fault injected", exp.started_at, "recorded", f"experiment {exp.id}",
                         f"{exp.scenario.replace('_', ' ')} on {exp.target}", experiment=exp.id))
    else:
        st.append(_stage("fault_injected", "Fault injected", None, "not_applicable", "none",
                         "No fault experiment is linked to this incident, so there is no injection time. It was detected, not injected."))

    # 2. first abnormal metric
    if first is not None:
        ref = _utc(exp.started_at) if exp else _utc(first.detected_at) - timedelta(minutes=10)
        fa = first_abnormal(s, first.metric, first.service, ref, first.detected_at, now)
        fired = next((a.prom_active_at for a in alerts if a.prom_active_at), None)
        if fa["state"] == "computed" and fired is not None and _utc(fa["at"]) > _utc(fired):
            # The rule was already true when Prometheus fired it, so a later first sample is a grid artifact: say so rather than report it.
            fa = {**fa, "at": _utc(fired), "detail": fa["detail"] + " (the sampling grid put the first abnormal sample after the alert; Prometheus's own fire time is the earliest proof)"}
        if fa["state"] == "computed":
            st.append(_stage("first_abnormal", "First abnormal metric observed", fa["at"], "computed", "Prometheus samples",
                             f"{first.service}: {fa['detail']}", metric=first.metric, service=first.service, value=fa["value"]))
        else:
            st.append(_stage("first_abnormal", "First abnormal metric observed", None, fa["state"], "Prometheus samples", fa["detail"]))
    else:
        st.append(_stage("first_abnormal", "First abnormal metric observed", None, "not_recorded", "Prometheus samples", "This incident has no alerts."))

    # 3. alert fired (Prometheus)
    prom = next((a for a in alerts if a.prom_active_at), None)
    if prom:
        st.append(_stage("alert_fired", "Prometheus alert fired", prom.prom_active_at, "recorded", f"Prometheus rule {prom.prom_alert}",
                         f"{prom.service}: {prom.prom_alert}"))
    elif inc.created_at is None:
        st.append(_stage("alert_fired", "Prometheus alert fired", None, "not_recorded", "none",
                         "This incident was opened before TRACE recorded which system raised each alert."))
    else:
        st.append(_stage("alert_fired", "Prometheus alert fired", None, "not_applicable", "none",
                         "Prometheus did not fire an alert for this incident. TRACE's own detector raised it (see the alert's trigger)."))

    # 4. alert received by TRACE
    if first is not None:
        how = "forwarded from the Prometheus alert" if prom and prom is first else "raised by TRACE's own detector" if not prom else "first alert"
        st.append(_stage("alert_received", "Alert received by TRACE", first.detected_at, "recorded", "alert record", f"{first.service}: {first.metric}, {how}"))
    else:
        st.append(_stage("alert_received", "Alert received by TRACE", None, "not_recorded", "alert record"))

    # 5. incident created
    st.append(_stage("incident_created", "Incident created", inc.created_at, "recorded" if inc.created_at else "not_recorded", "incident record",
                     inc.id if inc.created_at else "Opened before TRACE stored the creation time."))

    # 6. evidence
    ev_note = "" if inc.evidence_started_at else "Not collected yet."
    st.append(_stage("evidence_started", "Evidence collection started", inc.evidence_started_at, "recorded" if inc.evidence_started_at else "not_recorded", "evidence engine", ev_note))
    st.append(_stage("evidence_completed", "Evidence collection completed", inc.evidence_completed_at, "recorded" if inc.evidence_completed_at else "not_recorded", "evidence engine", ev_note))

    # 7. Gemini
    rounds = list(db.scalars(select(InvestigationRound).where(InvestigationRound.incident_id == inc.id).order_by(InvestigationRound.round)))
    real = [r for r in rounds if r.status != "ai_unavailable" or r.http_statuses]
    if real:
        g0, gl = real[0], real[-1]
        st.append(_stage("gemini_started", "Gemini investigation started", g0.started_at, "recorded", "investigation round", f"round {g0.round}, model {g0.model or 'n/a'}"))
        done = _utc(gl.started_at) + timedelta(milliseconds=gl.duration_ms) if gl.status == "completed" else None
        st.append(_stage("gemini_completed", "Gemini investigation completed", done, "computed" if done else "failed", "investigation round",
                         (f"round {gl.round} started + {gl.duration_ms} ms measured call time" if done else (gl.error or gl.status))))
    elif rounds:
        why = rounds[-1].error or "AI unavailable"
        st.append(_stage("gemini_started", "Gemini investigation started", None, "blocked", "investigation round", f"BLOCKED: {why}"))
        st.append(_stage("gemini_completed", "Gemini investigation completed", None, "blocked", "investigation round", "Nothing was sent to Gemini."))
    else:
        st.append(_stage("gemini_started", "Gemini investigation started", None, "not_started", "investigation round", "Not started. An engineer chooses the evidence to send."))
        st.append(_stage("gemini_completed", "Gemini investigation completed", None, "not_started", "investigation round"))

    # 8. recovery. TRACE does not execute fixes: an engineer applies the approved action (or an experiment rolls back); TRACE verifies.
    if exp and exp.ended_at:
        st.append(_stage("fault_removed", "Fault removed / recovery action", exp.ended_at, "recorded", f"experiment {exp.id} rollback", f"rollback {exp.rollback_status}"))
    else:
        st.append(_stage("fault_removed", "Fault removed / recovery action", None, "not_recorded", "none",
                         "TRACE does not run fixes itself: an engineer applies the approved action, then recovery is verified from telemetry." if not exp else "Experiment still running."))
    checks = list(db.scalars(select(RecoveryCheck).where(RecoveryCheck.incident_id == inc.id).order_by(RecoveryCheck.checked_at)))
    st.append(_stage("recovery_started", "Recovery verification started", checks[0].checked_at if checks else None,
                     "recorded" if checks else "not_started", "recovery check", f"{len(checks)} checks so far" if checks else "Verification has not started."))
    verified = checks[-1].checked_at if checks and inc.recovery_status == "recovered" else None
    st.append(_stage("recovery_verified", "Recovery verified", verified, "recorded" if verified else "not_started", "recovery check",
                     "Confirmed healthy against the normal range." if verified else "Not verified yet."))

    # durations: from the previous stage that has a time, and from the fault (or, with no fault, from the first abnormal sample)
    anchor = next((x["at"] for x in st if x["id"] in ("fault_injected", "first_abnormal") and x["at"]), None)
    prev = None
    for x in st:
        x["since_previous_s"] = x["since_start_s"] = None
        if x["at"]:
            if prev is not None and x["at"] >= prev:      # a stage that happened before the one listed above it has no meaningful gap
                x["since_previous_s"] = round((x["at"] - prev).total_seconds(), 1)
            if anchor is not None:
                x["since_start_s"] = round((x["at"] - anchor).total_seconds(), 1)
            prev = x["at"]
    return {"incident_id": inc.id, "stages": st, "anchor": "fault_injected" if exp else "first_abnormal" if anchor else None,
            "intervals": {**(prometheus_intervals(s) or {}), "worker_alert_poll_s": s.alert_poll_interval_s, "worker_poll_s": s.poll_interval_s, "rate_window_s": 60},
            "generated_at": now}
