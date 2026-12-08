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


# ----------------------------------------------------------------------------- low-volume error rate (R5)
def _err_rules(err, rps):
    return [s for s in evaluate_rules("x", {"error_rate": err, "throughput": rps}, baseline_rps=None) if s.metric == "error_rate"]


def test_one_failure_in_three_calls_is_not_an_incident():
    # 1 of 3 calls in the 1-minute window: 33.3% at 0.05 req/s. This is what raised a critical incident every hour or two.
    assert not _err_rules(100 / 3, 3 / 60)


def test_two_failures_in_a_minute_still_below_the_count_gate():
    assert not _err_rules(40.0, 5 / 60)       # 2 failed calls
    assert not _err_rules(100.0, 2 / 60)      # 2 failed calls and a 100% rate: still only 2 events


def test_genuine_failures_still_fire():
    assert _err_rules(100.0, 3 / 60)          # every one of 3 calls failed
    assert _err_rules(100.0, 4 / 60)          # payment-like volume, fully failing
    assert _err_rules(25.0, 20 / 60)          # 5 failed of 20
    sig = _err_rules(50.0, 0.5)[0]            # 15 failed in the minute
    assert sig.rule == "error_rate>=20%" and "15 failed calls" in sig.detail


def test_error_rate_rule_keeps_its_existing_gates():
    assert not _err_rules(19.9, 5.0)          # below the 20% threshold even with plenty of failures
    assert not _err_rules(100.0, 0.04)        # below the 0.05 req/s traffic gate
    assert not evaluate_rules("x", {"error_rate": 90.0}, baseline_rps=None)  # unknown traffic: never alert


# ----------------------------------------------------------------------------- rollout / readiness (R6)
def _unready(**latest):
    return [s for s in evaluate_rules("x", {"throughput": 1.0, **latest}, baseline_rps=None) if s.metric == "pods_unready"]


def test_pod_that_failed_readiness_raises_a_rollout_alert():
    sigs = _unready(pods_unready=1.0, replicas_available=1.0)
    assert len(sigs) == 1 and sigs[0].rule == "rollout_not_ready" and sigs[0].status == "rule"
    assert "readiness" in sigs[0].detail


def test_no_unready_pods_no_alert():
    assert not _unready(pods_unready=0.0, replicas_available=1.0)
    assert not _unready(replicas_available=1.0)              # metric missing: never invented


def test_rollout_alert_defers_to_the_unavailable_rule():
    # with no replica available the critical service_unavailable rule already says it; do not add a second alert
    assert not _unready(pods_unready=1.0, replicas_available=0.0)


def test_rollout_alert_is_medium_severity_and_other_rules_stay_critical():
    from app.services.detection import severity_for
    roll = _unready(pods_unready=2.0, replicas_available=2.0)[0]
    assert severity_for(roll) == "medium"
    crit = [s for s in evaluate_rules("x", {"replicas_available": 0.0}, baseline_rps=None)][0]
    assert severity_for(crit) == "critical"


def test_new_metric_is_catalogued_but_not_statistically_evaluated():
    assert "pods_unready" in CATALOG and CATALOG["pods_unready"].source == "cluster"
    import inspect

    import app.worker as w
    assert '"pods_unready"' not in inspect.getsource(w.analyse)   # rule-only: no statistical baseline on a 0/1 signal


# ----------------------------------------------------------------------------- fast confirmation of extreme deviations
def test_extreme_sustained_latency_fires_after_two_checks():
    base = noisy(60)                                   # ~100 ms, sd 3
    assert evaluate_metric(LAT, base + [1000.0], rps=5).status == "normal"                  # one point is never enough
    assert evaluate_metric(LAT, base + [1000.0, 1000.0], rps=5).status == "anomalous"       # 10x the median, two checks in a row


def test_moderate_shift_still_needs_three_checks():
    base = noisy(60)
    assert evaluate_metric(LAT, base + [400.0, 400.0], rps=5).status == "normal"            # 4x: below the 5x ratio guard
    assert evaluate_metric(LAT, base + [400.0, 400.0, 400.0], rps=5).status == "anomalous"


def test_two_extreme_points_with_a_normal_one_between_do_not_fire():
    base = noisy(60)
    assert evaluate_metric(LAT, base + [1000.0, 100.0, 1000.0], rps=5).status == "normal"   # not consecutive


def test_fast_path_never_applies_to_metrics_that_alert_downwards_or_without_traffic():
    thr = CATALOG["throughput"]
    assert thr.direction != "up"                       # the fast path is for upward deviations only
    assert evaluate_metric(thr, noisy(60, mu=50, sd=2) + [0.0, 0.0], rps=0.0).status == "normal"
    low_traffic = evaluate_metric(ERR, noisy(60, mu=1, sd=0.2) + [60.0, 60.0], rps=0.05)     # error rate needs real traffic
    assert low_traffic.status == "normal"


def test_statistical_memory_shift_far_below_the_limit_is_not_an_incident():
    mem = CATALOG["memory_pct"]
    quiet = [41.0 + (i % 3) * 0.3 for i in range(60)]
    s = evaluate_metric(mem, quiet + [50.0, 50.5, 50.2], rps=None)                 # +9 points on a very quiet series: huge z, no OOM risk
    assert s.status == "normal" and "minimum" in s.detail
    assert evaluate_metric(mem, quiet + [88.0, 89.0, 88.5], rps=None).status == "anomalous"   # a genuine rise toward the limit still fires
    assert any(x.rule == "memory>=95%" for x in evaluate_rules("checkoutservice", {"memory_pct": 96.0}, None))   # the critical rule is untouched
