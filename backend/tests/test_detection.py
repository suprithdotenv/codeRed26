import random

from app.services.detection import (CONFIRM_CHECKS, MIN_BASELINE_POINTS, compute_baseline, evaluate_metric,
                                    evaluate_rules, ewma, robust_z)
from app.services.prom import CATALOG

LAT, ERR = CATALOG["latency_p95"], CATALOG["error_rate"]


def noisy(n, mu=100.0, sd=3.0, seed=1):
    r = random.Random(seed)
    return [mu + r.gauss(0, sd) for _ in range(n)]


def test_constant_series_mad_zero_is_safe():
    b = compute_baseline([5.0] * 40, scale_floor=1.0)
    assert b.raw_mad == 0 and b.mad > 0  # floor prevents division by zero
    assert abs(robust_z(5.0, b)) < 1e-9
    assert robust_z(50.0, b) > 3.5


def test_learning_until_enough_history():
    s = evaluate_metric(LAT, noisy(MIN_BASELINE_POINTS), rps=5)
    assert s.status == "learning"


def test_sustained_shift_fires_only_after_three_checks():
    base = noisy(60)
    for k in (1, 2):
        assert evaluate_metric(LAT, base + [400.0] * k, rps=5).status == "normal"  # not yet sustained
    s = evaluate_metric(LAT, base + [400.0] * CONFIRM_CHECKS, rps=5)
    assert s.status == "anomalous" and s.consecutive == 3 and s.ewma_confirmed and s.z > 3.5


def test_single_spike_is_filtered():
    s = evaluate_metric(LAT, noisy(60) + [400.0, 101.0, 99.0], rps=5)
    assert s.status == "normal"


def test_low_traffic_suppresses_statistical_rate_alert():
    s = evaluate_metric(ERR, [0.0] * 60 + [30.0] * 3, rps=0.05)
    assert s.status == "normal" and s.traffic_ok is False and "gate" in s.detail


def test_normal_jitter_does_not_alert():
    assert evaluate_metric(LAT, noisy(90, seed=7), rps=5).status == "normal"


def test_ewma_weights_recent_values():
    e = ewma([0, 0, 0, 10, 10, 10], 0.5)
    assert e[-1] > e[3] > 0


def test_critical_rules_fire_immediately():
    sigs = evaluate_rules("x", {"error_rate": 35.0, "throughput": 2.0, "memory_pct": 96.0, "restarts_5m": 4.0,
                                "replicas_available": 0.0}, baseline_rps=3.0)
    assert {s.rule for s in sigs} == {"error_rate>=20%", "memory>=95%", "repeated_crashes", "service_unavailable"}


def test_traffic_near_zero_requires_normally_busy_service():
    assert any(s.rule == "traffic_near_zero" for s in evaluate_rules("x", {"throughput": 0.0}, baseline_rps=3.0))
    assert not evaluate_rules("x", {"throughput": 0.0}, baseline_rps=0.05)  # never had traffic: not an outage signal
    assert not evaluate_rules("x", {"error_rate": 50.0, "throughput": 0.0}, baseline_rps=None)
