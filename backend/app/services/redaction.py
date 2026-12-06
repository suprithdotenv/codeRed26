"""Second redaction layer (PDF §19). The first layer is the OTel log agent (infra/observability/60-otel-logs.yaml),
which redacts before Loki ever receives a line. TRACE redacts AGAIN on everything it handles — before evidence is
persisted, returned by the API, or placed in a Gemini prompt — so a gap in the collector cannot leak data.

The pattern list is the single source of truth mirrored by the collector; tests/test_redaction.py parses the
collector ConfigMap and fails if the two ever diverge."""
import json
import re
from typing import Any

# (regex, replacement). Order matters: keyed patterns first, generic patterns after.
RULES: list[tuple[str, str]] = [
    (r"(credit_card_number[^0-9]{1,8})[0-9]+", r"\g<1>[REDACTED_PAN]"),
    (r"(credit_card_cvv[^0-9]{1,8})[0-9]+", r"\g<1>[REDACTED_CVV]"),
    (r"(credit_card_expiration_(year|month)[^0-9]{1,8})[0-9]+", r"\g<1>[REDACTED_EXP]"),
    # bare 15-19 digit run delimited by non-alphanumerics (so hex trace ids / hashes / pod names are not mangled)
    (r"(^|[^0-9A-Za-z])[0-9]{15,19}([^0-9A-Za-z]|$)", r"\g<1>[REDACTED_PAN]\g<2>"),
    (r"([0-9]{4}[ -]){3}[0-9]{4}", "[REDACTED_PAN]"),
    (r"ending [0-9]{4}", "ending [REDACTED]"),
    (r"[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+([.][A-Za-z0-9-]+)+", "[REDACTED_EMAIL]"),
    (r"[0-9]{1,3}([.][0-9]{1,3}){3}", "[REDACTED_IP]"),
    (r"(?i)(bearer[ ]+)[A-Za-z0-9._~+/=-]+", r"\g<1>[REDACTED_TOKEN]"),
    (r"(?i)((authorization|api[_-]?key|token|secret|password)[^A-Za-z0-9]{1,8})[A-Za-z0-9._~+/=-]{8,}",
     r"\g<1>[REDACTED_SECRET]"),
]
_COMPILED = [(re.compile(p), r) for p, r in RULES]
# Gemini API keys / generic long secrets must never be echoed by us either.
_KEY_LIKE = re.compile(r"AIza[0-9A-Za-z_-]{20,}")


def redact(text: str) -> str:
    for rx, repl in _COMPILED:
        text = rx.sub(repl, text)
    return _KEY_LIKE.sub("[REDACTED_SECRET]", text)


def redact_obj(obj: Any) -> Any:
    """Redact every string inside a JSON-like structure (keys untouched)."""
    if isinstance(obj, str):
        return redact(obj)
    if isinstance(obj, list):
        return [redact_obj(x) for x in obj]
    if isinstance(obj, dict):
        return {k: redact_obj(v) for k, v in obj.items()}
    return obj


def contains_sensitive(text: str) -> bool:
    """True if `text` still matches a sensitive pattern. Used by tests and a last-gate assertion on prompts."""
    probes = [r"(^|[^0-9A-Za-z])[0-9]{15,19}([^0-9A-Za-z]|$)", r"credit_card_(number|cvv)[^0-9]{1,8}[0-9]",
              r"[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+\.[A-Za-z]{2,}", r"\b[0-9]{1,3}(\.[0-9]{1,3}){3}\b"]
    return any(re.search(p, text) for p in probes)


def assert_clean(payload: Any) -> None:
    """Last gate before anything leaves for an external model."""
    if contains_sensitive(json.dumps(payload, default=str)):
        raise ValueError("refusing to send: sensitive data pattern survived redaction")
