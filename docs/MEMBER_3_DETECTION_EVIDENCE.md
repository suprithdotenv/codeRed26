# Member 3: Detection, Incident Management and Evidence Engine

Turns raw telemetry into meaningful incidents and evidence for the AI investigator (work division, Member 3).
PPT steps covered: **1 Monitor, 2 Detect, 3 Alert, 4 Retrieve**, and the evidence package handed to step 5 (Investigate).

```
Prometheus ──every 30 s──▶ worker.py ──▶ detection.py ──POST /incidents/events──▶ incident_manager.py ──▶ SQLite
   (Member 2)                (monitor)    (MAD + EWMA + rules)                     │  dedup · cooldown · grouping · origin
                                                                                    ▼
Loki · Jaeger · Kubernetes · Prometheus ◀── adapters.py ◀── evidence.py (retrieve, normalise, rank, flag gaps)
                                                                                    │
                                              evidence_package.py ──▶ investigation.py ──▶ Gemini   (Member 4)
                                                       └──▶ GET /incidents/{id}/evidence/package (what the AI is given)
```

## Files

| File | Responsibility |
|---|---|
| `backend/app/worker.py` | Monitoring worker: reads 60 min of metrics every `poll_interval_s` (30 s), runs detection, posts events, sends a heartbeat |
| `backend/app/services/detection.py` | Hybrid detection: MAD robust z-score, EWMA trend, consecutive checks, traffic gate, critical rules. Pure functions |
| `backend/app/services/incident_manager.py` | Incident creation, duplicate suppression, dependency-based grouping, suspected origin |
| `backend/app/services/cooldown.py` | Holds back a statistical alert that re-fires right after its incident was resolved |
| `backend/app/services/evidence.py` | Investigation context, targeted retrieval, persistence with stable `EV-nnn` IDs, source states, gaps |
| `backend/app/services/adapters.py` | Read-only adapters for Prometheus, Loki, Jaeger, Kubernetes; normalisation and OK/EMPTY/ERROR/SAMPLED |
| `backend/app/services/evidence_package.py` | The redacted, size-bounded JSON package the AI receives |
| `backend/app/api/v1/routes_evidence.py` | `GET /api/v1/incidents/{id}/evidence/package` (read-only) |
| `config/topology.yaml` | Service dependency map used for grouping and origin |

## 1. Monitoring worker

Every 30 s: one Prometheus range query per catalog metric (`error_rate`, `latency_p95`, `throughput`, `cpu`, `memory_pct`,
`restarts_5m`, `pods_unready`, `replicas_available`) over the last 60 minutes, then detection per service. It never reads
log lines and never calls Gemini. A Prometheus failure is reported in the heartbeat (`ok=false`), never treated as "healthy".

Run: `cd backend && .venv/bin/python -m app.worker` (`--once --dry` evaluates and prints without posting).

## 2. Hybrid detection (PPT slide 2)

**Statistical check, run first** (`evaluate_metric`), on error rate, latency p95, CPU and memory:

| Step | Implementation |
|---|---|
| Learn the normal range | median and MAD of the history before the last 3 points (needs >= 20 points; fewer = "learning", never an alert). A MAD of 0 falls back to the mean absolute deviation, then to a per-metric noise floor; never divides by zero |
| Score each value | `z = 0.6745 × (value − median) / MAD`; abnormal when above **3.5** (direction-aware: latency only alerts upward) |
| Confirm a real shift | EWMA (λ = 0.3) must sit > 2 robust sigmas from the median and still be rising, **and** 3 abnormal checks in a row (about 90 s) |
| Fast path | 2 checks suffice only for extreme upward jumps (z >= 20 **and** >= 5× the median) |
| Traffic gate | rate-based metrics need >= 0.2 req/s; unknown traffic never alerts statistically |
| Value floor | statistical memory alerts need >= 80 % of the limit (a warming pod is not an incident) |

The 3 consecutive checks are re-evaluated against the same baseline on every poll, so the result is identical whether the
worker ran continuously or was just restarted (no in-memory state).

**Critical rules, run alongside** (`evaluate_rules`), alert at once without the confirmation window:

| Rule | Fires when | Severity |
|---|---|---|
| `error_rate>=20%` | error rate >= 20 % **and** >= 0.05 req/s **and** >= 3 failed calls in the last minute | critical |
| `memory>=95%` | memory >= 95 % of the container limit | critical |
| `repeated_crashes` | >= 3 container restarts in 5 min | critical |
| `service_unavailable` | no available replicas | critical |
| `traffic_near_zero` | < 0.01 req/s while normally >= 0.5 req/s | critical |
| `rollout_not_ready` | >= 1 pod failed readiness in 2 min while the service is still served | medium |

The PPT's "database connections >= 90 %" rule is **not applicable**: Online Boutique has no database connection pool, so
there is no such metric. The detector would accept it as one more rule if the target app exposed one.

## 3. Incident manager

`POST /api/v1/incidents/events` → `ingest_event()` → one of four answers:

| `action` | Meaning |
|---|---|
| `deduplicated` | the same alert (service + metric) is already in an active incident: its `duplicate_count` goes up, nothing new opens |
| `joined` | a different alert that belongs to an active incident (rules below) |
| `suppressed` | **cooldown**: the same statistical alert re-fired within `alert_cooldown_s` of its incident being resolved |
| `created` | none of the above: a new `INC-nnn` |

**Grouping** follows how failures propagate (up the call graph), not just time proximity. A new alert joins an incident that
received a new alert within `grouping_window_s` (180 s) and is younger than `grouping_max_age_s` (30 min) when:
the alerting service is already part of it; or it is a **direct caller** of a service in it (a symptom); or it is a
**direct callee of the incident's origin** (the cause, detected after its symptom). Transitive relations are deliberately not
used: `frontend` calls almost everything and would merge independent faults.

**Suspected origin**: the alerting service none of whose dependencies are also alerting (the deepest point in the call
chain); ties go to the earliest alert. Every other alert gets a role: `downstream_symptom` or `independent`. This is a
structural hypothesis, not a proven root cause; the AI and the engineer decide.

**Cooldown** (`cooldown.py`, `TRACE_ALERT_COOLDOWN_S`, default 300 s, 0 = off): after an incident is resolved, the same
statistical alert opens no new incident for 300 s, which stops a settling service from producing INC-011, INC-012, ...
**Critical rules and manual alerts are never held back**, and other services or metrics are unaffected. The resolution time
is the resolved incident's `last_updated_at` (stamped by `recovery.py`), so no schema change was needed. The check only reads.

## 4. Evidence engine

`collect_initial()` runs automatically when an incident opens or grows (throttled to `evidence_min_interval_s`, 45 s) and on
`POST /incidents/{id}/evidence/refresh`. It is incremental: records already stored are skipped and IDs never change.

* **Context**: window = first alert − 5 min to newest alert + 5 min (max 60 min); scope = origin, alerting services and the
  origin's direct dependencies (max 8, load generator excluded).
* **Targeted retrieval** (in parallel): metric summaries for the scope; error-like log lines (≤ 25 per affected service);
  traces for affected services plus an error-only pass for the origin; Kubernetes events, pod state and rollout history.
* **Normalised record** (`EvidenceRecord`): `EV-nnn` id, source, kind, service, UTC timestamp, redacted content (≤ 600 chars),
  value/unit/metric, trace id, `source_record_id` (locator of the original record), `source_ref` (URL), exact `query`, relevance.
* **Ranking**: relevance 0–1 (e.g. error trace 0.9, OOMKilled pod 0.85, error log 0.75, metric by its z-score); at most
  `max_evidence_per_round` (60) records per collection, most relevant first.

**Source states** (PPT slide 4: "admit what's missing"). Every query records one:

| State | Meaning | Example detail |
|---|---|---|
| `OK` | data retrieved | "12 matching lines" |
| `EMPTY` | query ran, nothing matched | "This does not mean paymentservice worked correctly" |
| `ERROR` | source down / HTTP error / bad response | "Loki query failed (HTTP 503). This is not evidence about paymentservice." |
| `SAMPLED` | partial: a limit was reached, some metric queries failed, or a service in the path sends no traces | "A missing trace is not proof of no failure" |

A Kubernetes failure half-way discards its partial records rather than presenting half an answer. All access is HTTP GET
through the read-only proxy; services and filters are validated before any query is built.

## 5. Evidence package (hand-off to Member 4)

`evidence_package.build()` is the single builder; `investigation.build_package()` delegates to it, so the endpoint shows
exactly what Gemini receives (a test asserts this).

| Section | Content |
|---|---|
| `incident` | id, suspected origin, severity, environment, detection time |
| `anomalies` | every alert with value vs baseline, trigger, rule and **`role`** (origin / downstream_symptom / independent) |
| `related_services`, `window` | the investigation scope |
| `evidence` | most relevant first: `id`, source, kind, service, timestamp, content, value, unit, metric, trace id, **`source_record_id`** |
| `evidence_quality`, `evidence_gaps` | per-source state and every non-OK retrieval with its reason |
| **`omitted_evidence`** | how many records were dropped to fit `max_prompt_chars` (40 000) |
| `allowed_metrics`, `investigation_round`, `maximum_rounds`, `package_version` | bounds for the follow-up loop |

Safety: every string is redacted (emails, card numbers, IPs, tokens) **before** the size bound; the long query URLs are not
sent to the model. `GET /api/v1/incidents/{id}/evidence/package?round=1` returns the package plus `package_chars`,
`collected_at` and `stale`; it collects nothing and writes nothing.

## Configuration (`.env`, prefix `TRACE_`)

| Setting | Default | Effect |
|---|---|---|
| `POLL_INTERVAL_S` | 30 | worker cadence |
| `GROUPING_WINDOW_S` / `GROUPING_MAX_AGE_S` | 180 / 1800 | grouping limits |
| `ALERT_COOLDOWN_S` | 300 | cooldown after resolution; 0 = off |
| `AUTO_COLLECT_EVIDENCE` / `EVIDENCE_MIN_INTERVAL_S` | true / 45 | automatic evidence collection |
| `MAX_EVIDENCE_PER_ROUND` / `MAX_EVIDENCE_CHARS` / `MAX_PROMPT_CHARS` | 60 / 600 / 40000 | evidence bounds |

## Tests

```bash
cd backend && .venv/bin/python -m pytest -q tests/test_worker.py tests/test_detection.py tests/test_incident_lifecycle.py \
    tests/test_cooldown.py tests/test_evidence_package.py tests/test_evidence_states.py
```

| File | Covers |
|---|---|
| `test_worker.py` (11) | the real poll loop against a fake Prometheus: reads every metric, healthy = no events, Prometheus down / empty reported as a failed poll (never healthy), rule and statistical alerts reach the API, single spike ignored, second poll deduplicated, unknown services ignored, dry run posts nothing |
| `test_detection.py` | MAD/EWMA, consecutive checks, traffic gate, rules |
| `test_incident_lifecycle.py` | grouping, origin, incremental evidence, recovery lifecycle |
| `test_cooldown.py` (11) | suppression window and boundary; rules, manual alerts, other services/metrics never held back; switch-off |
| `test_evidence_package.py` (12) | sections, ordering, roles, redaction, size bound with `omitted_evidence`, gaps, read-only, same package as Gemini |
| `test_evidence_states.py` (22) | OK/EMPTY/ERROR/SAMPLED for all four sources via a fake HTTP layer: connection refused, 5xx with one retry, 403, broken JSON, limits, uninstrumented services, normalisation, redaction, window bound, input validation |

## Measuring alert reduction (PPT slide 5: "alerts reviewed 14 → 3")

`GET /api/v1/incidents` returns `raw_alerts` (every alert observation, duplicates included: what an engineer would review
without grouping) and `total` (incidents). After a fault series from the Admin Control Center, these two numbers are the
measured reduction. Alerts held back by the cooldown are additionally logged by the worker as `suppressed`. No live
measurement has been recorded yet.

## Known limitations

* `config/topology.yaml` is the documented Online Boutique call graph (`verified: false`); Jaeger observes only part of it,
  because the Node.js services drop trace context.
* Span-derived metrics do not exist for cart, shipping and ad services ("no data", never zero).
* Evidence retention follows the backends: Prometheus 2 h, Loki 6 h, Jaeger in memory.
* The AI half (investigation, claim verification) needs a Gemini key and has not run live; the package it would receive is
  inspectable today through the endpoint above.
