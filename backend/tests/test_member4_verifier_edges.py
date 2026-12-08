"""Member 4: verifier edge cases a real Gemini reply will produce.

The "fixed" section covers five cases where the verifier used to mark a CORRECT claim as CONTRADICTED
(rounding, punctuation, thousands separators, unit synonyms, negation). The "guards" section proves the fixes did
not loosen it: wrong numbers, wrong units, empty quotes and denied-but-real deployments are still caught.
"""
from datetime import datetime, timezone

from app.services.verification import CONTRADICTED, NEEDS, VERIFIED, Ev, verify_claim

T = datetime(2026, 12, 7, 13, 5, 0, tzinfo=timezone.utc)
WINDOW = (datetime(2026, 12, 7, 12, 40, tzinfo=timezone.utc), datetime(2026, 12, 7, 13, 11, tzinfo=timezone.utc))
Q = {"prometheus": "OK", "loki": "OK", "jaeger": "OK", "kubernetes": "OK"}
EV = {
    "EV-001": Ev("EV-001", "prometheus", "metric", T, "error_rate for paymentservice = 18.4% (baseline 0.3%)", 18.4, "%"),
    "EV-002": Ev("EV-002", "loki", "log", datetime(2026, 12, 7, 13, 4, 58, tzinfo=timezone.utc),
                 'level=error msg="charge failed: upstream timeout after 3000ms"'),
    "EV-003": Ev("EV-003", "jaeger", "trace", T, "PaymentService/Charge 3002ms DEADLINE_EXCEEDED", 3002, "ms"),
    "EV-004": Ev("EV-004", "loki", "log", T, "provider timeout set to 10,000 ms"),
    "EV-009": Ev("EV-009", "kubernetes", "k8s_rollout", T, "No rollout of cartservice within the investigation window",
                 meta={"rollout_in_window": False}),
    "EV-010": Ev("EV-010", "kubernetes", "k8s_event", T, "container server terminated: reason=OOMKilled exitCode=137"),
}


def check(claim):
    return verify_claim(claim, EV, Q, WINDOW)


# ---------------------------------------------------------------- behaviour that is already right
def test_exact_value_and_quote_verify():
    out, _ = check({"type": "fact", "text": "x", "evidence_ids": ["EV-001"], "value": 18.4, "unit": "%"})
    assert out == VERIFIED
    out, _ = check({"type": "fact", "text": "x", "evidence_ids": ["EV-002"], "quote": "upstream timeout after 3000ms"})
    assert out == VERIFIED


def test_quote_is_case_and_whitespace_insensitive():
    out, _ = check({"type": "fact", "text": "x", "evidence_ids": ["EV-002"], "quote": "Upstream   Timeout after 3000ms"})
    assert out == VERIFIED


def test_timestamp_with_ist_offset_is_understood():
    # 18:34:58+05:30 is 13:04:58Z, the time of EV-002
    out, c = check({"type": "fact", "text": "x", "evidence_ids": ["EV-002"], "quote": "upstream timeout", "at": "2026-12-07T18:34:58+05:30"})
    assert out == VERIFIED, c["timestamp_fits"]


def test_naive_ist_timestamp_is_rejected_not_silently_accepted():
    # without an offset the time is read as UTC, so 18:34 is 5.5 h away from the record -> flagged
    out, c = check({"type": "fact", "text": "x", "evidence_ids": ["EV-002"], "quote": "upstream timeout", "at": "2026-12-07T18:34:58"})
    assert out == CONTRADICTED and c["timestamp_fits"]["pass"] is False


def test_lowercased_evidence_id_counts_as_invented():
    # strict by design: IDs are exact. Worth knowing - a model that lowercases IDs will look like it hallucinates.
    out, c = check({"type": "fact", "text": "x", "evidence_ids": ["ev-001"], "value": 18.4})
    assert out == CONTRADICTED and c["evidence_exists"]["invented"] == ["ev-001"]


def test_wrong_number_is_contradicted():
    out, _ = check({"type": "fact", "text": "x", "evidence_ids": ["EV-001"], "value": 25.0, "unit": "%"})
    assert out == CONTRADICTED


def test_causal_claim_never_verified_even_with_two_sources():
    out, c = check({"type": "causal", "text": "The 3000ms timeout caused the failures", "evidence_ids": ["EV-002", "EV-003"]})
    assert out == NEEDS and c["supports"]["causal_status"] == "supported_hypothesis"


# ---------------------------------------------------------------- fixed (used to be wrongly CONTRADICTED)
def test_rounded_percentage_should_not_be_contradicted():
    out, _ = check({"type": "fact", "text": "error rate about 18%", "evidence_ids": ["EV-001"], "value": 18, "unit": "%"})
    assert out != CONTRADICTED


def test_quote_with_trailing_period_should_match():
    out, _ = check({"type": "fact", "text": "x", "evidence_ids": ["EV-002"], "quote": "charge failed: upstream timeout after 3000ms."})
    assert out == VERIFIED


def test_thousands_separator_in_record():
    out, _ = check({"type": "fact", "text": "x", "evidence_ids": ["EV-004"], "value": 10000, "unit": "ms"})
    assert out == VERIFIED


def test_unit_synonym_should_match():
    out, _ = check({"type": "fact", "text": "x", "evidence_ids": ["EV-003"], "value": 3002, "unit": "milliseconds"})
    assert out == VERIFIED


def test_negated_deployment_claim_is_not_contradicted():
    out, _ = check({"type": "causal", "text": "cartservice was OOMKilled; this was not a deployment or config change",
                    "evidence_ids": ["EV-010", "EV-009"]})
    assert out != CONTRADICTED


# ---------------------------------------------------------------- guards: the fixes must not loosen the verifier
def test_rounding_in_wrong_direction_still_contradicted():
    out, _ = check({"type": "fact", "text": "x", "evidence_ids": ["EV-001"], "value": 19, "unit": "%"})  # 18.4 does not round to 19
    assert out == CONTRADICTED


def test_quote_of_only_punctuation_matches_nothing():
    out, c = check({"type": "fact", "text": "x", "evidence_ids": ["EV-002"], "quote": " . "})
    assert out != VERIFIED and c["quote_matches"]["pass"] is not True


def test_seconds_are_not_milliseconds():
    out, _ = check({"type": "fact", "text": "x", "evidence_ids": ["EV-003"], "value": 3002, "unit": "seconds"})
    assert out == CONTRADICTED


def test_misquote_still_contradicted():
    out, _ = check({"type": "fact", "text": "x", "evidence_ids": ["EV-002"], "quote": "upstream timeout after 5000ms."})
    assert out == CONTRADICTED


def test_short_comma_lists_are_not_merged():
    ev = {"EV-005": Ev("EV-005", "loki", "log", T, "retry delays 1,2,4 seconds")}
    out, _ = verify_claim({"type": "fact", "text": "x", "evidence_ids": ["EV-005"], "value": 124}, ev, Q, WINDOW)
    assert out == CONTRADICTED


def test_denied_deployment_contradicted_when_rollout_happened():
    ev = dict(EV, **{"EV-011": Ev("EV-011", "kubernetes", "k8s_rollout", T, "Rollout of cartservice revision 5",
                                  meta={"rollout_in_window": True})})
    out, c = verify_claim({"type": "causal", "text": "This was not a deployment problem", "evidence_ids": ["EV-010", "EV-011"]},
                          ev, Q, WINDOW)
    assert out == CONTRADICTED and "rules out a deployment" in c["supports"]["detail"]


def test_partly_negated_deployment_claim_keeps_the_deployment_rule():
    # first mention negated, second asserted -> still a deployment claim, still contradicted by "no rollout"
    out, _ = check({"type": "causal", "text": "No errors before the deployment, so the deployment caused it",
                    "evidence_ids": ["EV-010", "EV-009"]})
    assert out == CONTRADICTED
