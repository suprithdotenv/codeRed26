import re
from pathlib import Path

from app.services.redaction import RULES, assert_clean, contains_sensitive, redact, redact_obj

# Fake, non-real numbers built at runtime so no card-like literal sits in the repo.
PAN = "4" + "1" * 15
CVV = "123"


def test_payment_log_line_is_redacted():
    line = ('{"message":"PaymentService#Charge invoked with request {\\"credit_card\\":{\\"credit_card_number\\":\\"%s\\",'
            '\\"credit_card_cvv\\":%s,\\"credit_card_expiration_year\\":2092}}"}' % (PAN, CVV))
    out = redact(line)
    assert PAN not in out and f"cvv\\\":{CVV}" not in out and "2092" not in out
    assert "[REDACTED_PAN]" in out and "[REDACTED_CVV]" in out and "[REDACTED_EXP]" in out
    assert not contains_sensitive(out)


def test_other_sensitive_values():
    out = redact("order sent to jane.doe@example.com from 10.244.0.30 visa ending 8909 Authorization: Bearer abc.DEF-123_xyz")
    for leaked in ("jane.doe@example.com", "10.244.0.30", "8909", "abc.DEF-123_xyz"):
        assert leaked not in out


def test_epoch_millis_and_trace_ids_survive():
    s = '{"time":1796568165860,"trace_id":"a7011efa5b2c4d3e8f9a0b1c2d3e4f50","latency_ms":4800}'
    assert redact(s) == s  # 13-digit epoch must not be mistaken for a PAN


def test_digit_runs_inside_ids_are_not_mangled_but_bare_pans_are():
    tid = "1234567890123456abcdef0123456789"  # trace id that happens to start with 16 digits
    s = f"Trace {tid}: 29 spans; pod paymentservice-67fdd6ff9c-pc9gr; deploy 4f3a9c1d2b7e8a60"
    assert redact(s) == s and not contains_sensitive(s)
    # a bare 19-digit number is indistinguishable from a card number: redacted on the safe side (documented)
    assert "[REDACTED_PAN]" in redact("ts=1796571021771459419 done")
    assert PAN not in redact(f'card "{PAN}" declined') and PAN not in redact(f"num={PAN}")
    assert PAN not in redact(PAN) and contains_sensitive(f"x {PAN} y")


def test_redact_obj_and_assert_clean():
    assert redact_obj({"a": ["x@y.io"], "n": 5})["a"] == ["[REDACTED_EMAIL]"]
    try:
        assert_clean({"m": PAN})
    except ValueError:
        return
    raise AssertionError("assert_clean must refuse a raw PAN")


def test_rules_match_collector_config():
    """The OTel log agent and the backend must redact identically."""
    cfg = (Path(__file__).resolve().parents[2] / "infra" / "observability" / "60-otel-logs.yaml").read_text()
    collector = re.findall(r'replace_pattern\(body, "((?:[^"\\]|\\.)*)", "((?:[^"\\]|\\.)*)"\)', cfg)
    assert len(collector) == len(RULES)
    for (cp, _), (bp, _) in zip(collector, RULES):
        assert cp == bp, f"collector pattern {cp!r} != backend pattern {bp!r}"
