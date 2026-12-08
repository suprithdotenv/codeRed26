"""Hybrid anomaly detection (PDF §5): MAD robust z-score + EWMA trend confirmation + 3 consecutive checks,
plus immediate critical rules. MAD/EWMA are plain robust statistics, not a trained model.

Pure functions: no I/O, fully unit-testable. Statelessness trick: "three consecutive abnormal checks" is
evaluated by scoring each of the last three points against the SAME baseline (history before them), so the
result is identical whether the worker ran continuously or was just restarted."""
from __future__ import annotations

import math
from dataclasses import asdict, dataclass, field
from statistics import mean, median

from app.services.prom import MetricDef

MAD_THRESHOLD = 3.5          # PDF §5.4
CONSISTENCY = 0.6745         # PDF §5.4: z = 0.6745 * (x - median) / MAD
EWMA_LAMBDA = 0.3            # configurable per metric (PDF §5.5); one default is used for all metrics here
EWMA_LIMIT_SIGMAS = 2.0      # EWMA must sit this many robust sigmas from the median to confirm a trend
CONFIRM_CHECKS = 3           # PDF §5.6 (~90 s at 30 s)
# Fast confirmation for EXTREME, sustained deviations. A fault that is 200x the normal latency can be over (or rolled back) before
# three 30 s checks have passed. Two consecutive checks suffice only when every one of them is far outside the learned range
# (robust z >= FAST_Z) AND at least FAST_RATIO times the learned median, on a metric that alerts upwards. Ordinary drift keeps
# the 3-check rule.
FAST_CONFIRM_CHECKS = 2
FAST_Z = 20.0
FAST_RATIO = 5.0
# Absolute floor for STATISTICAL alerts on upward metrics: a shift is only worth an incident if the value itself is worth worrying about.
# Memory at 41% -> 50% (or a 70-77% start-up peak of a replaced pod) is a large robust-z on a quiet series but no OOM risk (and it recurs after every pod
# replacement while a new pod warms up). Real memory problems are caught by the >=95% rule and the crash-loop rule.
STATISTICAL_MIN_VALUE = {"memory_pct": 80.0}
MIN_BASELINE_POINTS = 20     # fewer points than this => "learning", never an alert
MIN_RPS_FOR_STATISTICAL = 0.2  # statistical alerts on rate-based metrics need real traffic (PDF §5.6)
NEAR_ZERO_RPS = 0.01
NORMALLY_BUSY_RPS = 0.5

# PDF §5.7 thresholds ("configurable examples, not universal values").
RULE_ERROR_RATE_PCT = 20.0
RULE_MEMORY_PCT = 95.0
RULE_RESTARTS_5M = 3.0
# A rate is meaningless on a handful of calls: 1 failure out of 3 is "33%". The error-rate rule therefore also needs this
# many FAILED calls inside its 1-minute window (a fully failing service at 0.05 req/s has 3 failures a minute, so it still fires).
RULE_MIN_FAILED_CALLS = 3.0
RULE_UNREADY_PODS = 1.0         # pods that failed readiness in the last 2 minutes (rollout / configuration problem)
# Database-connection rule (>= 90%) is NOT applicable here: Online Boutique has no database connection pool.


@dataclass
class Baseline:
    median: float
    mad: float            # effective MAD actually used (after the noise floor), never 0
    raw_mad: float
    sigma: float          # robust sigma = MAD / 0.6745
    n: int

    @property
    def band(self) -> tuple[float, float]:
        """Learned normal range shown as the green band: median +/- MAD_THRESHOLD robust-sigmas."""
        return self.median - MAD_THRESHOLD * self.sigma, self.median + MAD_THRESHOLD * self.sigma


def compute_baseline(values: list[float], scale_floor: float) -> Baseline | None:
    if len(values) < MIN_BASELINE_POINTS:
        return None
    med = median(values)
    raw_mad = median(abs(v - med) for v in values)
    mad = raw_mad
    if mad == 0:
        # constant series: fall back to the mean absolute deviation (x1.2533 makes it comparable to sigma), then to
        # the metric's noise floor. Never divide by zero (PDF §5.4).
        mean_ad = mean(abs(v - med) for v in values)
        mad = mean_ad * 0.6745 * 1.2533 if mean_ad > 0 else 0.0
    mad = max(mad, scale_floor * CONSISTENCY)  # noise floor: tiny MAD must not make jitter look like an incident
    return Baseline(med, mad, raw_mad, mad / CONSISTENCY, len(values))


def robust_z(x: float, b: Baseline) -> float:
    return CONSISTENCY * (x - b.median) / b.mad


def ewma(values: list[float], lam: float = EWMA_LAMBDA, seed: float | None = None) -> list[float]:
    out: list[float] = []
    prev = values[0] if seed is None else seed
    for x in values:
        prev = lam * x + (1 - lam) * prev
        out.append(prev)
    return out


@dataclass
class Signal:
    metric: str
    status: str                      # learning | normal | anomalous | rule
    current: float | None = None
    baseline_median: float | None = None
    band_low: float | None = None
    band_high: float | None = None
    z: float | None = None
    ewma_now: float | None = None
    ewma_confirmed: bool | None = None
    consecutive: int = 0
    traffic_ok: bool | None = None
    rule: str | None = None
    detail: str = ""
    extra: dict = field(default_factory=dict)

    def as_dict(self) -> dict:
        return asdict(self)


def _directional(z: float, direction: str) -> bool:
    if direction == "up":
        return z > MAD_THRESHOLD
    if direction == "down":
        return z < -MAD_THRESHOLD
    return abs(z) > MAD_THRESHOLD


def evaluate_metric(m: MetricDef, history: list[float], rps: float | None) -> Signal:
    """Statistical evaluation of the LAST point of `history` (oldest -> newest, 30 s apart)."""
    if len(history) < MIN_BASELINE_POINTS + CONFIRM_CHECKS:
        return Signal(m.name, "learning", current=history[-1] if history else None,
                      detail=f"only {len(history)} samples; need {MIN_BASELINE_POINTS + CONFIRM_CHECKS} to learn a normal range")
    train, recent = history[:-CONFIRM_CHECKS], history[-CONFIRM_CHECKS:]
    b = compute_baseline(train, m.scale_floor)
    if b is None:
        return Signal(m.name, "learning", current=history[-1], detail="baseline window too short")
    zs = [robust_z(x, b) for x in recent]
    smoothed = ewma(train + recent, seed=b.median)
    ew_recent = smoothed[-CONFIRM_CHECKS:]
    sign = -1 if m.direction == "down" else 1
    ew_ok = [sign * (e - b.median) > EWMA_LIMIT_SIGMAS * b.sigma for e in ew_recent]
    trend_up = ew_recent[-1] * sign > smoothed[-CONFIRM_CHECKS - 1] * sign
    abnormal = [_directional(z, m.direction) for z in zs]
    # trailing count of consecutive abnormal checks (0..3)
    consecutive = 0
    for a in reversed(abnormal):
        if not a:
            break
        consecutive += 1
    confirmed = bool(ew_ok[-1] and trend_up)
    traffic_ok = True if (not m.rate_based or rps is None) else rps >= MIN_RPS_FOR_STATISTICAL
    lo, hi = b.band
    fast = (m.direction == "up" and consecutive >= FAST_CONFIRM_CHECKS
            and all(z >= FAST_Z and x >= FAST_RATIO * max(b.median, m.scale_floor) for z, x in zip(zs[-FAST_CONFIRM_CHECKS:], recent[-FAST_CONFIRM_CHECKS:])))
    worth_alerting = history[-1] >= STATISTICAL_MIN_VALUE.get(m.name, float("-inf"))
    fire = (consecutive >= CONFIRM_CHECKS or fast) and confirmed and traffic_ok and worth_alerting
    if m.rate_based and rps is None:
        traffic_ok = None  # unknown traffic: do not alert statistically (see worker)
        fire = False
    sig = Signal(m.name, "anomalous" if fire else "normal", current=history[-1], baseline_median=b.median,
                 band_low=lo, band_high=hi, z=zs[-1], ewma_now=ew_recent[-1], ewma_confirmed=confirmed,
                 consecutive=consecutive, traffic_ok=traffic_ok)
    if consecutive and not fire:
        why = []
        if consecutive < CONFIRM_CHECKS and not fast:
            why.append(f"only {consecutive}/{CONFIRM_CHECKS} consecutive abnormal checks")
        if not confirmed:
            why.append("EWMA does not confirm a sustained trend")
        if not worth_alerting:
            why.append(f"value {history[-1]:.1f} is below the {STATISTICAL_MIN_VALUE[m.name]:.0f} minimum for a statistical {m.name} alert")
        if traffic_ok is False:
            why.append(f"traffic {rps:.2f} req/s below the {MIN_RPS_FOR_STATISTICAL} req/s gate")
        sig.detail = "suspect, not alerting: " + "; ".join(why)
    return sig


def evaluate_rules(service: str, latest: dict[str, float | None], baseline_rps: float | None) -> list[Signal]:
    """Critical predefined rules: fire immediately, no confirmation window (PDF §5.7)."""
    out: list[Signal] = []
    err, mem, rst = latest.get("error_rate"), latest.get("memory_pct"), latest.get("restarts_5m")
    rps, avail = latest.get("throughput"), latest.get("replicas_available")
    failed = (err / 100.0) * (rps or 0.0) * 60.0 if err is not None else None  # failed calls inside the 1-minute rate window
    if err is not None and err >= RULE_ERROR_RATE_PCT and (rps or 0) >= 0.05 and (failed or 0.0) >= RULE_MIN_FAILED_CALLS:
        out.append(Signal("error_rate", "rule", current=err, rule="error_rate>=20%",
                          detail=f"error rate {err:.1f}% >= {RULE_ERROR_RATE_PCT:.0f}% ({failed:.0f} failed calls in the last minute)"))
    if mem is not None and mem >= RULE_MEMORY_PCT:
        out.append(Signal("memory_pct", "rule", current=mem, rule="memory>=95%",
                          detail=f"memory {mem:.1f}% of limit >= {RULE_MEMORY_PCT:.0f}%"))
    if rst is not None and rst >= RULE_RESTARTS_5M:
        out.append(Signal("restarts_5m", "rule", current=rst, rule="repeated_crashes",
                          detail=f"{rst:.0f} container restarts in 5 min >= {RULE_RESTARTS_5M:.0f}"))
    if avail is not None and avail < 0.5:
        out.append(Signal("replicas_available", "rule", current=avail, rule="service_unavailable",
                          detail="no available replicas (deployment scaled to zero or all pods down)"))
    unready = latest.get("pods_unready")
    # Only when the service is still serving: if no replica is available the critical service_unavailable rule already says so.
    if unready is not None and unready >= RULE_UNREADY_PODS and (avail is None or avail >= 0.5):
        out.append(Signal("pods_unready", "rule", current=unready, rule="rollout_not_ready",
                          detail=f"{unready:.0f} pod(s) were replaced or failed readiness in the last 2 minutes (a pod failure, rollout or "
                                 "configuration problem); the service is still served by its other replicas"))
    if rps is not None and rps < NEAR_ZERO_RPS and baseline_rps is not None and baseline_rps >= NORMALLY_BUSY_RPS:
        out.append(Signal("throughput", "rule", current=rps, rule="traffic_near_zero",
                          baseline_median=baseline_rps,
                          detail=f"traffic {rps:.3f} req/s while normally ~{baseline_rps:.2f} req/s"))
    return out


def severity_for(sig: Signal) -> str:
    if sig.status == "rule":
        return "medium" if sig.rule == "rollout_not_ready" else "critical"
    if sig.metric in ("error_rate", "latency_p95"):
        return "high" if (sig.z or 0) > 10 else "medium"
    return "medium" if not math.isinf(sig.z or 0) else "high"
