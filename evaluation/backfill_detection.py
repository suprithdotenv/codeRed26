"""One-off correction for experiments that ran BEFORE the controller observed alert counters (EXP-010..014).

For each experiment triggered by the verification suite it reads the monitoring worker's own log (`.run/worker.log`) and
records every `deduplicated` event (the detector re-firing an already-open alert) for the target or its direct callers
between injection and 60 s after rollback. Entries are marked source="worker-log". Nothing is invented: if the log has no
such event the experiment keeps "no alert". Newer experiments do not need this (observe_detections records them live).

    cd backend && .venv/bin/python ../evaluation/backfill_detection.py
"""
import json
import sys
from datetime import datetime, timedelta
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "backend"))
from sqlalchemy import select  # noqa: E402

from app.db.models import Alert, Experiment, Incident  # noqa: E402
from app.db.session import SessionLocal  # noqa: E402
from app.services import chaos  # noqa: E402

LOG = Path(__file__).resolve().parents[1] / ".run" / "worker.log"
events = []
EXCERPT = Path(__file__).resolve().parent / "worker_events_excerpt_2026-12-06.jsonl"
for src in (LOG, EXCERPT):  # the live log first; the labelled excerpt covers events from before the log was truncated
    if not src.exists():
        continue
    for line in src.read_text().splitlines():
        try:
            r = json.loads(line)
        except ValueError:
            continue
        if r.get("events"):
            events.append((datetime.fromisoformat(r["ts"]), r["events"]))

events.sort(key=lambda e: e[0])
db = SessionLocal()
for exp in db.scalars(select(Experiment).where(Experiment.triggered_by == "verification-suite").order_by(Experiment.id)).all():
    if not exp.started_at or not exp.ended_at or "dup_baseline" in (exp.original or {}):
        continue
    rel = chaos._relevant_services(exp.target)
    seen = dict((exp.detection or {}).get("observed") or {})
    lo, hi = exp.started_at, exp.ended_at + timedelta(seconds=60)
    for ts, evs in events:
        if not (lo <= ts <= hi):
            continue
        for svc, metric, action in evs:
            if action != "deduplicated" or svc not in rel:
                continue
            # the alert row that existed at the time of the event (a later row for the same service/metric is a different alert)
            a = db.scalars(select(Alert).where(Alert.service == svc, Alert.metric == metric, Alert.detected_at <= ts).order_by(Alert.detected_at.desc())).first()
            inc = db.get(Incident, a.incident_id) if a else None
            if not a or not inc or inc.source == "manual" or a.detected_at >= exp.started_at or str(a.id) in seen:
                continue
            seen[str(a.id)] = {"alert_id": a.id, "incident_id": inc.id, "service": svc, "metric": metric, "trigger": a.trigger,
                               "severity": a.severity, "first_detected_at": a.detected_at.isoformat(), "seen_at": ts.isoformat(),
                               "delay_s": round((ts - exp.started_at).total_seconds(), 1), "source": "worker-log"}  # first event wins (events are scanned in time order)
    exp.detection = {**(exp.detection or {}), "observed": seen}
    d = chaos.detection_summary(db, exp)
    d["frozen"] = True
    exp.detection, exp.incident_ids = d, d.get("incident_ids", [])
    head = exp.result.split("TRACE ")[0] if exp.result and "TRACE " in exp.result else (exp.result or "")
    exp.result = head + chaos.detection_text(d) + "."
    db.commit()
    print(exp.id, exp.scenario, exp.target, "->", chaos.detection_text(d))
