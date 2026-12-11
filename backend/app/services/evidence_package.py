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

PACKAGE_VERSION = 3   # 1 = the original shape in investigation.py; 2 adds source_record_id, alert role and omitted_evidence; 3 adds selected_sources, dependencies, correlations
MAX_GAPS = 12
MAX_CORRELATIONS = 10
ALL_SOURCES = ("prometheus", "loki", "jaeger", "kubernetes")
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


def _correlations(rows: list[EvidenceRecord]) -> list[dict]:
    """Records that share a trace id. Only identifiers the records themselves carry; nothing is inferred from timing."""
    by_trace: dict[str, list[EvidenceRecord]] = {}
    for r in rows:
        if r.trace_id:
            by_trace.setdefault(r.trace_id, []).append(r)
    out = []
    for tid, rs in by_trace.items():
        srcs, svcs = sorted({r.source for r in rs}), sorted({r.service for r in rs if r.service})
        if len(rs) > 1 and (len(srcs) > 1 or len(svcs) > 1):
            out.append({"trace_id": tid, "evidence": [r.evidence_id for r in sorted(rs, key=lambda r: r.timestamp)], "sources": srcs, "services": svcs})
    out.sort(key=lambda c: (-len(c["sources"]), -len(c["evidence"])))
    return out[:MAX_CORRELATIONS]


def _dependencies(topo: Topology, services: list[str]) -> dict:
    """Application-level request dependencies around the services in scope (who calls whom): every call that starts or ends at one of
    them. These are the declared Online Boutique call relationships, NOT Kubernetes deployment relationships, and say nothing about
    which service is at fault. `in_scope` tells the model whether it has telemetry for that end of the call."""
    inside = set(services)
    pairs = sorted({(a, b) for a in services if a in topo for b in topo.callees(a)} | {(c, a) for a in services if a in topo for c in topo.callers(a)})
    return {"calls": [{"from": a, "to": b, "from_in_scope": a in inside, "to_in_scope": b in inside} for a, b in pairs],
            "meaning": "from calls to: a request to `from` makes a request to `to`. An error in `to` can surface as an error in `from`; "
                       "the reverse does not follow. These are request dependencies, not Kubernetes deployments. A service that is not "
                       "in scope has no evidence in this package."}


def build(db: Session, s: Settings, inc: Incident, ctx: E.Context, rnd: int, topo: Topology | None = None,
          sources: set[str] | None = None) -> dict:
    """Build the redacted, size-bounded package for investigation round `rnd` (1-based). `sources` is the set of telemetry
    systems the engineer chose to send (None = all). Evidence from other systems is left out, and the package says so."""
    topo = topo or get_topology()
    chosen = [x for x in ALL_SOURCES if sources is None or x in sources]
    rows = [r for r in db.scalars(select(EvidenceRecord).where(EvidenceRecord.incident_id == inc.id)) if r.source in chosen]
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
        "dependency_hint": {"suspected_origin_is_structural_only": True,
                            "note": "incident.service is only the deepest alerting service in the call chain. It is NOT a finding, and the first service that alerted "
                                    "is not necessarily the root cause. Decide the root cause from the evidence."},
        "dependencies": _dependencies(topo, ctx.services),
        "correlations": _correlations(rows),
        "selected_sources": chosen,
        "not_selected_sources": [x for x in ALL_SOURCES if x not in chosen],
        "window": {"start": _ts(ctx.start), "end": _ts(ctx.end)},
        "evidence": [_evidence_item(r) for r in rows],
        "evidence_quality": {k: v for k, v in E.quality(db, inc.id).items() if k in chosen},
        "evidence_gaps": [{"source": g["source"], "state": g["state"], "what": g["label"], "detail": g["detail"][:240]}
                          for g in E.gaps(db, inc.id) if g["source"] in chosen][:MAX_GAPS],
        "omitted_evidence": 0,
        "omitted_by_source": {},
        "allowed_metrics": list(CATALOG),
        "investigation_round": rnd,
        "maximum_rounds": s.max_investigation_rounds,
    }
    pkg = redact_obj(pkg)
    while len(json.dumps(pkg, default=str)) > s.max_prompt_chars and pkg["evidence"]:
        dropped = pkg["evidence"].pop()
        pkg["omitted_evidence"] += 1
        pkg["omitted_by_source"][dropped["source"]] = pkg["omitted_by_source"].get(dropped["source"], 0) + 1
    return _round_floats(pkg)
