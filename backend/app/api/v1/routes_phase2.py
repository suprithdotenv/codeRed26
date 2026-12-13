"""Phase 2 endpoints: real telemetry, evidence, investigation, verification, human decisions, recovery.
Phase 1 routes in routes.py are unchanged except where noted there."""
from __future__ import annotations

import time
from datetime import datetime, timedelta, timezone
from typing import Literal

import httpx
from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.config import Settings, get_settings
from app.db.models import (Alert, ClaimVerification, EngineerDecision, EvidenceRecord, Incident, InvestigationRound,
                           Remediation, RemediationExecution, RecoveryCheck, utcnow)
from app.db.session import SessionLocal, get_db
from app.schemas.common import SourceState
from app.services import chaos
from app.services import detection as det
from app.services import evidence as E
from app.services import gemini as G
from app.services import investigation as inv_svc
from app.services import recovery as rec
from app.services import remediation_exec as rx
from app.services import verification as V
from app.services.prom import CATALOG, query_range, service_series
from app.services.redaction import redact
from app.services.topology import Topology, get_topology

from app.services.events import publish as events_publish

router = APIRouter(prefix="/api/v1")
_cache: dict[str, tuple[float, object]] = {}


def _cached(key: str, ttl: float, fn):
    hit = _cache.get(key)
    if hit and time.monotonic() - hit[0] < ttl:
        return hit[1]
    val = fn()
    _cache[key] = (time.monotonic(), val)
    return val


def _inc(db: Session, incident_id: str) -> Incident:
    inc = db.get(Incident, incident_id)
    if inc is None:
        raise HTTPException(404, "incident not found")
    return inc


# ------------------------------------------------------------------ AI status
@router.get("/ai/status")
def ai_status(s: Settings = Depends(get_settings)):
    ok, why = G.available(s)
    return {"available": ok, "detail": why if not ok else "configured", "model": s.gemini_model if ok else None,
            "max_rounds": s.max_investigation_rounds, "token_budget": s.token_budget,
            "note": None if ok else "Evidence retrieval, verification and the deterministic summary still work; no hypotheses are generated."}


# ------------------------------------------------------------------ monitoring
def _series_view(s: Settings, metric: str, service: str, minutes: int) -> dict:
    m = CATALOG[metric]
    end = datetime.now(timezone.utc)
    res = service_series(s, metric, service, end - timedelta(minutes=minutes), end, s.poll_interval_s)
    base = {"service": service, "metric": metric, "label": m.label, "unit": m.unit, "state": res.state.value, "reason": None if res.state == SourceState.OK else res.detail,
            "query": m.promql, "source": m.source, "points": [], "band": None, "ewma": [], "signal": None}
    if res.state != SourceState.OK:
        return base
    pts = res.series[service]
    vals = [v for _, v in pts]
    tr = vals[:-det.CONFIRM_CHECKS] if len(vals) > det.CONFIRM_CHECKS else vals
    b = det.compute_baseline(tr, m.scale_floor)
    smooth = det.ewma(vals, seed=b.median if b else None) if vals else []
    rps = None
    if m.rate_based:
        tp = service_series(s, "throughput", service, end - timedelta(minutes=5), end, s.poll_interval_s)
        rps = tp.series[service][-1][1] if tp.state == SourceState.OK else None
    sig = det.evaluate_metric(m, vals, rps)
    base.update(points=[{"t": t, "v": v} for t, v in pts], ewma=[{"t": t, "v": e} for (t, _), e in zip(pts, smooth)],
                band={"low": b.band[0], "high": b.band[1], "median": b.median, "samples": b.n} if b else None, signal=sig.as_dict())
    return base


@router.get("/monitoring/series")
def monitoring_series(service: str, metric: str, minutes: int = Query(60, ge=10, le=120), s: Settings = Depends(get_settings),
                      topo: Topology = Depends(get_topology)):
    if service not in topo:
        raise HTTPException(422, "unknown service")
    if metric not in CATALOG:
        raise HTTPException(422, f"unknown metric; one of {list(CATALOG)}")
    return _series_view(s, metric, service, minutes)


@router.get("/monitoring/overview")
def monitoring_overview(s: Settings = Depends(get_settings), topo: Topology = Depends(get_topology)):
    """Latest value + detection status for every service/metric. 'learning' = not enough history yet (never 'healthy')."""
    def build():
        end = datetime.now(timezone.utc)
        rows, probs = {}, []
        for name, m in CATALOG.items():
            r = query_range(s, m.promql, end - timedelta(minutes=60), end, s.poll_interval_s)
            if r.state == SourceState.ERROR:
                probs.append(f"{name}: {r.detail}")
            rows[name] = r
        out = []
        for svc, d in topo.services.items():
            cells = {}
            rps = (rows["throughput"].series.get(svc) or [(None, None)])[-1][1] if rows["throughput"].series else None
            for name, m in CATALOG.items():
                r = rows[name]
                pts = r.series.get(svc)
                if r.state == SourceState.ERROR:
                    cells[name] = {"state": "ERROR", "status": "unknown", "value": None}
                elif not pts:
                    cells[name] = {"state": "EMPTY", "status": "no_data", "value": None}
                else:
                    sg = det.evaluate_metric(m, [v for _, v in pts], rps)
                    rl = [x for x in det.evaluate_rules(svc, {name: pts[-1][1], "throughput": rps if rps is not None else 1.0}, None) if x.metric == name]
                    cells[name] = {"state": "OK", "status": "rule" if rl else sg.status, "value": pts[-1][1], "z": sg.z, "detail": rl[0].detail if rl else sg.detail}
            out.append({"service": svc, "label": d.label, "kind": d.kind, "metrics": cells,
                        "traced": bool(rows["throughput"].series.get(svc))})
        return {"generated_at": end, "problems": probs, "metrics": {k: {"label": v.label, "unit": v.unit} for k, v in CATALOG.items()}, "services": out}
    return _cached("mon_overview", 10, build)


# ------------------------------------------------------------------ topology verification (edges seen in real traces)
@router.get("/topology/edges")
def topology_edges(s: Settings = Depends(get_settings), topo: Topology = Depends(get_topology)):
    try:
        now_us = int(time.time() * 1000)
        r = httpx.get(s.jaeger_url.rstrip("/") + "/api/dependencies", params={"endTs": now_us, "lookback": 3_600_000}, timeout=8)
        r.raise_for_status()
        data = r.json().get("data") or []
        svcs = httpx.get(s.jaeger_url.rstrip("/") + "/api/services", timeout=8).json().get("data") or []
    except (httpx.HTTPError, ValueError) as e:
        return {"state": "ERROR", "detail": f"Jaeger unavailable ({type(e).__name__})", "edges": [], "traced_services": []}
    seen = {(d["parent"], d["child"]): d["callCount"] for d in data}
    edges = []
    for a, b in topo.edges:
        n = seen.get((a, b), 0)
        why = None
        if n == 0:
            miss = [x for x in (a, b) if x not in svcs]
            why = f"no spans from {', '.join(miss)} (not instrumented in this image version)" if miss else \
                "both services emit spans but no parent-child link was observed (context not propagated)"
        edges.append({"source": a, "target": b, "observed": n > 0, "call_count": n, "reason_unobserved": why})
    undeclared = [{"source": a, "target": b, "call_count": n} for (a, b), n in seen.items() if (a, b) not in set(topo.edges)]
    return {"state": "OK" if data else "EMPTY", "detail": f"{sum(1 for e in edges if e['observed'])}/{len(edges)} declared edges observed in the last hour of traces",
            "edges": edges, "undeclared_observed": undeclared, "traced_services": sorted(svcs)}


# ------------------------------------------------------------------ investigation
def _run_investigation(incident_id: str, sources: set[str] | None = None):
    db = SessionLocal()
    try:
        inc = db.get(Incident, incident_id)
        inv_svc.investigate(db, get_settings(), inc, get_topology(), sources=sources, step=True)
    finally:
        db.close()


class InvestigateBody(BaseModel):
    """Which telemetry systems the engineer chose to send to Gemini. Omit the body for every source (the original behaviour)."""
    sources: list[str] | None = Field(default=None, max_length=4)


@router.post("/incidents/{incident_id}/investigate", status_code=202)
def start_investigation(incident_id: str, bg: BackgroundTasks, body: InvestigateBody | None = None, db: Session = Depends(get_db)):
    inc = _inc(db, incident_id)
    chosen: set[str] | None = None
    if body is not None and body.sources is not None:
        bad = [x for x in body.sources if x not in inv_svc.ALLOWED_SOURCES]
        if bad or not body.sources:
            raise HTTPException(422, "sources must be a non-empty list of: " + ", ".join(sorted(inv_svc.ALLOWED_SOURCES)) + (f" (unknown: {', '.join(bad)})" if bad else ""))
        chosen = set(body.sources)
        have = {r for (r,) in db.execute(select(EvidenceRecord.source).where(EvidenceRecord.incident_id == incident_id).distinct())}
        if not (chosen & have):
            raise HTTPException(409, "No evidence is stored for the selected sources, so there is nothing real to send. Collect evidence first, or choose a source that has records.")
    if inv_svc.has_blocking_round(db, incident_id):
        raise HTTPException(409, "an investigation already exists for this incident")
    if inc.status == "investigating":
        raise HTTPException(409, "investigation already running")
    inc.status = "investigating"
    db.commit()
    bg.add_task(_run_investigation, incident_id, chosen)
    return {"incident_id": incident_id, "status": "started", "sources": sorted(chosen) if chosen else "all"}


def _run_follow_up(incident_id: str, retry: bool = False, engineer_turn: bool = False, message_id: int | None = None):
    db = SessionLocal()
    try:
        inc = db.get(Incident, incident_id)
        try:
            inv_svc.continue_investigation(db, get_settings(), inc, get_topology(), retry=retry, engineer_turn=engineer_turn, message_id=message_id)
        except inv_svc.FollowUpError:
            pass
        except Exception:                      # never leave the incident stuck in "investigating"
            inc = db.get(Incident, incident_id)
            inc.status = "awaiting_review"
            db.commit()
            raise
    finally:
        db.close()


@router.get("/incidents/{incident_id}/investigation/follow-up")
def follow_up_view(incident_id: str, db: Session = Depends(get_db), s: Settings = Depends(get_settings)):
    """What Gemini asked for after its latest round, whether the engineer may fetch it, and how many rounds remain."""
    _inc(db, incident_id)
    return {"incident_id": incident_id, **inv_svc.follow_up_state(db, s, incident_id)}


@router.post("/incidents/{incident_id}/investigation/follow-up", status_code=202)
def run_follow_up(incident_id: str, bg: BackgroundTasks, db: Session = Depends(get_db), s: Settings = Depends(get_settings)):
    """Engineer action: fetch the evidence Gemini asked for and continue. Validated and bounded by the backend (max rounds, allowed sources/services)."""
    inc = _inc(db, incident_id)
    if inc.status == "investigating":
        raise HTTPException(409, "an investigation step is already running")
    st = inv_svc.follow_up_state(db, s, incident_id)
    retry = bool(st["can_retry"]) and not st["can_continue"]
    if not st["can_continue"] and not retry:
        raise HTTPException(409, st["blocked_reason"] or "there is nothing to fetch")
    inc.status = "investigating"
    db.commit()
    bg.add_task(_run_follow_up, incident_id, retry)
    return {"incident_id": incident_id, "status": "started", "next_round": st["rounds_used"] + 1, "max_rounds": st["max_rounds"]}


class EngineerRequest(BaseModel):
    source: Literal["prometheus", "loki", "jaeger", "kubernetes"]
    service: str = Field(max_length=60)
    reason: str = Field(min_length=10, max_length=300)
    metric: str | None = Field(default=None, max_length=40)
    contains: str | None = Field(default=None, max_length=60)
    errors_only: bool | None = None


class EngineerRequestBody(BaseModel):
    requests: list[EngineerRequest] = Field(min_length=1, max_length=4)


@router.post("/incidents/{incident_id}/investigation/request-evidence", status_code=202)
def request_more_evidence(incident_id: str, body: EngineerRequestBody, bg: BackgroundTasks, db: Session = Depends(get_db),
                          s: Settings = Depends(get_settings), topo: Topology = Depends(get_topology)):
    """Engineer action: ask for telemetry Gemini did not request, then continue the investigation with it. Same validation as Gemini's requests."""
    inc = _inc(db, incident_id)
    if inc.status == "investigating":
        raise HTTPException(409, "an investigation step is already running")
    try:
        res = inv_svc.add_engineer_requests(db, s, inc, topo, [r.model_dump(exclude_none=True) for r in body.requests])
    except inv_svc.FollowUpError as e:
        raise HTTPException(409, str(e)) from e
    inc.status = "investigating"
    db.commit()
    bg.add_task(_run_follow_up, incident_id, False)
    return {"incident_id": incident_id, "status": "started", "accepted": res["accepted"], "refused": res["refused"]}


class MessageBody(BaseModel):
    kind: Literal["context", "question"]
    text: str = Field(min_length=3, max_length=1000)
    actor: str = Field(default="engineer", max_length=80)


@router.post("/incidents/{incident_id}/investigation/messages", status_code=202)
def post_engineer_message(incident_id: str, body: MessageBody, bg: BackgroundTasks, db: Session = Depends(get_db), s: Settings = Depends(get_settings)):
    """The engineer adds context for Gemini, or asks it a question. Context is stored and goes with the next round. A question starts the next
    round now (a real Gemini call, counted against the round limit). Neither is evidence, and neither fetches telemetry."""
    inc = _inc(db, incident_id)
    if inc.status == "investigating":
        raise HTTPException(409, "an investigation round is running; wait for it to finish")
    try:
        m = inv_svc.add_engineer_message(db, s, inc, body.kind, body.text, body.actor)
    except inv_svc.FollowUpError as e:
        raise HTTPException(409, str(e)) from e
    if body.kind == "question":
        inc.status = "investigating"
        db.commit()
        bg.add_task(_run_follow_up, incident_id, False, True, m.id)
    return {"incident_id": incident_id, "id": m.id, "kind": m.kind, "started_round": body.kind == "question"}


class HoldBody(BaseModel):
    action: Literal["defer", "stop", "resume"]
    actor: str = Field(default="engineer", max_length=80)
    note: str | None = Field(default=None, max_length=500)


@router.post("/incidents/{incident_id}/investigation/hold")
def investigation_hold(incident_id: str, body: HoldBody, db: Session = Depends(get_db)):
    """Engineer controls: defer (pause, resumable), stop (end the investigation), resume. Nothing is deleted; every earlier round stays."""
    inc = _inc(db, incident_id)
    if inc.status == "investigating":
        raise HTTPException(409, "a step is running; wait for it to finish")
    if body.action == "resume":
        if not inc.investigation_hold:
            raise HTTPException(409, "the investigation is not on hold")
        inc.investigation_hold = None
    else:
        inc.investigation_hold = "deferred" if body.action == "defer" else "stopped"
    db.add(EngineerDecision(incident_id=incident_id, kind="investigation", decision=body.action, note=redact(body.note or "") or None, actor=body.actor))
    inc.last_updated_at = utcnow()
    db.commit()
    return {"incident_id": incident_id, "investigation_hold": inc.investigation_hold}


# ------------------------------------------------------------------ engineer incident workflow
class ActorBody(BaseModel):
    actor: str = Field(default="engineer", max_length=80)
    note: str | None = Field(default=None, max_length=1000)


class AssignBody(BaseModel):
    assignee: str | None = Field(default=None, max_length=80)
    actor: str = Field(default="engineer", max_length=80)


def _wf(db: Session, inc: Incident, decision: str, actor: str, note: str | None = None) -> dict:
    db.add(EngineerDecision(incident_id=inc.id, kind="incident", decision=decision, note=redact(note or "") or None, actor=actor))
    inc.last_updated_at = utcnow()
    db.commit()
    return {"incident_id": inc.id, "status": inc.status, "acknowledged_by": inc.acknowledged_by, "assignee": inc.assignee, "resolution_note": inc.resolution_note}


@router.post("/incidents/{incident_id}/acknowledge")
def acknowledge(incident_id: str, body: ActorBody, db: Session = Depends(get_db)):
    inc = _inc(db, incident_id)
    if inc.status in ("resolved", "rejected"):
        raise HTTPException(409, f"the incident is {inc.status}; reopen it first")
    if inc.acknowledged_at is None:
        inc.acknowledged_at, inc.acknowledged_by = utcnow(), body.actor
    return _wf(db, inc, "acknowledge", body.actor, body.note)


@router.post("/incidents/{incident_id}/dismiss")
def dismiss(incident_id: str, body: ActorBody, db: Session = Depends(get_db)):
    """Removes the incident's card from the Overview alert area, and acknowledges it. It changes nothing else: services stay as their telemetry shows,
    the incident stays open and listed, and nothing is resolved or recovered by it."""
    inc = _inc(db, incident_id)
    if inc.acknowledged_at is None:
        inc.acknowledged_at, inc.acknowledged_by = utcnow(), body.actor
    if inc.dismissed_at is None:
        inc.dismissed_at, inc.dismissed_by = utcnow(), body.actor
        events_publish("incident.dismissed", incident_id=inc.id, service_id=inc.service)
    return _wf(db, inc, "dismiss", body.actor, body.note)


@router.post("/incidents/{incident_id}/assign")
def assign(incident_id: str, body: AssignBody, db: Session = Depends(get_db)):
    inc = _inc(db, incident_id)
    inc.assignee = (body.assignee or "").strip() or None
    return _wf(db, inc, "assign" if inc.assignee else "unassign", body.actor, inc.assignee)


@router.post("/incidents/{incident_id}/resolve")
def resolve(incident_id: str, body: ActorBody, db: Session = Depends(get_db)):
    """The engineer closes the incident. TRACE never does this on its own. A written reason is required and kept."""
    inc = _inc(db, incident_id)
    if inc.status in ("resolved", "rejected"):
        raise HTTPException(409, f"the incident is already {inc.status}")
    if inc.status == "investigating":
        raise HTTPException(409, "an investigation step is running; wait for it to finish")
    if len((body.note or "").strip()) < 5:
        raise HTTPException(422, "a short resolution note (at least 5 characters) is required")
    inc.status, inc.resolution_note = "resolved", redact(body.note.strip())
    return _wf(db, inc, "resolve", body.actor, body.note)


@router.post("/incidents/{incident_id}/reopen")
def reopen(incident_id: str, body: ActorBody, db: Session = Depends(get_db)):
    inc = _inc(db, incident_id)
    if inc.status not in ("resolved", "rejected"):
        raise HTTPException(409, "only a resolved or rejected incident can be reopened")
    inc.status, inc.resolution_note = "open", None
    return _wf(db, inc, "reopen", body.actor, body.note)


@router.post("/incidents/{incident_id}/evidence/refresh", status_code=200)
def collect_evidence_only(incident_id: str, db: Session = Depends(get_db), s: Settings = Depends(get_settings), topo: Topology = Depends(get_topology)):
    """Gather evidence for the incident as it is now, without calling Gemini (read-only queries). Incremental: records that are
    already stored are skipped, existing evidence IDs never change, and new records receive the next IDs. Safe to repeat."""
    inc = _inc(db, incident_id)
    before = int(db.scalar(select(func.count()).select_from(EvidenceRecord).where(EvidenceRecord.incident_id == incident_id)) or 0)
    try:
        ctx, rows = E.collect_initial(db, s, inc, topo, force=True, wait=False)
    except E.CollectionBusy as e:
        raise HTTPException(409, "evidence is already being collected for this incident; try again in a moment") from e
    return {"incident_id": incident_id, "added": len(rows), "records": len(rows), "total": before + len(rows),
            "new_ids": [r.evidence_id for r in rows], "quality": E.quality(db, incident_id), "window": [ctx.start, ctx.end]}


def _ev_out(r: EvidenceRecord) -> dict:
    return {"evidence_id": r.evidence_id, "round": r.round, "source": r.source, "kind": r.kind, "source_record_id": r.source_record_id,
            "service": r.service, "environment": r.environment, "timestamp": r.timestamp, "content": redact(r.content), "value": r.value,
            "unit": r.unit, "metric": r.metric, "trace_id": r.trace_id, "source_ref": r.source_ref, "query": r.query, "relevance": r.relevance, "meta": r.meta}


@router.get("/incidents/{incident_id}/evidence")
def incident_evidence(incident_id: str, db: Session = Depends(get_db)):
    _inc(db, incident_id)
    rows = list(db.scalars(select(EvidenceRecord).where(EvidenceRecord.incident_id == incident_id).order_by(EvidenceRecord.evidence_id)))
    from app.db.models import SourceResultRow
    srcs = list(db.scalars(select(SourceResultRow).where(SourceResultRow.incident_id == incident_id).order_by(SourceResultRow.id)))
    fresh = E.freshness(db, _inc(db, incident_id))
    return {"incident_id": incident_id, "evidence": [_ev_out(r) for r in rows], "quality": E.quality(db, incident_id), "gaps": E.gaps(db, incident_id),
            "collected_at": fresh["collected_at"], "latest_alert_at": fresh["latest_alert_at"], "stale": fresh["stale"],
            "retrievals": [{"round": x.round, "source": x.source, "label": x.label, "state": x.state, "detail": x.detail, "records": x.record_count,
                            "window_start": x.window_start, "window_end": x.window_end, "query": x.query} for x in srcs]}


@router.get("/incidents/{incident_id}/timeline")
def incident_timeline(incident_id: str, db: Session = Depends(get_db)):
    """One UTC timeline: anomalies, evidence, decisions (PDF §8.2). Sorted by time; relevance is shown, not hidden."""
    inc = _inc(db, incident_id)
    items = [{"at": a.detected_at, "kind": "anomaly", "source": "trace", "service": a.service, "title": f"{a.trigger.replace('_', ' ')} alert: {a.metric}",
              "content": a.description or "", "relevance": 1.0, "evidence_id": None, "source_ref": None} for a in inc.alerts]
    items.append({"at": inc.first_detected_at, "kind": "incident", "source": "trace", "service": inc.service, "title": f"{inc.id} opened", "content": inc.title,
                  "relevance": 1.0, "evidence_id": None, "source_ref": None})
    for r in db.scalars(select(EvidenceRecord).where(EvidenceRecord.incident_id == incident_id)):
        items.append({"at": r.timestamp, "kind": r.kind, "source": r.source, "service": r.service, "title": f"{r.source}: {r.kind.replace('_', ' ')}",
                      "content": redact(r.content), "relevance": r.relevance, "evidence_id": r.evidence_id, "source_ref": r.source_ref})
    for d in db.scalars(select(EngineerDecision).where(EngineerDecision.incident_id == incident_id)):
        items.append({"at": d.created_at, "kind": "decision", "source": "engineer", "service": None, "title": f"engineer: {d.decision} ({d.kind})",
                      "content": d.note or "", "relevance": 1.0, "evidence_id": None, "source_ref": None})
    items.sort(key=lambda x: x["at"])
    return {"incident_id": incident_id, "items": items, "timezone": "UTC"}


@router.get("/incidents/{incident_id}/lifecycle")
def incident_lifecycle(incident_id: str, db: Session = Depends(get_db), s: Settings = Depends(get_settings)):
    """When each stage from fault to verified recovery happened. Recorded or computed from real data; never estimated."""
    from app.services import lifecycle
    inc = _inc(db, incident_id)
    return lifecycle.build(db, s, inc)


@router.get("/incidents/{incident_id}/investigation")
def investigation_view(incident_id: str, db: Session = Depends(get_db), s: Settings = Depends(get_settings)):
    inc = _inc(db, incident_id)
    rounds = list(db.scalars(select(InvestigationRound).where(InvestigationRound.incident_id == incident_id).order_by(InvestigationRound.round)))
    claims = list(db.scalars(select(ClaimVerification).where(ClaimVerification.incident_id == incident_id).order_by(ClaimVerification.id)))
    last_ok = next((r for r in reversed(rounds) if r.hypotheses), None)
    in_tok = sum(r.input_tokens or 0 for r in rounds)
    out_tok = sum(r.output_tokens or 0 for r in rounds)
    if not rounds:
        status = "running" if inc.status == "investigating" else "not_started"
    elif last_ok is None:
        status = "unavailable"
    else:
        status = "completed"
    results = [{"hypothesis_rank": c.hypothesis_rank, "claim_type": c.claim_type, "outcome": c.outcome, "checks": c.checks} for c in claims]
    return {
        "incident_id": incident_id, "status": status, "in_progress": inc.status == "investigating", "ai": {"available": G.available(s)[0], "detail": G.available(s)[1]},
        "hypotheses": last_ok.hypotheses if last_ok else [], "uncertainties": last_ok.uncertainties if last_ok else [],
        "rounds": [{"round": r.round, "status": r.status, "model": r.model, "duration_ms": r.duration_ms, "context_chars": r.context_chars,
                    "input_tokens": r.input_tokens, "output_tokens": r.output_tokens, "retries": r.retries, "http_statuses": r.http_statuses,
                    "error": r.error, "evidence_requests": r.evidence_requests, "reasoning_status": r.reasoning_status,
                    "sources": r.sources, "evidence_sent": r.evidence_sent,
                    "hypotheses": r.hypotheses, "started_at": r.started_at,
                    "engineer_answer": r.engineer_answer, "trigger_message_id": r.trigger_message_id} for r in rounds],
        "claims": [{"id": c.id, "hypothesis_rank": c.hypothesis_rank, "type": c.claim_type, "text": c.text, "evidence_ids": c.evidence_ids,
                    "outcome": c.outcome, "checks": c.checks, "round": c.round} for c in claims],
        "verification_summary": V.support_rate([{"claim_type": x["claim_type"], "outcome": x["outcome"], "checks": x["checks"]} for x in results]) if results else None,
        "usage": {"input_tokens": in_tok, "output_tokens": out_tok, "cost_usd": G.cost_usd(s, in_tok, out_tok) if rounds else None,
                  "cost_note": None if G.cost_usd(s, in_tok, out_tok) is not None else "cost not computed: TRACE_GEMINI_PRICE_* not configured or no tokens used"},
        "basic_summary_note": "The deterministic summary on the incident is shown regardless of AI availability.",
    }


# ------------------------------------------------------------------ engineer decisions
class DiagnosisDecision(BaseModel):
    decision: Literal["confirm", "correct", "reject"]
    note: str | None = Field(default=None, max_length=1000)
    corrected_cause: str | None = Field(default=None, max_length=500)
    actor: str = Field(default="engineer", max_length=80)


@router.post("/incidents/{incident_id}/decision", status_code=201)
def diagnosis_decision(incident_id: str, body: DiagnosisDecision, db: Session = Depends(get_db)):
    inc = _inc(db, incident_id)
    if body.decision == "correct" and not (body.corrected_cause or "").strip():
        raise HTTPException(422, "a correction needs corrected_cause")
    db.add(EngineerDecision(incident_id=incident_id, kind="diagnosis", decision=body.decision, note=redact(body.note or "") or None,
                            corrected_cause=redact(body.corrected_cause or "") or None, actor=body.actor))
    inc.engineer_decision = body.decision
    inc.last_updated_at = utcnow()
    db.commit()
    return {"incident_id": incident_id, "engineer_decision": inc.engineer_decision}


@router.get("/incidents/{incident_id}/decisions")
def decisions(incident_id: str, db: Session = Depends(get_db)):
    _inc(db, incident_id)
    return [{"id": d.id, "kind": d.kind, "decision": d.decision, "note": d.note, "corrected_cause": d.corrected_cause, "actor": d.actor, "remediation_id": d.remediation_id, "created_at": d.created_at}
            for d in db.scalars(select(EngineerDecision).where(EngineerDecision.incident_id == incident_id).order_by(EngineerDecision.id))]


def _rem_out(r: Remediation) -> dict:
    return {"id": r.id, "action": r.action, "rationale": r.rationale, "supporting_evidence": r.supporting_evidence, "risks": r.risks,
            "expected_outcome": r.expected_outcome, "command": r.command, "dry_run": r.dry_run, "safety_verdict": r.safety_verdict,
            "safety_reasons": r.safety_reasons, "status": r.status, "source": r.source, "created_at": r.created_at,
            "executes_automatically": False}


@router.get("/incidents/{incident_id}/remediations")
def list_remediations(incident_id: str, db: Session = Depends(get_db)):
    _inc(db, incident_id)
    return [_rem_out(r) for r in db.scalars(select(Remediation).where(Remediation.incident_id == incident_id).order_by(Remediation.id))]


@router.post("/incidents/{incident_id}/remediations/suggest")
def suggest_remediation(incident_id: str, db: Session = Depends(get_db), s: Settings = Depends(get_settings), topo: Topology = Depends(get_topology)):
    """A rule-based suggestion from the incident's own alert, used when Gemini gave no usable recommendation. Adds nothing if one already exists."""
    inc = _inc(db, incident_id)
    r = inv_svc.ensure_recommendation(db, s, inc, topo)
    return {"created": r is not None, "remediation": _rem_out(r) if r else None}


class RemediationIn(BaseModel):
    action: str = Field(min_length=3, max_length=300)
    rationale: str = Field(default="", max_length=800)
    command: str = Field(min_length=1, max_length=300)
    expected_outcome: str = Field(default="", max_length=300)


@router.post("/incidents/{incident_id}/remediations", status_code=201)
def propose_manual(incident_id: str, body: RemediationIn, db: Session = Depends(get_db), s: Settings = Depends(get_settings),
                   topo: Topology = Depends(get_topology)):
    """An engineer-entered proposal goes through the SAME safety gate and dry run as a model proposal."""
    inc = _inc(db, incident_id)
    r = inv_svc.propose_remediation(db, s, inc, topo, action=body.action, rationale=body.rationale, command=body.command, risks=[],
                                    expected_outcome=body.expected_outcome, source="engineer", evidence=[])
    return _rem_out(r)


class RemediationDecision(BaseModel):
    decision: Literal["approve", "reject", "block", "defer", "more_evidence", "applied"]
    note: str | None = Field(default=None, max_length=1000)
    actor: str = Field(default="engineer", max_length=80)


@router.post("/incidents/{incident_id}/remediations/{rid}/decision")
def remediation_decision(incident_id: str, rid: int, body: RemediationDecision, db: Session = Depends(get_db)):
    inc = _inc(db, incident_id)
    r = db.get(Remediation, rid)
    if r is None or r.incident_id != incident_id:
        raise HTTPException(404, "remediation not found")
    if body.decision == "applied":
        # The engineer attests that they applied the approved change themselves. TRACE did not do it and cannot see it; recovery is still judged from telemetry.
        if r.status != "approved":
            raise HTTPException(409, "only an approved recommendation can be marked as applied")
        r.status = "applied"
        db.add(EngineerDecision(incident_id=incident_id, kind="remediation", decision="applied", note=redact(body.note or "") or None, actor=body.actor, remediation_id=r.id))
        inc.last_updated_at = utcnow()
        db.commit()
        return {**_rem_out(r), "note": "Recorded as applied by the engineer. TRACE did not run it; recovery is verified from live telemetry."}
    if r.status != "proposed":
        raise HTTPException(409, f"remediation is already {r.status}")
    if body.decision == "approve":
        if r.safety_verdict not in ("allowed", "advisory"):      # advisory = guidance with no command: nothing for the gate to check, and nothing TRACE can run
            raise HTTPException(422, "this command failed the safety gate (" + "; ".join(r.safety_reasons or ["see the safety checks"]) + "), so it cannot be approved")
        if inc.engineer_decision not in ("confirm", "correct"):
            raise HTTPException(409, "review the diagnosis first: confirm or correct it before approving a fix")
    if body.decision in ("reject", "block") and not (body.note or "").strip() and body.decision == "reject":
        pass                                  # a reason is encouraged in the UI, not required by the API
    # approve / reject / block close the recommendation; defer and more_evidence only RECORD the engineer's choice and leave it open
    r.status = {"approve": "approved", "reject": "rejected", "block": "blocked"}.get(body.decision, r.status)
    if body.decision == "approve":
        ok_, _chk, parsed_ = rx.parse(r, get_topology(), get_settings())
        r.approved_binding = rx.binding(r, parsed_) if ok_ else None   # what exactly was approved; execution refuses if this later differs
    db.add(EngineerDecision(incident_id=incident_id, kind="remediation", decision=body.decision, note=redact(body.note or "") or None, actor=body.actor, remediation_id=r.id))
    if body.decision == "approve":
        inc.recovery_status = "monitoring"
    inc.last_updated_at = utcnow()
    db.commit()
    return {**_rem_out(r), "note": "Approval is a record, not an action. Nothing has run. Either apply the command yourself, or (if execution is enabled on this server) use Execute as a separate step."}


# ------------------------------------------------------------------ execution of an approved remediation
class ExecuteBody(BaseModel):
    actor: str = "engineer"
    confirm: bool = False


def _exec_out(e: RemediationExecution) -> dict:
    return {"id": e.id, "incident_id": e.incident_id, "remediation_id": e.remediation_id, "status": e.status, "operation": e.operation, "preflight": e.preflight,
            "log": e.log, "snapshot": e.snapshot, "actor": e.actor, "started_at": e.started_at, "finished_at": e.finished_at,
            "reversible": rx.rollback_body(e.snapshot, e.operation) is not None if e.operation and e.snapshot else False}


@router.get("/incidents/{incident_id}/executions")
def executions(incident_id: str, db: Session = Depends(get_db), s: Settings = Depends(get_settings)):
    _inc(db, incident_id)
    rows = db.scalars(select(RemediationExecution).where(RemediationExecution.incident_id == incident_id).order_by(RemediationExecution.id)).all()
    live = None
    if rows and rows[-1].operation.get("service") and rows[-1].status in ("executed", "rolled_back"):
        live = rx.workload(chaos.get_kube(), rows[-1].operation["service"])
    return {"enabled": s.execution_enabled, "namespace": s.kubernetes_namespace, "items": [_exec_out(e) for e in rows], "workload": live,
            "note": "Execution applies only an engineer-approved, allowlisted change. It never declares recovery: that is judged from live telemetry."}


@router.post("/incidents/{incident_id}/remediations/{rid}/execute", status_code=200)
def execute_remediation(incident_id: str, rid: int, body: ExecuteBody, db: Session = Depends(get_db), s: Settings = Depends(get_settings)):
    inc = _inc(db, incident_id)
    r = db.get(Remediation, rid)
    if r is None or r.incident_id != incident_id:
        raise HTTPException(404, "remediation not found")
    if not body.confirm:
        raise HTTPException(422, "execution needs an explicit confirmation (confirm: true) as its own step after approval")
    if not s.execution_enabled:
        raise HTTPException(403, "execution is disabled on this server (TRACE_EXECUTION_ENABLED is not set); nothing was changed")
    try:
        ex = rx.execute(db, s, get_topology(), inc, r, body.actor, chaos.get_kube())
    except ValueError as e:
        raise HTTPException(409, str(e)) from e
    db.add(EngineerDecision(incident_id=incident_id, kind="remediation", decision="executed" if ex.status == "executed" else f"execution_{ex.status}",
                            note=f"execution #{ex.id}", actor=body.actor, remediation_id=r.id))
    db.commit()
    return _exec_out(ex)


@router.post("/incidents/{incident_id}/executions/{eid}/rollback")
def rollback_execution(incident_id: str, eid: int, body: ExecuteBody, db: Session = Depends(get_db), s: Settings = Depends(get_settings)):
    _inc(db, incident_id)
    ex = db.get(RemediationExecution, eid)
    if ex is None or ex.incident_id != incident_id:
        raise HTTPException(404, "execution not found")
    if not body.confirm:
        raise HTTPException(422, "rollback needs an explicit confirmation (confirm: true)")
    r = db.get(Remediation, ex.remediation_id)
    try:
        ex = rx.roll_back(db, s, get_topology(), ex, r, chaos.get_kube())
    except ValueError as e:
        raise HTTPException(409, str(e)) from e
    db.add(EngineerDecision(incident_id=incident_id, kind="remediation", decision="rolled_back" if ex.status == "rolled_back" else "rollback_failed", note=f"execution #{ex.id}", actor=body.actor, remediation_id=ex.remediation_id))
    db.commit()
    return _exec_out(ex)


# ------------------------------------------------------------------ recovery
@router.get("/incidents/{incident_id}/recovery")
def recovery_view(incident_id: str, db: Session = Depends(get_db), s: Settings = Depends(get_settings)):
    inc = _inc(db, incident_id)
    checks, marks = rec.history(db, incident_id)
    auto = rec.started_automatically(db, incident_id)
    return {"incident_id": incident_id, "recovery_status": inc.recovery_status,
            "required": s.recovery_required_checks if auto else rec.REQUIRED_HEALTHY_CHECKS, "started_automatically": auto,
            "events": [{"at": m.checked_at, "event": m.signals[0]["event"], "reason": m.signals[0].get("reason")} for m in marks],
            "history": [{"checked_at": c.checked_at, "healthy": bool(c.healthy), "consecutive_healthy": c.consecutive_healthy, "signals": c.signals} for c in checks],
            "latest": checks[-1].signals if checks else []}


@router.get("/incidents/lifecycle/preview")
def lifecycle_preview(db: Session = Depends(get_db), s: Settings = Depends(get_settings)):
    """READ-ONLY dry run: what the automatic lifecycle would do with each unresolved incident right now. Changes nothing."""
    return {"settings": {"enabled": s.auto_recovery_enabled, "quiet_s": s.auto_recovery_quiet_s, "required_checks": s.recovery_required_checks},
            "incidents": rec.lifecycle_preview(db, s)}


@router.post("/incidents/lifecycle/sweep")
def lifecycle_sweep(db: Session = Depends(get_db), s: Settings = Depends(get_settings)):
    """Called by the monitoring worker each poll: starts verification for quiet incidents and checks the ones being verified."""
    return rec.auto_sweep(db, s)


@router.post("/incidents/{incident_id}/recovery/start")
def recovery_start(incident_id: str, db: Session = Depends(get_db)):
    """Engineer says the fix has been applied: begin verifying from telemetry. No infrastructure call is made."""
    inc = _inc(db, incident_id)
    if inc.recovery_status != "recovered":
        inc.recovery_status = "monitoring"
        db.commit()
    return {"incident_id": incident_id, "recovery_status": inc.recovery_status}


@router.post("/incidents/{incident_id}/recovery/check")
def recovery_check(incident_id: str, db: Session = Depends(get_db), s: Settings = Depends(get_settings)):
    return rec.check_recovery(db, s, _inc(db, incident_id))


@router.get("/evaluations")
def evaluations():
    """Measured evaluation results written by evaluation/run_eval.py. Absent file => honest 'not run'."""
    import json
    from app.core.config import REPO_ROOT
    p = REPO_ROOT / "evaluation" / "results" / "latest.json"
    if not p.exists():
        return {"available": False, "reason": "No evaluation has been run yet (evaluation/run_eval.py). No figures are shown until measured."}
    return {"available": True, **json.loads(p.read_text())}
