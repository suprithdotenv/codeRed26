"""Evidence package (Member 3, work division: "prepare structured evidence packages for the AI investigation engine").

The package is the ONE JSON object the investigation engine (Member 4, services/investigation.py) sends to Gemini each
round. It is built only from what the evidence engine already stored for the incident; nothing is fetched or invented here.

    incident            id, suspected origin service, severity, environment, first detection time
    anomalies           every alert, with its role in the dependency graph (origin / downstream_symptom / independent)
    related_services    the bounded investigation scope (evidence.resolve_context)
    window              the time window all evidence was taken from
    evidence            records, most relevant first, each with its EV-nnn id, time and a locator of the original record
    evidence_quality    per source: OK / EMPTY / ERROR / SAMPLED
    evidence_gaps       every source that was not OK, with the reason
    omitted_evidence    how many records were left out to fit the prompt budget (a gap is never hidden)

Two safety steps, in this order:
  1. redaction: every string passes through redaction.redact_obj (emails, card numbers, IPs, tokens are masked);
  2. size bound: while the JSON is longer than max_prompt_chars the least relevant record is dropped and counted.
Pure function of the database state: calling it twice gives the same package, so the read-only API can show exactly
what Gemini receives."""
from __future__ import annotations

import json

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.db.models import EvidenceRecord, Incident
from app.services import evidence as E
from app.services.incident_manager import alert_role
from app.services.prom import CATALOG
from app.services.redaction import redact_obj
from app.services.topology import Topology, get_topology

PACKAGE_VERSION = 2   # 1 = the original shape in investigation.py; 2 adds source_record_id, alert role and omitted_evidence
MAX_GAPS = 12
LOCATOR_CHARS = 120


def _ts(t) -> str:
    return t.strftime("%Y-%m-%dT%H:%M:%SZ")


def _evidence_item(r: EvidenceRecord) -> dict:
    return {"id": r.evidence_id, "source": r.source, "kind": r.kind, "service": r.service, "timestamp": _ts(r.timestamp),
            "content": r.content, "value": r.value, "unit": r.unit, "metric": r.metric, "trace_id": r.trace_id,
            # Locator of the original record inside its source (pod@timestamp for a log line, trace id, metric series...).
            # The full query URL stays in the evidence API; it is long and names internal endpoints, so it is not sent to the model.
            "source_record_id": (r.source_record_id or "")[:LOCATOR_CHARS]}


def _round_floats(obj, digits: int = 6):
    """Measurements carry 15-17 digit float noise (56.614583333333336). That is meaningless to the model, costs tokens, and is
    indistinguishable from a card number to the last-gate PAN probe, which would then refuse the whole prompt."""
    if isinstance(obj, float):
        return float(f"{obj:.{digits}g}")
    if isinstance(obj, list):
        return [_round_floats(x, digits) for x in obj]
    if isinstance(obj, dict):
        return {k: _round_floats(v, digits) for k, v in obj.items()}
    return obj


def build(db: Session, s: Settings, inc: Incident, ctx: E.Context, rnd: int, topo: Topology | None = None) -> dict:
    """Build the redacted, size-bounded package for investigation round `rnd` (1-based)."""
    topo = topo or get_topology()
    rows = list(db.scalars(select(EvidenceRecord).where(EvidenceRecord.incident_id == inc.id)))
    rows.sort(key=lambda r: (-r.relevance, r.timestamp))     # most relevant first, so trimming drops the least relevant
    pkg = {
        "package_version": PACKAGE_VERSION,
        "incident": {"id": inc.id, "service": inc.service, "severity": inc.severity, "environment": inc.environment,
                     "detected_at": _ts(inc.first_detected_at)},
        "anomalies": [{"service": a.service, "metric": a.metric, "current_value": a.current_value, "baseline": a.baseline,
                       "unit": a.unit, "trigger": a.trigger, "rule": a.rule, "at": _ts(a.detected_at),
                       "role": alert_role(topo, inc.service, a.service) if a.service in topo else "independent"}
                      for a in inc.alerts],
        "related_services": ctx.services,
        "dependency_hint": {"suspected_origin_is_structural_only": True},
        "window": {"start": _ts(ctx.start), "end": _ts(ctx.end)},
        "evidence": [_evidence_item(r) for r in rows],
        "evidence_quality": E.quality(db, inc.id),
        "evidence_gaps": [{"source": g["source"], "state": g["state"], "what": g["label"], "detail": g["detail"][:240]}
                          for g in E.gaps(db, inc.id)][:MAX_GAPS],
        "omitted_evidence": 0,
        "allowed_metrics": list(CATALOG),
        "investigation_round": rnd,
        "maximum_rounds": s.max_investigation_rounds,
    }
    pkg = redact_obj(pkg)
    while len(json.dumps(pkg, default=str)) > s.max_prompt_chars and pkg["evidence"]:
        pkg["evidence"].pop()
        pkg["omitted_evidence"] += 1
    return _round_floats(pkg)
