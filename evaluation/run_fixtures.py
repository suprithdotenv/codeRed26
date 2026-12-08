"""Member 4 - offline investigation harness.

Feeds hand-written evidence packages with a KNOWN root cause (evaluation/fixtures/*.json) through the real TRACE
investigation pieces - SYSTEM_PROMPT, redaction gate, gemini.generate_json, ModelReply schema, verification - and
scores the answer. No cluster, database or Member-3 detector is needed: the fixture replaces the evidence engine.

Systems:
  alert-baseline  deterministic "blame the first alert" baseline, sent through a mock Gemini transport
                  (proves the plumbing works and gives the alert-only baseline numbers). No key needed.
  gemini          the real model. Needs TRACE_GEMINI_API_KEY and TRACE_GEMINI_MODEL in .env or the environment.

Usage (from the repo root):
  backend/.venv/bin/python evaluation/run_fixtures.py                       # alert-baseline on all fixtures
  backend/.venv/bin/python evaluation/run_fixtures.py --system gemini       # real Gemini
  backend/.venv/bin/python evaluation/run_fixtures.py --system gemini --only bad_config --show-reply

Limits (honest): one round only. If the model asks for more evidence, the requests are recorded and validated for
shape but NOT executed, because a static fixture has no telemetry behind it.
"""
from __future__ import annotations

import argparse
import json
import sys
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))

import httpx  # noqa: E402

from app.core.config import Settings  # noqa: E402
from app.services import gemini as G  # noqa: E402
from app.services import verification as V  # noqa: E402
from app.services.investigation import SYSTEM_PROMPT, ModelReply  # noqa: E402
from app.services.prom import CATALOG  # noqa: E402
from app.services.redaction import redact, redact_obj  # noqa: E402

FIXTURES = Path(__file__).resolve().parent / "fixtures"
RESULTS = Path(__file__).resolve().parent / "results"
ALLOWED_REQUEST_SOURCES = {"prometheus", "loki", "jaeger", "kubernetes"}


def ts(v: str) -> datetime:
    return datetime.fromisoformat(v.replace("Z", "+00:00"))


def build_package(fx: dict, max_rounds: int, max_chars: int) -> dict:
    """Same shape as investigation.build_package, built from the fixture instead of the DB."""
    items = [{k: e[k] for k in ("id", "source", "kind", "service", "timestamp", "content", "value", "unit", "metric", "trace_id")}
             for e in fx["evidence"]]
    pkg = {
        "incident": fx["incident"], "anomalies": fx["anomalies"], "related_services": fx["related_services"],
        "dependency_hint": {"suspected_origin_is_structural_only": True}, "window": fx["window"], "evidence": items,
        "evidence_quality": fx["evidence_quality"], "evidence_gaps": fx["evidence_gaps"], "allowed_metrics": list(CATALOG),
        "investigation_round": 1, "maximum_rounds": max_rounds,
    }
    pkg = redact_obj(pkg)
    while len(json.dumps(pkg, default=str)) > max_chars and pkg["evidence"]:
        pkg["evidence"].pop()
    return pkg


# ----------------------------------------------------------------------------- alert-only baseline
def baseline_reply(fx: dict) -> dict:
    """Blames the service of the first anomaly and cites that service's metric records. No reasoning."""
    first = fx["anomalies"][0]
    svc_order = list(dict.fromkeys(a["service"] for a in fx["anomalies"]))
    hyps = []
    for rank, svc in enumerate(svc_order, 1):
        cited = [e for e in fx["evidence"] if e["service"] == svc and e["kind"] == "metric"]
        claims = [{"type": "fact", "text": e["content"], "evidence_ids": [e["id"]], "value": e["value"], "unit": e["unit"]}
                  for e in cited if e["value"] is not None][:2]
        hyps.append({"rank": rank, "cause": f"{svc} is failing ({first['metric'] if rank == 1 else 'anomaly'})", "service": svc,
                     "confidence": "low", "supporting_evidence": [e["id"] for e in cited], "contradicting_evidence": [],
                     "reasoning": "Alert-only baseline: the service that alerted is assumed to be the origin.", "status": "weak",
                     "claims": claims})
    return {"hypotheses": hyps, "evidence_requests": [], "remaining_uncertainties": [], "status": "concluded", "remediation": None}


def mock_transport(reply: dict) -> httpx.MockTransport:
    body = {"candidates": [{"content": {"parts": [{"text": json.dumps(reply)}]}}],
            "usageMetadata": {"promptTokenCount": 0, "candidatesTokenCount": 0}}
    return httpx.MockTransport(lambda req: httpx.Response(200, json=body))


# ----------------------------------------------------------------------------- scoring
def matches(h: dict, gt: dict) -> bool:
    text = f"{h.get('cause', '')} {h.get('reasoning', '')}".lower()
    return h.get("service") == gt["service"] and any(k in text for k in gt["keywords_any"])


def check_request_shape(req: dict, scope: set[str]) -> tuple[bool, str]:
    src = req.get("source")
    if src not in ALLOWED_REQUEST_SOURCES:
        return False, f"unknown source {src!r}"
    if req.get("service") not in scope:
        return False, f"service {req.get('service')!r} out of scope"
    if src == "prometheus" and req.get("metric") not in CATALOG:
        return False, f"metric {req.get('metric')!r} not allowed"
    if src == "loki" and not (isinstance(req.get("contains"), str) and 2 <= len(req["contains"]) <= 60):
        return False, "loki 'contains' must be 2-60 chars"
    return True, "shape ok (not executed: static fixture)"


def score(fx: dict, reply: ModelReply) -> dict:
    gt = fx["ground_truth"]
    hyps = sorted([h.model_dump() for h in reply.hypotheses], key=lambda h: h["rank"])
    hit_rank = next((i + 1 for i, h in enumerate(hyps) if matches(h, gt)), None)
    # the live system stores records already redacted (adapters._clip -> redact), so verify against redacted content too;
    # otherwise a faithful quote of "[REDACTED_IP]" would be wrongly CONTRADICTED by the raw fixture text
    ev = {e["id"]: V.Ev(e["id"], e["source"], e["kind"], ts(e["timestamp"]), redact(e["content"]), e["value"], e["unit"], e.get("meta"))
          for e in fx["evidence"]}
    w = (ts(fx["window"]["start"]) - timedelta(minutes=12), ts(fx["window"]["end"]) + timedelta(minutes=1))
    claims = V.verify_hypotheses(hyps, ev, fx["evidence_quality"], w)
    sr = V.support_rate(claims)
    scope = set(fx["related_services"])
    reqs = [{"request": r, "ok": ok, "why": why} for r in reply.evidence_requests for ok, why in [check_request_shape(r, scope)]]
    return {
        "top1": hit_rank == 1, "top3": hit_rank is not None and hit_rank <= 3, "hit_rank": hit_rank,
        "top1_service": hyps[0]["service"] if hyps else None,
        "fell_for_decoy": bool(hyps) and hyps[0]["service"] in gt.get("wrong_services", []),
        "verification": sr, "claims": claims, "evidence_requests": reqs,
        "remediation_command": reply.remediation.command if reply.remediation else None,
        "model_status": reply.status, "hypotheses": [{k: h[k] for k in ("rank", "service", "confidence", "cause")} for h in hyps],
    }


# ----------------------------------------------------------------------------- experimental format fixes
# Real Gemini replies were failing ModelReply validation: the prompt names the hypothesis/claim fields in prose
# but never shows their exact keys, so the model invents its own ("id", "statement", "fact"). Two candidate fixes,
# tried here WITHOUT editing the backend, so the team can see which works before changing investigation.py/gemini.py.

PROMPT_FIX = """

EXACT OUTPUT SHAPE (use these key names exactly; no other keys):
{"hypotheses":[{"rank":1,"cause":"<short root cause>","service":"<service id or null>","confidence":"low|medium|high",
  "status":"supported|needs_more_evidence|weak|contradicted","supporting_evidence":["EV-001"],"contradicting_evidence":[],
  "reasoning":"<short>","claims":[{"type":"fact|causal","text":"<the claim>","evidence_ids":["EV-001"],
  "quote":"<verbatim text from a cited record, optional>","value":12.5,"unit":"%","at":"2026-01-01T00:00:00Z"}]}],
 "evidence_requests":[],"remaining_uncertainties":["..."],"status":"concluded|investigating",
 "remediation":{"action":"...","rationale":"...","risks":["..."],"expected_outcome":"...","command":"kubectl ..."} or null}
"rank" is an integer starting at 1. "cause" is required. Each claim's statement goes in "text".
Every hypothesis MUST list at least one id in "supporting_evidence" (the records its cause rests on), even if its claims cite them too.
Copy quotes exactly as they appear in the record you received, including any [REDACTED_...] markers."""


def _inline_refs(schema: dict) -> dict:
    """Pydantic emits $defs/$ref; inline them so the schema is self-contained for Gemini."""
    defs = schema.pop("$defs", {})

    def walk(node):
        if isinstance(node, dict):
            if "$ref" in node:
                return walk(dict(defs[node["$ref"].split("/")[-1]]))
            return {k: walk(v) for k, v in node.items() if k != "title"}
        if isinstance(node, list):
            return [walk(x) for x in node]
        return node
    return walk(schema)


REPLY_SCHEMA = _inline_refs(ModelReply.model_json_schema())
# Stricter than ModelReply on purpose: a live reply left supporting_evidence out, making the main hypothesis uncheckable.
_H = REPLY_SCHEMA["properties"]["hypotheses"]["items"]
_H["required"] = ["rank", "cause", "service", "supporting_evidence", "claims"]
_H["properties"]["supporting_evidence"]["minItems"] = 1


class SchemaTransport(httpx.BaseTransport):
    """Adds generationConfig.responseJsonSchema to the real request (Gemini structured output), then sends it.
    The backend's own client code (retries, errors, token counts) still runs unchanged."""

    def __init__(self, inner: httpx.BaseTransport | None = None):
        self.inner = inner or httpx.HTTPTransport()

    def handle_request(self, request: httpx.Request) -> httpx.Response:
        if request.method == "POST" and request.url.path.endswith(":generateContent"):
            body = json.loads(request.content)
            body.setdefault("generationConfig", {})["responseJsonSchema"] = REPLY_SCHEMA
            request = httpx.Request("POST", request.url, headers={k: v for k, v in request.headers.items() if k.lower() != "content-length"},
                                    json=body)
        return self.inner.handle_request(request)


# ----------------------------------------------------------------------------- main
def run_one(fx: dict, system: str, s: Settings, show_reply: bool, fix: str = "none") -> dict:
    pkg = build_package(fx, s.max_investigation_rounds, s.max_prompt_chars)
    transport = mock_transport(baseline_reply(fx)) if system == "alert-baseline" else None
    prompt = SYSTEM_PROMPT + (PROMPT_FIX if fix in ("prompt", "both") else "")
    if system == "gemini" and fix in ("schema", "both"):
        transport = SchemaTransport()
    out = {"fixture": fx["name"], "system": system, "fix": fix, "prompt_chars": len(json.dumps(pkg, default=str))}
    t0 = time.perf_counter()
    try:
        live_schema = None  # mirror the live backend: it sends investigation.REPLY_SCHEMA unless switched off
        if system == "gemini" and fix not in ("schema", "both") and getattr(s, "gemini_structured_output", False):
            from app.services.investigation import REPLY_SCHEMA as live_schema  # noqa: N811
        kw = {"response_schema": live_schema} if live_schema is not None else {}
        res = G.generate_json(s, prompt, pkg, transport=transport, sleep=time.sleep, **kw)
    except G.GeminiUnavailable as e:
        return {**out, "error": f"gemini unavailable: {e}", "retries": e.retries, "http_statuses": e.statuses}
    except ValueError as e:
        return {**out, "error": f"redaction gate refused prompt: {e}"}
    out.update(latency_ms=int((time.perf_counter() - t0) * 1000), input_tokens=res.input_tokens, output_tokens=res.output_tokens,
               retries=res.retries, cost_usd=G.cost_usd(s, res.input_tokens, res.output_tokens))
    if show_reply:
        print(f"\n----- raw reply: {fx['name']} -----\n{res.text}\n")
    raw = res.text.strip().removeprefix("```json").removeprefix("```").removesuffix("```")
    try:
        reply = ModelReply.model_validate(json.loads(raw))
    except Exception as e:  # noqa: BLE001 - any parse/schema failure is a finding, not a crash
        errs = "; ".join(f"{'.'.join(map(str, x['loc']))}: {x['msg']}" for x in getattr(e, "errors", lambda: [])()[:6]) or str(e)[:300]
        return {**out, "error": f"reply failed schema validation: {errs}", "raw_reply": res.text[:2000]}
    return {**out, **score(fx, reply)}


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--system", choices=["alert-baseline", "gemini"], default="alert-baseline")
    ap.add_argument("--only", help="run a single fixture by name")
    ap.add_argument("--show-reply", action="store_true", help="print the raw model reply")
    ap.add_argument("--fix", choices=["none", "prompt", "schema", "both"], default="none",
                    help="default 'none' = exactly what the live backend sends (its prompt + schema). The other values "
                         "were the experiments that found the fix and are kept for comparison")
    a = ap.parse_args()

    s = Settings()
    if a.system == "alert-baseline":  # the mock transport needs *some* key/model to pass the availability check
        s = s.model_copy(update={"gemini_api_key": "mock-key", "gemini_model": "mock-model"})
    files = sorted(FIXTURES.glob("*.json"))
    if a.only:
        files = [f for f in files if f.stem == a.only]
        if not files:
            print(f"no fixture named {a.only!r}", file=sys.stderr)
            return 2

    results = [run_one(json.loads(f.read_text()), a.system, s, a.show_reply, a.fix) for f in files]

    print(f"\nsystem: {a.system}   model: {s.gemini_model}   fix: {a.fix}")
    print(f"{'fixture':<26}{'top1':<6}{'top3':<6}{'decoy':<7}{'picked':<24}{'verified/facts':<16}{'invented':<9}{'tokens':<8}error")
    for r in results:
        if "error" in r:
            print(f"{r['fixture']:<26}{'-':<6}{'-':<6}{'-':<7}{'-':<24}{'-':<16}{'-':<9}{'-':<8}ERROR\n    {r['error'][:400]}")
            continue
        v = r["verification"]
        tok = (r["input_tokens"] or 0) + (r["output_tokens"] or 0)
        print(f"{r['fixture']:<26}{'yes' if r['top1'] else 'no':<6}{'yes' if r['top3'] else 'no':<6}{'YES' if r['fell_for_decoy'] else 'no':<7}"
              f"{str(r['top1_service']):<24}{str(v['verified']) + '/' + str(v['fact_claims']):<16}{v['invented_references']:<9}{tok:<8}")
    ok = [r for r in results if "error" not in r]
    if ok:
        n = len(ok)
        print(f"\ntop-1 accuracy {sum(r['top1'] for r in ok)}/{n}   top-3 accuracy {sum(r['top3'] for r in ok)}/{n}   "
              f"decoys taken {sum(r['fell_for_decoy'] for r in ok)}/{n}   errors {len(results) - n}")
        cost = [r["cost_usd"] for r in ok if r.get("cost_usd") is not None]
        if cost:
            print(f"total cost ${sum(cost):.4f}")

    RESULTS.mkdir(exist_ok=True)
    out = RESULTS / f"{a.system}-{datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%SZ')}.json"
    out.write_text(json.dumps(results, indent=2, default=str))
    print(f"full results: {out.relative_to(ROOT)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
