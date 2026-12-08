"""Member 4 - is this Gemini key + model compatible with TRACE?

TRACE's client (backend/app/services/gemini.py) needs, from the model:
  1. the Gemini Developer API (AI Studio key, header x-goog-api-key, v1beta generateContent) - Vertex AI keys won't work
  2. systemInstruction support
  3. JSON mode (generationConfig.responseMimeType = application/json)
  4. usageMetadata token counts (for cost tracking and the token budget)
  5. a reply within TRACE_GEMINI_TIMEOUT_S (default 60 s)
  6. a reply TRACE can parse into its ModelReply schema

Usage (from the repo root; reads TRACE_GEMINI_API_KEY / TRACE_GEMINI_MODEL from .env or the environment):
  backend/.venv/bin/python evaluation/check_gemini.py --list           # which models this key can call
  backend/.venv/bin/python evaluation/check_gemini.py                  # test TRACE_GEMINI_MODEL
  backend/.venv/bin/python evaluation/check_gemini.py --model <id>     # test another model without editing .env
Uses 1 small request per model tested (well under 1k tokens).
"""
from __future__ import annotations

import argparse
import json
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))

import httpx  # noqa: E402

from app.core.config import Settings  # noqa: E402
from app.services.gemini import BASE  # noqa: E402
from app.services.investigation import ModelReply  # noqa: E402

PROBE_SYSTEM = "You are a test. Return JSON only, matching the shape the user describes."
PROBE_USER = ('Return exactly this JSON shape with one hypothesis: {"hypotheses":[{"rank":1,"cause":"probe","service":"cartservice",'
              '"confidence":"low","supporting_evidence":["EV-001"],"contradicting_evidence":[],"reasoning":"probe","status":"weak",'
              '"claims":[]}],"evidence_requests":[],"remaining_uncertainties":[],"status":"concluded","remediation":null}')


def list_models(key: str, transport=None) -> list[dict]:
    out, token = [], None
    with httpx.Client(timeout=20, transport=transport) as c:
        while True:
            r = c.get(f"{BASE}/models", headers={"x-goog-api-key": key}, params={"pageSize": 100, **({"pageToken": token} if token else {})})
            r.raise_for_status()
            d = r.json()
            out += [m for m in d.get("models", []) if "generateContent" in m.get("supportedGenerationMethods", [])]
            token = d.get("nextPageToken")
            if not token:
                return out


def probe(s: Settings, model: str, transport=None) -> list[tuple[str, bool | None, str]]:
    rows: list[tuple[str, bool | None, str]] = []
    body = {"systemInstruction": {"parts": [{"text": PROBE_SYSTEM}]},
            "contents": [{"role": "user", "parts": [{"text": PROBE_USER}]}],
            "generationConfig": {"responseMimeType": "application/json", "temperature": 0.2}}
    t0 = time.perf_counter()
    try:
        with httpx.Client(timeout=s.gemini_timeout_s, transport=transport) as c:
            r = c.post(f"{BASE}/models/{model}:generateContent", headers={"x-goog-api-key": s.gemini_api_key}, json=body)
    except httpx.TimeoutException:
        return [("reply within timeout", False, f"no reply within {s.gemini_timeout_s}s")]
    except httpx.HTTPError as e:
        return [("API reachable", False, type(e).__name__)]
    secs = time.perf_counter() - t0
    if r.status_code != 200:
        msg = r.text.replace(s.gemini_api_key or "", "[KEY]")[:300]
        hint = {400: "model may not support systemInstruction or JSON mode, or the key is invalid",
                403: "key not allowed for this model / API not enabled", 404: "model ID not found for this key - run --list",
                429: "rate limited / quota exhausted (free tier?) - wait and retry"}.get(r.status_code, "")
        return [("generateContent accepted (system prompt + JSON mode)", False, f"HTTP {r.status_code}: {hint}\n      {msg}")]
    rows.append(("generateContent accepted (system prompt + JSON mode)", True, "HTTP 200"))
    d = r.json()
    rows.append(("reply within timeout", secs < s.gemini_timeout_s, f"{secs:.1f}s (timeout {s.gemini_timeout_s:.0f}s)"))
    try:
        text = "".join(p.get("text", "") for p in d["candidates"][0]["content"]["parts"])
    except (KeyError, IndexError, TypeError):
        rows.append(("returned a candidate", False, json.dumps(d)[:300]))
        return rows
    u = d.get("usageMetadata", {})
    has_counts = u.get("promptTokenCount") is not None and u.get("candidatesTokenCount") is not None
    rows.append(("usageMetadata token counts", has_counts, json.dumps(u)))
    thoughts = u.get("thoughtsTokenCount")
    if thoughts:
        rows.append(("thinking tokens counted in TRACE's cost", False,
                     f"{thoughts} thinking tokens are billed as output, but gemini.py only reads candidatesTokenCount, "
                     "so cost and the token budget are UNDER-counted for this model"))
    try:
        ModelReply.model_validate(json.loads(text))
        rows.append(("reply parses into TRACE's ModelReply schema", True, "ok"))
    except Exception as e:  # noqa: BLE001
        rows.append(("reply parses into TRACE's ModelReply schema", False, f"{str(e)[:200]}\n      raw: {text[:200]}"))
    return rows


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--list", action="store_true", help="list models this key can call with generateContent")
    ap.add_argument("--model", help="model ID to test (default: TRACE_GEMINI_MODEL)")
    a = ap.parse_args()
    s = Settings()
    if not s.gemini_api_key:
        print("TRACE_GEMINI_API_KEY is not set (put it in .env at the repo root). Get one at https://aistudio.google.com/apikey")
        return 2
    if a.list:
        try:
            models = list_models(s.gemini_api_key)
        except httpx.HTTPStatusError as e:
            print(f"key rejected: HTTP {e.response.status_code} - is this an AI Studio (Gemini Developer API) key?")
            return 1
        for m in sorted(models, key=lambda m: m["name"]):
            print(f"{m['name'].removeprefix('models/'):<45} in {m.get('inputTokenLimit', '?'):>9}  out {m.get('outputTokenLimit', '?'):>7}  {m.get('displayName', '')}")
        print(f"\n{len(models)} models. Prefer a stable (non-preview) Flash model for TRACE.")
        return 0
    model = a.model or s.gemini_model
    if not model:
        print("No model given. Run with --list, then pass --model <id> or set TRACE_GEMINI_MODEL.")
        return 2
    rows = probe(s, model)
    print(f"model: {model}")
    for name, ok, detail in rows:
        print(f"  [{'PASS' if ok else 'WARN' if ok is None else 'FAIL'}] {name}: {detail}")
    bad = [r for r in rows if r[1] is False]
    print("\nCOMPATIBLE" if not bad else f"\n{len(bad)} problem(s) - see FAIL lines")
    if not bad and (s.gemini_price_in_per_m is None or s.gemini_price_out_per_m is None):
        print("Note: set TRACE_GEMINI_PRICE_IN_PER_M / _OUT_PER_M from the pricing page, or cost shows as unknown.")
    return 0 if not bad else 1


if __name__ == "__main__":
    raise SystemExit(main())
