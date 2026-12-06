from datetime import datetime, timedelta, timezone

from app.services.verification import (CONTRADICTED, NEEDS, UNVERIFIABLE, VERIFIED, Ev, support_rate, verify_claim,
                                       verify_hypotheses)

T0 = datetime(2026, 12, 6, 10, 30, 0, tzinfo=timezone.utc)
WIN = (T0 - timedelta(minutes=5), T0 + timedelta(minutes=5))
EV = {
    "EV-001": Ev("EV-001", "loki", "log", T0 - timedelta(seconds=15), 'pool error: "Connection pool exhausted" in checkout'),
    "EV-002": Ev("EV-002", "prometheus", "metric", T0, "Database connections peak 95 % of limit", value=95.0, unit="%"),
    "EV-003": Ev("EV-003", "kubernetes", "k8s_rollout", T0 - timedelta(hours=2), "No rollout of payment within the window",
                 meta={"rollout_in_window": False}),
    "EV-004": Ev("EV-004", "loki", "log", T0 - timedelta(hours=3), "old line"),
}
Q = {"loki": "OK", "prometheus": "OK", "kubernetes": "OK", "jaeger": "SAMPLED"}


def v(**c):
    c.setdefault("type", "fact")
    return verify_claim(c, EV, Q, WIN)[0]


def test_verified_quote_and_value():
    assert v(text="pool exhausted", evidence_ids=["EV-001"], quote="connection  POOL exhausted") == VERIFIED
    assert v(text="95%", evidence_ids=["EV-002"], value=95, unit="%") == VERIFIED


def test_invented_evidence_id_is_contradicted_and_flagged():
    out, checks = verify_claim({"type": "fact", "text": "x", "evidence_ids": ["EV-999"]}, EV, Q, WIN)
    assert out == CONTRADICTED and checks["evidence_exists"]["invented"] == ["EV-999"]


def test_wrong_quote_and_wrong_number_are_contradicted():
    assert v(text="t", evidence_ids=["EV-001"], quote="disk full") == CONTRADICTED
    assert v(text="t", evidence_ids=["EV-002"], value=40, unit="%") == CONTRADICTED
    assert v(text="t", evidence_ids=["EV-002"], value=95, unit="ms") == CONTRADICTED  # unit mismatch


def test_wrong_timestamp_is_contradicted_and_out_of_window_is_not_verified():
    assert v(text="t", evidence_ids=["EV-002"], value=95, at=(T0 + timedelta(minutes=3)).isoformat()) == CONTRADICTED
    assert v(text="t", evidence_ids=["EV-004"], quote="old line") == NEEDS  # exists, but outside the window


def test_fact_without_checkable_quote_or_value_needs_more_evidence():
    assert v(text="something happened", evidence_ids=["EV-001"]) == NEEDS


def test_no_citation_needs_evidence_or_unverifiable_when_source_down():
    assert v(text="database connection spike", evidence_ids=[]) == NEEDS
    q = dict(Q, loki="ERROR")
    assert verify_claim({"type": "fact", "text": "the logs show timeouts", "evidence_ids": []}, EV, q, WIN)[0] == UNVERIFIABLE


def test_causal_claim_is_never_verified_by_records_alone():
    out, checks = verify_claim({"type": "causal", "text": "Pool exhaustion caused the incident", "evidence_ids": ["EV-001", "EV-002"]}, EV, Q, WIN)
    assert out == NEEDS and checks["supports"]["causal_status"] == "supported_hypothesis"
    out, checks = verify_claim({"type": "causal", "text": "Pool exhaustion caused it", "evidence_ids": ["EV-001"]}, EV, Q, WIN)
    assert out == NEEDS and checks["supports"]["causal_status"] == "insufficient"


def test_deployment_theory_contradicted_by_kubernetes_records():
    out, checks = verify_claim({"type": "causal", "text": "A faulty deployment rollout caused the failure", "evidence_ids": ["EV-003"]},
                               EV, Q, (T0 - timedelta(hours=3), T0 + timedelta(minutes=5)))
    assert out == CONTRADICTED and "no rollout" in checks["supports"]["detail"]
    assert verify_claim({"type": "causal", "text": "Faulty deployment", "evidence_ids": ["EV-001"]}, EV, Q, WIN)[0] == NEEDS


def test_hypotheses_flatten_and_support_rate():
    hyps = [{"rank": 1, "cause": "Pool exhaustion", "reasoning": "r", "supporting_evidence": ["EV-001", "EV-002"], "contradicting_evidence": ["EV-777"],
             "claims": [{"type": "fact", "text": "95%", "evidence_ids": ["EV-002"], "value": 95, "unit": "%"},
                        {"type": "fact", "text": "bogus", "evidence_ids": ["EV-001"], "quote": "nope"}]}]
    res = verify_hypotheses(hyps, EV, Q, WIN)
    rate = support_rate(res)
    assert rate["fact_claims"] == 3 and rate["verified"] == 1 and rate["invented_references"] == 1 and rate["contradicted"] == 2
    assert abs(rate["support_rate"] - 1 / 3) < 1e-9
