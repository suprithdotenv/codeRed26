"""Evidence engine (PDF §7-§9): resolve the investigation context, retrieve ONLY what this incident needs from the
read-only sources, normalise into EvidenceRecord rows, align on one UTC timeline, rank, and record source states.
Raw telemetry stays in Prometheus/Loki/Jaeger/Kubernetes; the DB keeps redacted snippets + a locator for each."""
from __future__ import annotations

import json
import logging
import threading
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from pathlib import Path

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.schemas.common import SourceState
from app.db.models import EvidenceRecord, Incident, InvestigationRound, SourceResultRow, utcnow
from app.services import adapters as A
from app.services.topology import Topology

log = logging.getLogger("trace.evidence")
MAX_SCOPE_SERVICES = 8


@dataclass
class Context:
    """PDF §7.2 investigation context."""
    incident_id: str
    origin: str
    environment: str
    incident_time: datetime
    start: datetime
    end: datetime
    services: list[str]          # affected + related + the origin's dependencies, bounded
    alerting: list[str]


def resolve_context(inc: Incident, topo: Topology, widen_minutes: int = 0) -> Context:
    t0 = inc.first_detected_at
    pad = timedelta(minutes=5 + widen_minutes)
    now = datetime.now(timezone.utc)
    last_alert = max((a.detected_at for a in inc.alerts), default=t0)   # an incident that grew needs evidence up to its newest alert
    alerting = sorted({a.service for a in inc.alerts})
    scope = [inc.service] + [s for s in alerting if s != inc.service] + sorted(topo.callees(inc.service))
    scope = [s for i, s in enumerate(scope) if s not in scope[:i] and s in topo.services and topo.services[s].kind != "client"]
    return Context(inc.id, inc.service, inc.environment, t0, t0 - pad, min(now, max(t0, last_alert) + pad), scope[:MAX_SCOPE_SERVICES], alerting)


def _next_ev(db: Session, incident_id: str) -> int:
    """Highest EV-nnn already issued for this incident (0 if none). IDs are append-only: they are never reused or renumbered,
    because claims and the verifier refer to them."""
    top = 0
    for (eid,) in db.execute(select(EvidenceRecord.evidence_id).where(EvidenceRecord.incident_id == incident_id)):
        try:
            top = max(top, int(eid.split("-", 1)[1]))
        except (IndexError, ValueError):
            continue
    return top


def persist(db: Session, s: Settings, incident_id: str, rnd: int, env: str, outcomes: list[A.SourceOutcome]) -> list[EvidenceRecord]:
    existing = {(e.source, e.source_record_id) for e in db.scalars(select(EvidenceRecord).where(EvidenceRecord.incident_id == incident_id))}
    n = _next_ev(db, incident_id)
    added: list[EvidenceRecord] = []
    drafts = [(o, d) for o in outcomes for d in o.records]
    drafts.sort(key=lambda od: -od[1].relevance)
    for o, d in drafts:
        if len(added) >= s.max_evidence_per_round:
            break
        if (d.source, d.source_record_id) in existing:
            continue
        n += 1
        row = EvidenceRecord(
            incident_id=incident_id, evidence_id=f"EV-{n:03d}", round=rnd, source=d.source, kind=d.kind,
            source_record_id=d.source_record_id[:200], service=d.service, environment=env, timestamp=d.timestamp,
            content=d.content, value=d.value, unit=d.unit, metric=d.metric, trace_id=d.trace_id,
            source_ref=d.source_ref, query=d.query, relevance=d.relevance, meta=d.meta)
        db.add(row)
        existing.add((d.source, d.source_record_id))
        added.append(row)
    for o in outcomes:
        db.add(SourceResultRow(incident_id=incident_id, round=rnd, source=o.source, label=o.label, state=o.state.value,
                               detail=o.detail, query=o.query[:1500], window_start=o.start, window_end=o.end,
                               record_count=len(o.records), retrieved_at=utcnow()))
    db.commit()
    return added


class CollectionBusy(RuntimeError):
    """Another collection for this incident is already running."""


_locks: dict[str, threading.Lock] = {}
_locks_guard = threading.Lock()


def _lock_for(incident_id: str) -> threading.Lock:
    with _locks_guard:
        return _locks.setdefault(incident_id, threading.Lock())


def next_round(db: Session, incident_id: str) -> int:
    """0 for the very first collection, then one more than any round number used so far."""
    top = None
    for model in (EvidenceRecord, SourceResultRow, InvestigationRound):
        v = db.scalar(select(func.max(model.round)).where(model.incident_id == incident_id))
        if v is not None:
            top = v if top is None else max(top, v)
    return 0 if top is None else top + 1


def last_collected_at(db: Session, incident_id: str) -> datetime | None:
    return db.scalar(select(func.max(SourceResultRow.retrieved_at)).where(SourceResultRow.incident_id == incident_id))


def freshness(db: Session, inc: Incident) -> dict:
    """When evidence was last gathered and whether the incident has alerts newer than that."""
    collected = last_collected_at(db, inc.id)
    newest = max((a.detected_at for a in inc.alerts), default=None)
    return {"collected_at": collected, "latest_alert_at": newest,
            "stale": collected is None or (newest is not None and newest > collected)}


def fixture_name(s: Settings) -> str | None:
    if not s.evidence_fixture_file:
        return None
    return json.loads(Path(s.evidence_fixture_file).read_text()).get("name")


def fixture_outcomes(s: Settings, ctx: "Context", *, follow_up_source: str | None = None) -> list[A.SourceOutcome]:
    """Outcomes read from the simulated-scenario fixture. With follow_up_source, what the fixture says a request to that source returns; a source the
    fixture does not define answers ERROR ("not available in this scenario"), never invented data."""
    fx = json.loads(Path(s.evidence_fixture_file).read_text())
    blocks = fx.get("follow_up", {}) if follow_up_source else {b["source"]: b for b in fx["sources"]}
    if follow_up_source:
        b = blocks.get(follow_up_source)
        blocks = {follow_up_source: b} if b else {follow_up_source: {"source": follow_up_source, "state": "ERROR", "records": [],
                                                                     "detail": f"{follow_up_source} has no data in this simulated scenario (nothing was queried)"}}
    out = []
    for name, b in blocks.items():
        recs = [A.EvidenceDraft(name, r["kind"], r["id"], r.get("service"), ctx.end + timedelta(seconds=r.get("offset_s", 0)), r["content"],
                                f"fixture://{fx['name']}", "(simulated scenario)", value=r.get("value"), unit=r.get("unit"), metric=r.get("metric"),
                                relevance=r.get("relevance", 0.7), meta={"synthetic": True, "fixture": fx["name"]}) for r in b.get("records", [])]
        out.append(A.SourceOutcome(name, b.get("label", f"{name} (simulated)"), SourceState[b["state"]], b.get("detail", ""), "(simulated scenario)", ctx.start, ctx.end, recs))
    return out


def collect_initial(db: Session, s: Settings, inc: Incident, topo: Topology, *, force: bool = True, wait: bool = True,
                    sources: set[str] | None = None) -> tuple[Context, list[EvidenceRecord]]:
    """Collect evidence for the incident's CURRENT state: the first call gathers the initial set (round 0); later calls are
    incremental. Records already stored (same source + source record) are skipped, and existing evidence IDs never change.
    Every affected service is covered, and the time window reaches the newest alert.

    force=False respects evidence_min_interval_s (used by the automatic collector); wait=False raises CollectionBusy instead
    of waiting for a collection that is already running. `sources` limits which systems are queried (None = all four)."""
    want = lambda name: sources is None or name in sources   # noqa: E731
    lock = _lock_for(inc.id)
    if not lock.acquire(blocking=wait, timeout=90 if wait else -1):
        raise CollectionBusy(f"evidence for {inc.id} is already being collected")
    try:
        prev = last_collected_at(db, inc.id)
        if not force and prev is not None and (utcnow() - prev).total_seconds() < s.evidence_min_interval_s:
            return resolve_context(inc, topo), []
        rnd = next_round(db, inc.id)
        ctx = resolve_context(inc, topo)
        if inc.evidence_started_at is None:        # the lifecycle view reports the FIRST collection
            inc.evidence_started_at = utcnow()
            db.commit()
        if s.evidence_fixture_file:
            rows = persist(db, s, inc.id, rnd, ctx.environment, [o for o in fixture_outcomes(s, ctx) if want(o.source)])
            if inc.evidence_completed_at is None and sources is None:
                inc.evidence_completed_at = utcnow()
                db.commit()
            return ctx, rows
        affected = [x for x in ctx.services if x in set(ctx.alerting) | {ctx.origin}]
        jobs = [lambda: A.fetch_metrics(s, ctx.services, ctx.start, ctx.end, ctx.environment)] if want("prometheus") else []
        for svc in affected[:MAX_SCOPE_SERVICES] if want("loki") else []:
            jobs.append(lambda svc=svc: A.fetch_logs(s, svc, ctx.start, ctx.end, ctx.environment))
        for svc in affected[:5] if want("jaeger") else []:
            jobs.append(lambda svc=svc: A.fetch_traces(s, svc, ctx.start, ctx.end, ctx.environment, related=ctx.services))
        for svc in ctx.services if want("kubernetes") else []:
            jobs.append(lambda svc=svc: A.fetch_kubernetes(s, svc, ctx.start, ctx.end, ctx.environment))
        with ThreadPoolExecutor(max_workers=6) as ex:
            outcomes = list(ex.map(lambda j: j(), jobs))
        # error-trace pass for the origin: error traces matter more than the latest ones
        if want("jaeger"):
            outcomes.append(A.fetch_traces(s, ctx.origin, ctx.start, ctx.end, ctx.environment, related=ctx.services, errors_only=True, limit=5))
        rows = persist(db, s, inc.id, rnd, ctx.environment, outcomes)
        if inc.evidence_completed_at is None and sources is None:
            inc.evidence_completed_at = utcnow()
            db.commit()
        return ctx, rows
    finally:
        lock.release()


def auto_collect(incident_id: str) -> None:
    """Background hook: gather evidence when an incident opens and again when it grows. Never raises; a busy or recently
    collected incident is skipped (the next worker poll tries again)."""
    from app.core.config import get_settings
    from app.db.session import SessionLocal
    from app.services.incident_manager import ACTIVE
    from app.services.topology import get_topology
    s = get_settings()
    if not s.auto_collect_evidence:
        return
    db = SessionLocal()
    try:
        inc = db.get(Incident, incident_id)
        if inc is None or inc.status not in [a.value for a in ACTIVE] or not freshness(db, inc)["stale"]:
            return
        collect_initial(db, s, inc, get_topology(), force=False, wait=False)
    except CollectionBusy:
        pass
    except Exception:  # noqa: BLE001 - a background collector must never take the API down
        log.exception("automatic evidence collection failed", extra={"ctx": {"incident": incident_id}})
    finally:
        db.close()


def gaps(db: Session, incident_id: str) -> list[dict]:
    """PDF §9.3: sources that were empty, errored or sampled, with their time range."""
    rows = db.scalars(select(SourceResultRow).where(SourceResultRow.incident_id == incident_id).order_by(SourceResultRow.id))
    return [{"source": r.source, "label": r.label, "state": r.state, "detail": r.detail, "round": r.round,
             "window_start": r.window_start, "window_end": r.window_end}
            for r in rows if r.state != "OK"]


def quality(db: Session, incident_id: str) -> dict[str, str]:
    """Overall state per source: ERROR > SAMPLED > OK > EMPTY (EMPTY only when EVERY query returned nothing).
    Individual gaps are always listed separately by gaps(); nothing is hidden by this summary."""
    rank = {"EMPTY": 0, "OK": 1, "SAMPLED": 2, "ERROR": 3}
    out: dict[str, str] = {}
    for r in db.scalars(select(SourceResultRow).where(SourceResultRow.incident_id == incident_id)):
        if r.source not in out or rank[r.state] > rank[out[r.source]]:
            out[r.source] = r.state
    return out
