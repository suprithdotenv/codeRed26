# Fault scenarios — implemented and tested

The five predefined scenarios are implemented in `backend/app/services/chaos.py` and driven from the Admin Control Center
(`docs/ADMIN_CONTROL_CENTER.md`). This file records how they were chosen, how to run and undo each one, and what was
**actually measured** on the live cluster. The earlier six-scenario proposal was reduced to the five below: the
bad-image rollout and the "scale to zero" variants were dropped in favour of the five categories the Admin Control Center
specifies; network latency, originally ruled out, turned out to be feasible (see S4).

## Ground rules enforced by the controller

1. One experiment at a time; only a *healthy* approved service can be targeted.
2. Pre-fault state snapshotted first; rollback restores from it and is idempotent.
3. Hard maximum duration per scenario and an automatic rollback at the deadline (watchdog).
4. `redis-cart`, `loadgenerator`, the `observability` namespace and TRACE itself are never targets.
5. Recovery is only reported as verified when the deployment is fully ready (`ready == updated == total == desired`).

## Scenarios, how to run, how to undo

| # | Scenario | Run (UI: Admin → Fault scenarios) | Automatic rollback | Manual undo if TRACE is down |
|---|---|---|---|---|
| S1 | Pod failure | pod_failure · any approved service · 10–180 s | none needed (verifies replacement pod) | nothing to undo |
| S2 | CPU stress (limit throttling) | cpu_stress · `cpu_limit_m` 5–100 · ≤ 300 s | restores original CPU request/limit | `kubectl rollout undo deployment/<svc>` |
| S3 | Memory stress (low limit) | memory_stress · `memory_limit_mi` 16–128 · ≤ 300 s | restores original memory request/limit | `kubectl rollout undo deployment/<svc>` |
| S4 | Network latency | network_latency · `delay_ms` 50–1000, one downstream · ≤ 300 s | netem container removes its rule at the deadline; early stop recreates the pod | `kubectl delete pod -l app=<svc>` |
| S5 | Configuration failure | config_failure · frontend / recommendationservice / checkoutservice · ≤ 300 s | restores the original env entry | `kubectl rollout undo deployment/<svc>` |

CLI equivalent (same API the UI uses):

```bash
curl -X POST localhost:8000/api/v1/admin/experiments -H 'content-type: application/json' -d '{
  "scenario":"cpu_stress","target":"frontend","duration_s":180,"params":{"cpu_limit_m":20},
  "confirm":true,"confirm_target":"frontend","triggered_by":"me"}'
python evaluation/live_experiment.py cpu_stress frontend 180 '{"cpu_limit_m": 20}'   # same, with a live telemetry log
evaluation/run_verification_suite.sh                                                  # all five, ~18 min
```

## Pre-flight (do before a run)

All 12 deployments Available; the four telemetry sources OK; ≥ 20 min of telemetry since the last change; host
`MemAvailable` > 2 GiB. Leave ≥ 10 minutes between runs if you want *new* alerts: incidents group by dependency within
`TRACE_GROUPING_WINDOW_S` (600 s), so back-to-back experiments mostly show *re-observed* alerts instead.

## Measured results

See the "Verification results" section of `docs/verification/ADMIN_VERIFICATION.md`. Gemini-dependent evaluation columns
remain *not measured* (no API key/model configured); fault injection itself does not need Gemini.
