"""Gemini API client (PDF §10). Real HTTP calls to the Generative Language API; nothing is simulated.

  * Not configured (no key or no model name)  -> available() is False; callers must show "AI investigation unavailable".
  * 429 / 5xx / timeouts -> bounded retries with exponential backoff + jitter, then GeminiUnavailable (never a fake answer).
  * Every call reports input/output tokens, retry count and HTTP statuses so the round can be logged (PDF §10.4).
  * The API key is only ever sent in the x-goog-api-key header; it is stripped from any error text we keep.
  * Gemini has no tools and no access to anything: it receives text and returns JSON text, nothing more."""
from __future__ import annotations

import json
import logging
import random
import time
from dataclasses import dataclass, field

import httpx

from app.core.config import Settings
from app.services.redaction import assert_clean

log = logging.getLogger("trace.gemini")
BASE = "https://generativelanguage.googleapis.com/v1beta"
RETRYABLE = {429, 500, 502, 503, 504}


class GeminiUnavailable(Exception):
    def __init__(self, message: str, retries: int = 0, statuses: list[int] | None = None):
        super().__init__(message)
        self.retries, self.statuses = retries, statuses or []


@dataclass
class GeminiResult:
    text: str
    input_tokens: int | None
    output_tokens: int | None
    retries: int
    statuses: list[int] = field(default_factory=list)
    duration_ms: int = 0


def available(s: Settings) -> tuple[bool, str]:
    if not s.gemini_api_key:
        return False, "TRACE_GEMINI_API_KEY is not set"
    if not s.gemini_model:
        return False, "TRACE_GEMINI_MODEL is not set (the exact model name is a team decision, PDF §10.4)"
    return True, f"model {s.gemini_model}"


def cost_usd(s: Settings, in_tok: int | None, out_tok: int | None) -> float | None:
    if None in (in_tok, out_tok) or s.gemini_price_in_per_m is None or s.gemini_price_out_per_m is None:
        return None
    return round(in_tok * s.gemini_price_in_per_m / 1e6 + out_tok * s.gemini_price_out_per_m / 1e6, 6)


def _scrub(s: Settings, text: str) -> str:
    return text.replace(s.gemini_api_key, "[KEY]") if s.gemini_api_key else text


def generate_json(s: Settings, system: str, payload: dict, *, transport: httpx.BaseTransport | None = None,
                  sleep=time.sleep, response_schema: dict | None = None) -> GeminiResult:
    ok, why = available(s)
    if not ok:
        raise GeminiUnavailable(why)
    assert_clean(payload)  # last gate: a surviving PAN/email/IP in the prompt aborts the call
    body = {
        "systemInstruction": {"parts": [{"text": system}]},
        "contents": [{"role": "user", "parts": [{"text": json.dumps(payload, default=str)}]}],
        "generationConfig": {"responseMimeType": "application/json", "temperature": 0.2},
    }
    if response_schema is not None:  # Gemini structured output: the reply must match this JSON Schema
        body["generationConfig"]["responseJsonSchema"] = response_schema
    url = f"{BASE}/models/{s.gemini_model}:generateContent"
    headers = {"x-goog-api-key": s.gemini_api_key, "content-type": "application/json"}
    statuses: list[int] = []
    last = "no attempt made"
    started = time.perf_counter()
    with httpx.Client(timeout=s.gemini_timeout_s, transport=transport) as client:
        for attempt in range(s.gemini_max_retries + 1):
            try:
                r = client.post(url, headers=headers, json=body)
                statuses.append(r.status_code)
            except httpx.HTTPError as e:
                last = f"{type(e).__name__}"
                statuses.append(0)
                r = None
            if r is not None and r.status_code == 200:
                data = r.json()
                try:
                    text = "".join(p.get("text", "") for p in data["candidates"][0]["content"]["parts"])
                except (KeyError, IndexError, TypeError):
                    raise GeminiUnavailable(f"Gemini returned no candidate (finish: {data.get('promptFeedback') or data.get('candidates')})",
                                            attempt, statuses) from None
                u = data.get("usageMetadata", {})
                # thinking models bill their reasoning ("thoughtsTokenCount") as output; count it, or cost and the
                # token budget are under-reported (measured: 172 counted vs 646 billed on gemini-3.5-flash)
                out_tok = None if u.get("candidatesTokenCount") is None else u["candidatesTokenCount"] + (u.get("thoughtsTokenCount") or 0)
                return GeminiResult(text, u.get("promptTokenCount"), out_tok, attempt, statuses,
                                    int((time.perf_counter() - started) * 1000))
            if r is not None:
                last = f"HTTP {r.status_code}: {_scrub(s, r.text)[:200]}"
                if r.status_code not in RETRYABLE:
                    raise GeminiUnavailable(f"Gemini request rejected ({last})", attempt, statuses)
            if attempt < s.gemini_max_retries:
                delay = min(30.0, 2 ** attempt) + random.uniform(0, 0.5)
                log.warning("gemini retry", extra={"ctx": {"attempt": attempt + 1, "status": statuses[-1], "sleep_s": round(delay, 1)}})
                sleep(delay)
    raise GeminiUnavailable(f"Gemini unavailable after {len(statuses)} attempts (last: {last})", len(statuses) - 1, statuses)
