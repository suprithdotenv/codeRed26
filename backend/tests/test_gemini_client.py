"""Client behaviour against a mock *transport* (not a mock investigation): retries, 429 handling, key hygiene."""
import json

import httpx
import pytest

from app.core.config import Settings
from app.services.gemini import GeminiUnavailable, available, cost_usd, generate_json


def cfg(**kw):
    base = dict(gemini_api_key="test-key-123", gemini_model="m-test", gemini_max_retries=2)
    base.update(kw)
    return Settings(_env_file=None, **base)


def ok_body(text='{"hypotheses": []}'):
    return {"candidates": [{"content": {"parts": [{"text": text}]}}], "usageMetadata": {"promptTokenCount": 120, "candidatesTokenCount": 30}}


def test_unavailable_without_key_or_model():
    assert available(Settings(_env_file=None))[0] is False
    assert available(cfg(gemini_model=None))[0] is False
    with pytest.raises(GeminiUnavailable):
        generate_json(Settings(_env_file=None), "sys", {"a": 1})


def test_retries_429_then_succeeds_and_reports_usage():
    calls = []

    def handler(req: httpx.Request):
        calls.append(req)
        assert req.headers["x-goog-api-key"] == "test-key-123" and "key=" not in str(req.url)
        return httpx.Response(429, json={"error": "rate"}) if len(calls) < 3 else httpx.Response(200, json=ok_body())

    res = generate_json(cfg(), "sys", {"x": 1}, transport=httpx.MockTransport(handler), sleep=lambda _: None)
    assert res.retries == 2 and res.statuses == [429, 429, 200] and (res.input_tokens, res.output_tokens) == (120, 30)


def test_gives_up_after_bounded_retries_with_clear_error():
    with pytest.raises(GeminiUnavailable) as e:
        generate_json(cfg(), "sys", {"x": 1}, transport=httpx.MockTransport(lambda r: httpx.Response(503, text="down")), sleep=lambda _: None)
    assert e.value.statuses == [503, 503, 503] and "unavailable after 3 attempts" in str(e.value)


def test_non_retryable_error_is_not_retried_and_key_is_scrubbed():
    seen = []

    def handler(req):
        seen.append(1)
        return httpx.Response(400, text="bad request for key test-key-123")

    with pytest.raises(GeminiUnavailable) as e:
        generate_json(cfg(), "sys", {"x": 1}, transport=httpx.MockTransport(handler), sleep=lambda _: None)
    assert len(seen) == 1 and "test-key-123" not in str(e.value)


def test_prompt_with_sensitive_data_is_refused_before_any_request():
    def handler(req):
        raise AssertionError("no request may be made")

    with pytest.raises(ValueError):
        generate_json(cfg(), "sys", {"log": "mail jane@example.com"}, transport=httpx.MockTransport(handler))


def test_cost_needs_configured_prices():
    assert cost_usd(cfg(), 1000, 100) is None
    assert cost_usd(cfg(gemini_price_in_per_m=1.0, gemini_price_out_per_m=2.0), 1_000_000, 500_000) == 2.0
