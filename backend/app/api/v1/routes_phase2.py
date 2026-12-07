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
                           Remediation, RecoveryCheck, utcnow)
from app.db.session import SessionLocal, get_db
from app.schemas.common import SourceState
from app.services import detection as det
from app.services import evidence as E
from app.services import gemini as G
from app.services import investigation as inv_svc
from app.services import recovery as rec
from app.services import verification as V
from app.services.prom import CATALOG, query_range, service_series
from app.services.redaction import redact
from app.services.topology import Topology, get_topology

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
def _run_investigation(incident_id: str):
    db = SessionLocal()
    try:
        inc = db.get(Incident, incident_id)
        inv_svc.investigate(db, get_settings(), inc, get_topology())
    finally:
        db.close()


@router.post("/incidents/{incident_id}/investigate", status_code=202)
def start_investigation(incident_id: str, bg: BackgroundTasks, db: Session = Depends(get_db)):
    inc = _inc(db, incident_id)
    if inv_svc.has_blocking_round(db, incident_id):
        raise HTTPException(409, "an investigation already exists for this incident")
    if inc.status == "investigating":
        raise HTTPException(409, "investigation already running")
    inc.status = "investigating"
    db.commit()
    bg.add_task(_run_investigation, incident_id)
    return {"incident_id": incident_id, "status": "started"}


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
        "incident_id": incident_id, "status": status, "ai": {"available": G.available(s)[0], "detail": G.available(s)[1]},
        "hypotheses": last_ok.hypotheses if last_ok else [], "uncertainties": last_ok.uncertainties if last_ok else [],
        "rounds": [{"round": r.round, "status": r.status, "model": r.model, "duration_ms": r.duration_ms, "context_chars": r.context_chars,
                    "input_tokens": r.input_tokens, "output_tokens": r.output_tokens, "retries": r.retries, "http_statuses": r.http_statuses,
                    "error": r.error, "evidence_requests": r.evidence_requests, "reasoning_status": r.reasoning_status,
                    "hypotheses": r.hypotheses, "started_at": r.started_at} for r in rounds],
        "claims": [{"id": c.id, "hypothesis_rank": c.hypothesis_rank, "type": c.claim_type, "text": c.text, "evidence_ids": c.evidence_ids,
                    "outcome": c.outcome, "checks": c.checks} for c in claims],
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
    return [{"id": d.id, "kind": d.kind, "decision": d.decision, "note": d.note, "corrected_cause": d.corrected_cause, "actor": d.actor, "created_at": d.created_at}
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
    decision: Literal["approve", "block"]
    note: str | None = Field(default=None, max_length=1000)
    actor: str = Field(default="engineer", max_length=80)


@router.post("/incidents/{incident_id}/remediations/{rid}/decision")
def remediation_decision(incident_id: str, rid: int, body: RemediationDecision, db: Session = Depends(get_db)):
    inc = _inc(db, incident_id)
    r = db.get(Remediation, rid)
    if r is None or r.incident_id != incident_id:
        raise HTTPException(404, "remediation not found")
    if r.status != "proposed":
        raise HTTPException(409, f"remediation is already {r.status}")
    if body.decision == "approve":
        if r.safety_verdict != "allowed":
            raise HTTPException(422, "a remediation that failed the safety gate cannot be approved")
        if inc.engineer_decision not in ("confirm", "correct"):
            raise HTTPException(409, "review the diagnosis first: confirm or correct it before approving a fix")
    r.status = "approved" if body.decision == "approve" else "blocked"
    db.add(EngineerDecision(incident_id=incident_id, kind="remediation", decision=body.decision, note=redact(body.note or "") or None, actor=body.actor))
    if body.decision == "approve":
        inc.recovery_status = "monitoring"
    inc.last_updated_at = utcnow()
    db.commit()
    return {**_rem_out(r), "note": "TRACE does not execute remediation. Apply the approved command yourself; recovery is then verified from live telemetry."}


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
