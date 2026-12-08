"""Deterministic claim verification (PDF §12) - "Show your receipts". No model is involved: this code compares the
model's structured claims with the stored evidence records.

Five checks per claim: (1) evidence IDs exist, (2) quoted text matches the record, (3) numbers match,
(4) timestamps fit the incident window, (5) the evidence actually supports the statement.

Outcomes: VERIFIED | CONTRADICTED | NEEDS_MORE_EVIDENCE | UNVERIFIABLE.
A genuine record does not prove a causal statement: causal claims are never VERIFIED here; at best they are a
"supported hypothesis" (>= 2 independent sources, nothing contradicting) and report NEEDS_MORE_EVIDENCE."""
from __future__ import annotations

import re
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Any

VERIFIED, CONTRADICTED, NEEDS, UNVERIFIABLE = "VERIFIED", "CONTRADICTED", "NEEDS_MORE_EVIDENCE", "UNVERIFIABLE"
_NUM = re.compile(r"-?\d+(?:\.\d+)?")
_DEPLOY = re.compile(r"(?i)\b(deploy\w*|rollout|rolled out|release|new image|image (update|change)|bad change|config(uration)? change)\b")
TS_TOLERANCE = timedelta(seconds=120)
# "10,000" -> "10000" before numbers are read; only commas followed by exactly three digits
_THOUSANDS = re.compile(r"(?<=\d),(?=\d{3}(?!\d))")
# surrounding punctuation/quote marks a model adds around a quote ("...", trailing period)
_QUOTE_EDGES = " \t\n.,;:!?\"'`\u201c\u201d\u2018\u2019()[]"
# a negation shortly before a deployment keyword: "not a config change", "no rollout", "ruled out a deploy"
_NEGATION = re.compile(r"(?i)\b(not|no|never|without|rather than|instead of|ruled out|rules out|unrelated to)\b(\W+\w+){0,3}\W*$")
_UNITS = {
    "ms": "ms", "msec": "ms", "millisecond": "ms", "milliseconds": "ms",
    "s": "s", "sec": "s", "secs": "s", "second": "s", "seconds": "s",
    "%": "%", "percent": "%", "pct": "%",
    "cores": "cores", "core": "cores", "cpu cores": "cores", "cpu": "cores",
    "req/s": "req/s", "rps": "req/s", "requests/s": "req/s", "requests per second": "req/s", "req/sec": "req/s",
    "count": "count", "restarts": "count", "pods": "count", "replicas": "count",
}


@dataclass
class Ev:  # the fields of EvidenceRecord the verifier needs (decoupled for unit tests)
    evidence_id: str
    source: str
    kind: str
    timestamp: datetime
    content: str
    value: float | None = None
    unit: str | None = None
    meta: dict | None = None


def _norm(t: str) -> str:
    return re.sub(r"\s+", " ", t).strip().lower()


def _close(a: float, b: float) -> bool:
    return abs(a - b) <= max(0.01, 0.02 * max(abs(a), abs(b)))


def _rounds_to(claimed: float, recorded: float) -> bool:
    """True when the claim is the record rounded to the claim's own precision: '18' for 18.4, '0.03' for 0.031."""
    text = repr(float(claimed))
    decimals = 0 if float(claimed).is_integer() else len(text.split(".")[1].rstrip("0"))
    return abs(claimed - recorded) <= 0.5 * 10 ** -decimals + 1e-9


def _unit(u: str | None) -> str | None:
    if u is None:
        return None
    k = re.sub(r"\s+", " ", str(u)).strip().lower()
    return _UNITS.get(k, k)


def _deploy_negated(text: str) -> bool:
    """True when every deployment keyword in the text is negated ('this was not a config change')."""
    hits = list(_DEPLOY.finditer(text))
    return bool(hits) and all(_NEGATION.search(text[max(0, m.start() - 60):m.start()]) for m in hits)


def _parse_ts(v: Any) -> datetime | None:
    if isinstance(v, datetime):
        return v if v.tzinfo else v.replace(tzinfo=timezone.utc)
    if isinstance(v, str):
        try:
            d = datetime.fromisoformat(v.replace("Z", "+00:00"))
            return d if d.tzinfo else d.replace(tzinfo=timezone.utc)
        except ValueError:
            return None
    return None


def verify_claim(claim: dict, ev: dict[str, Ev], quality: dict[str, str], window: tuple[datetime, datetime]) -> tuple[str, dict]:
    ctype = claim.get("type", "fact")
    ids: list[str] = [i for i in claim.get("evidence_ids", []) if isinstance(i, str)]
    text = claim.get("text", "")
    checks: dict[str, dict] = {k: {"pass": None, "detail": "not evaluated"} for k in
                               ("evidence_exists", "quote_matches", "value_matches", "timestamp_fits", "supports")}

    # --- no citation at all
    if not ids:
        checks["evidence_exists"] = {"pass": False, "detail": "the claim cites no evidence ID"}
        failed = [s for s, st in quality.items() if st == "ERROR" and (s in text.lower() or
                  (s == "loki" and "log" in text.lower()) or (s == "jaeger" and "trace" in text.lower()) or
                  (s == "prometheus" and "metric" in text.lower()) or (s == "kubernetes" and re.search("(?i)pod|deploy|event", text)))]
        if failed:
            checks["supports"] = {"pass": False, "detail": f"source(s) unavailable: {', '.join(failed)}"}
            return UNVERIFIABLE, checks
        checks["supports"] = {"pass": False, "detail": "no evidence cited; cannot be checked"}
        return NEEDS, checks

    # --- 1. evidence IDs exist
    missing = [i for i in ids if i not in ev]
    if missing:
        checks["evidence_exists"] = {"pass": False, "detail": f"invented reference(s): {', '.join(missing)} are not records of this incident",
                                     "invented": missing}
        return CONTRADICTED, checks
    cited = [ev[i] for i in ids]
    checks["evidence_exists"] = {"pass": True, "detail": f"{len(cited)} cited record(s) exist"}

    outcome = None
    # --- 2. quote
    quote = claim.get("quote")
    if quote and _norm(str(quote)).strip(_QUOTE_EDGES):
        q = _norm(str(quote)).strip(_QUOTE_EDGES)
        hit = [c.evidence_id for c in cited if q in _norm(c.content)]
        if hit:
            checks["quote_matches"] = {"pass": True, "detail": f"quote found in {', '.join(hit)}"}
        else:
            checks["quote_matches"] = {"pass": False, "detail": "quoted text does not appear in any cited record"}
            outcome = CONTRADICTED
    else:
        checks["quote_matches"] = {"pass": None, "detail": "no quote supplied"}

    # --- 3. numbers
    val = claim.get("value")
    if isinstance(val, (int, float)) and not isinstance(val, bool):
        unit = claim.get("unit")
        found = None
        for c in cited:
            nums = ([c.value] if c.value is not None else []) + [float(x) for x in _NUM.findall(_THOUSANDS.sub("", c.content))]
            close = any(_close(float(val), n) or _rounds_to(float(val), n) for n in nums)
            if close and not (unit and c.unit and _unit(unit) != _unit(c.unit)):
                found = c.evidence_id
                break
        if found:
            checks["value_matches"] = {"pass": True, "detail": f"{val} {unit or ''} matches {found}".strip()}
        else:
            shown = [f"{c.evidence_id}={c.value}" for c in cited if c.value is not None][:3]
            checks["value_matches"] = {"pass": False, "detail": f"claimed {val} {unit or ''} conflicts with cited records {shown or '(no numeric value)'}".strip()}
            outcome = CONTRADICTED
    else:
        checks["value_matches"] = {"pass": None, "detail": "no numeric value supplied"}

    # --- 4. timestamps
    w0, w1 = window
    outside = [c.evidence_id for c in cited if not (w0 <= _norm_ts(c.timestamp) <= w1)]
    claim_at = _parse_ts(claim.get("at"))
    at_ok = True
    if claim_at is not None:
        at_ok = any(abs(_norm_ts(c.timestamp) - claim_at) <= TS_TOLERANCE for c in cited)
    if not at_ok:
        checks["timestamp_fits"] = {"pass": False, "detail": f"claimed time {claim.get('at')} is not within {int(TS_TOLERANCE.total_seconds())}s of any cited record"}
        outcome = outcome or CONTRADICTED
    elif outside:
        checks["timestamp_fits"] = {"pass": False, "detail": f"cited record(s) {', '.join(outside)} lie outside the incident window"}
    else:
        checks["timestamp_fits"] = {"pass": True, "detail": "all cited records fall inside the incident window"}

    # --- 5. support
    if ctype == "causal":
        if _DEPLOY.search(text) and _deploy_negated(text):
            # the claim DENIES a deployment cause: only a rollout inside the window contradicts it
            ro_in = [c.evidence_id for c in cited if c.kind == "k8s_rollout" and (c.meta or {}).get("rollout_in_window")]
            if ro_in:
                checks["supports"] = {"pass": False, "detail": f"the claim rules out a deployment, but {', '.join(ro_in)} shows a rollout inside the window"}
                return CONTRADICTED, checks
        elif _DEPLOY.search(text):
            ro = [c for c in cited if c.kind == "k8s_rollout"]
            if any(not (c.meta or {}).get("rollout_in_window", True) for c in ro):
                checks["supports"] = {"pass": False, "detail": "Kubernetes records show no rollout inside the window; the deployment theory is contradicted"}
                return CONTRADICTED, checks
            if not ro:
                checks["supports"] = {"pass": False, "detail": "a deployment claim needs Kubernetes rollout evidence; none is cited"}
                return outcome or NEEDS, checks
        sources = {c.source for c in cited}
        if outcome:
            checks["supports"] = {"pass": False, "detail": "an earlier check failed"}
            return outcome, checks
        if len(sources) >= 2 and checks["timestamp_fits"]["pass"] is not False:
            checks["supports"] = {"pass": True, "detail": f"supported hypothesis: consistent evidence from {len(sources)} independent sources "
                                  f"({', '.join(sorted(sources))}). A genuine record does not by itself prove causation.",
                                  "causal_status": "supported_hypothesis"}
        else:
            checks["supports"] = {"pass": False, "detail": "causal claim rests on fewer than two independent sources", "causal_status": "insufficient"}
        return NEEDS, checks  # a causal conclusion is never VERIFIED by record existence alone

    # fact
    if outcome:
        checks["supports"] = {"pass": False, "detail": "an earlier check failed"}
        return outcome, checks
    checkable = checks["quote_matches"]["pass"] is True or checks["value_matches"]["pass"] is True
    if not checkable:
        checks["supports"] = {"pass": False, "detail": "the claim supplies no quote or value that can be matched against the record"}
        return NEEDS, checks
    if checks["timestamp_fits"]["pass"] is False:
        checks["supports"] = {"pass": False, "detail": "the records exist but fall outside the incident window"}
        return NEEDS, checks
    checks["supports"] = {"pass": True, "detail": "cited record contains the quoted text / number inside the incident window"}
    return VERIFIED, checks


def _norm_ts(t: datetime) -> datetime:
    return t if t.tzinfo else t.replace(tzinfo=timezone.utc)


def verify_hypotheses(hypotheses: list[dict], ev: dict[str, Ev], quality: dict[str, str],
                      window: tuple[datetime, datetime]) -> list[dict]:
    """Returns flat claim results: one causal claim per hypothesis + each structured fact claim it carries."""
    out: list[dict] = []
    for h in hypotheses:
        rank = int(h.get("rank", 0))
        items = [{"type": "causal", "text": f"{h.get('cause', '')}. {h.get('reasoning', '')}".strip(),
                  "evidence_ids": h.get("supporting_evidence", [])}] + [dict(c) for c in h.get("claims", [])]
        for c in items:
            outcome, checks = verify_claim(c, ev, quality, window)
            out.append({"hypothesis_rank": rank, "claim_type": c.get("type", "fact"), "text": c.get("text", "")[:600],
                        "evidence_ids": c.get("evidence_ids", []), "outcome": outcome, "checks": checks})
        # contradicting citations must also be real records
        bad = [i for i in h.get("contradicting_evidence", []) if i not in ev]
        if bad:
            out.append({"hypothesis_rank": rank, "claim_type": "fact", "text": f"Contradicting evidence cited for hypothesis {rank}",
                        "evidence_ids": bad, "outcome": CONTRADICTED,
                        "checks": {"evidence_exists": {"pass": False, "detail": f"invented reference(s): {', '.join(bad)}", "invented": bad}}})
    return out


def support_rate(results: list[dict]) -> dict:
    facts = [r for r in results if r["claim_type"] == "fact"]
    n = len(facts)
    cnt = lambda o: sum(1 for r in facts if r["outcome"] == o)  # noqa: E731
    invented = sum(1 for r in results if r["checks"].get("evidence_exists", {}).get("invented"))
    return {"fact_claims": n, "verified": cnt(VERIFIED), "contradicted": cnt(CONTRADICTED),
            "needs_more_evidence": cnt(NEEDS), "unverifiable": cnt(UNVERIFIABLE), "invented_references": invented,
            "support_rate": (cnt(VERIFIED) / n) if n else None}
