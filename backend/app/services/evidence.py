"""Evidence engine (PDF §7-§9): resolve the investigation context, retrieve ONLY what this incident needs from the
read-only sources, normalise into EvidenceRecord rows, align on one UTC timeline, rank, and record source states.
Raw telemetry stays in Prometheus/Loki/Jaeger/Kubernetes; the DB keeps redacted snippets + a locator for each."""
from __future__ import annotations

import logging
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.db.models import EvidenceRecord, Incident, SourceResultRow, utcnow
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
    alerting = sorted({a.service for a in inc.alerts})
    scope = [inc.service] + [s for s in alerting if s != inc.service] + sorted(topo.callees(inc.service))
    scope = [s for i, s in enumerate(scope) if s not in scope[:i] and s in topo.services and topo.services[s].kind != "client"]
    return Context(inc.id, inc.service, inc.environment, t0, t0 - pad, min(now, t0 + pad), scope[:MAX_SCOPE_SERVICES], alerting)


def _next_ev(db: Session, incident_id: str) -> int:
    n = db.scalar(select(func.count()).select_from(EvidenceRecord).where(EvidenceRecord.incident_id == incident_id))
    return int(n or 0)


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


def collect_initial(db: Session, s: Settings, inc: Incident, topo: Topology) -> tuple[Context, list[EvidenceRecord]]:
    ctx = resolve_context(inc, topo)
    jobs = [lambda: A.fetch_metrics(s, ctx.services, ctx.start, ctx.end, ctx.environment)]
    for svc in ctx.services[:5]:
        jobs.append(lambda svc=svc: A.fetch_logs(s, svc, ctx.start, ctx.end, ctx.environment))
    for svc in ctx.services[:3]:
        jobs.append(lambda svc=svc: A.fetch_traces(s, svc, ctx.start, ctx.end, ctx.environment, related=ctx.services))
    for svc in ctx.services:
        jobs.append(lambda svc=svc: A.fetch_kubernetes(s, svc, ctx.start, ctx.end, ctx.environment))
    with ThreadPoolExecutor(max_workers=6) as ex:
        outcomes = list(ex.map(lambda j: j(), jobs))
    # error-trace pass for the origin: error traces matter more than the latest ones
    outcomes.append(A.fetch_traces(s, ctx.origin, ctx.start, ctx.end, ctx.environment, related=ctx.services, errors_only=True, limit=5))
    rows = persist(db, s, inc.id, 0, ctx.environment, outcomes)
    return ctx, rows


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
