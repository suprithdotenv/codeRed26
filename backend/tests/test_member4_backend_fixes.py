"""Fixes found by running the investigation against real Gemini (see evaluation/MEMBER4_NOTES.md)."""
import json

import httpx

from app.core.config import Settings
from app.services import investigation as I
from app.services.gemini import generate_json


def cfg(**kw):
    return Settings(_env_file=None, gemini_api_key="k", gemini_model="m", gemini_max_retries=0, **kw)


def capture(usage=None):
    seen = {}

    def handler(req):
        seen["body"] = json.loads(req.content)
        return httpx.Response(200, json={"candidates": [{"content": {"parts": [{"text": "{}"}]}}],
                                         "usageMetadata": usage if usage is not None else {"promptTokenCount": 10, "candidatesTokenCount": 5}})
    return seen, httpx.MockTransport(handler)


def test_schema_sent_only_when_given():
    seen, t = capture()
    generate_json(cfg(), "sys", {"x": 1}, transport=t)
    assert "responseJsonSchema" not in seen["body"]["generationConfig"]
    generate_json(cfg(), "sys", {"x": 1}, transport=t, response_schema={"type": "object"})
    assert seen["body"]["generationConfig"]["responseJsonSchema"] == {"type": "object"}
    assert seen["body"]["generationConfig"]["responseMimeType"] == "application/json"


def test_thinking_tokens_count_as_output():
    # real usageMetadata from gemini-3.5-flash: 99 prompt + 73 visible + 474 thinking = 646 total
    _, t = capture({"promptTokenCount": 99, "candidatesTokenCount": 73, "thoughtsTokenCount": 474, "totalTokenCount": 646})
    r = generate_json(cfg(), "sys", {"x": 1}, transport=t)
    assert (r.input_tokens, r.output_tokens) == (99, 547)
    _, t = capture({"promptTokenCount": 99, "candidatesTokenCount": 139})  # non-thinking model unchanged
    assert generate_json(cfg(), "sys", {"x": 1}, transport=t).output_tokens == 139
    _, t = capture({})  # missing counts stay unknown, never 0
    assert generate_json(cfg(), "sys", {"x": 1}, transport=t).output_tokens is None


def test_reply_schema_is_self_contained_and_strict():
    s = json.dumps(I.REPLY_SCHEMA)
    assert "$ref" not in s and "$defs" not in s
    h = I.REPLY_SCHEMA["properties"]["hypotheses"]["items"]
    assert {"rank", "cause", "service", "supporting_evidence", "claims"} <= set(h["required"])
    assert h["properties"]["supporting_evidence"]["minItems"] == 1
    assert "text" in h["properties"]["claims"]["items"]["required"]


def test_prompt_names_the_exact_keys():
    for key in ('"rank"', '"cause"', '"service"', '"supporting_evidence"', '"text"', "[REDACTED_"):
        assert key in I.SYSTEM_PROMPT


def test_structured_output_can_be_switched_off():
    assert cfg().gemini_structured_output is True
    assert cfg(gemini_structured_output=False).gemini_structured_output is False
