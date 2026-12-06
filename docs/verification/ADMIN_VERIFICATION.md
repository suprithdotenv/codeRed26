# Admin Control Center — verification report (Member 1)

Environment: kind cluster `trace` (1 node, Kubernetes v1.34.0), Online Boutique v0.10.7, backend/worker/UI from `scripts/run_all.sh`.
Everything below was observed in this session. Items not tested are listed under *Limitations*.

## 1. Initial audit

| Task | Status at start | Notes |
|---|---|---|
| kind cluster + Online Boutique | COMPLETE | 1 node, 12 deployments. `docker` is installed but the socket is not accessible to this user, so everything is done with `kubectl` |
| Read-only Kubernetes path | COMPLETE | `infra/run-proxy.sh` (rejects non-GET) |
| Backups + rollback scripts | COMPLETE | `infra/backup/*`, `infra/observability/rollback-tracing.sh` |
| Cluster health / service status for the UI | PARTIAL | `/overview`, `/sources`, `/services/{id}` existed; no node, pod, restart or failed-pod view |
| Fault scenarios | PARTIAL | `evaluation/FAULT_SCENARIOS.md` was a proposal; nothing implemented |
| Admin Control Center pages | NOT IMPLEMENTED | |
| Fault-injection API (start/stop/rollback/history) | NOT IMPLEMENTED | |
| Experiment history / audit models | NOT IMPLEMENTED | |
| Write-capable RBAC / ServiceAccount | NOT IMPLEMENTED | |
| Network-latency feasibility | UNKNOWN | verified with a scratch pod (`tc netem` works; image pulls; kernel module present) |

## 2. What was built

* `infra/chaos/rbac.yaml`, `infra/run-chaos-proxy.sh`, `infra/chaos/README.md` – dedicated `trace-system/trace-chaos` ServiceAccount, least-privilege Role, impersonating write proxy.
* `backend/app/services/chaos.py`, `backend/app/api/v1/routes_admin.py`, models `Experiment` and `ChaosAudit` – controller, API, watchdog, audit.
* `frontend/src/app/admin/page.tsx` + types/api/hooks – the Admin Control Center.
* `evaluation/live_experiment.py`, `run_verification_suite.sh`, `backfill_detection.py` – live experiment runner and suite.
* `docs/ADMIN_CONTROL_CENTER.md`, `evaluation/FAULT_SCENARIOS.md`, README.

## 3. RBAC (verified with `kubectl auth can-i --as=system:serviceaccount:trace-system:trace-chaos`)

Allowed: patch only the 10 named deployments; delete pods and patch `pods/ephemeralcontainers` in `default`; read deployments, replicasets, pods, services, events.
Denied (checked): patching `redis-cart` / `loadgenerator`, deleting deployments, creating deployments, `exec`, secrets, nodes, anything in `observability`.

## 4. Automated tests

**101 passed** (`cd backend && .venv/bin/python -m pytest -q`): the 65 pre-existing plus 36 new in `tests/test_chaos.py`, which run the real controller against an in-memory Kubernetes simulator (strategic-merge patches, pods, events). They cover: 17 invalid-request cases (unknown/forbidden service, unknown scenario, excessive and tiny duration, out-of-range or non-integer parameters, extra parameters, missing/wrong confirmation, scenario not available for the target, bad downstream), disabled flag, concurrent experiment, unhealthy target, Kubernetes unavailable, write path down, limit-not-below-current, **byte-for-byte restoration** after cpu/memory/config faults, pod deletion, the latency script containing only validated values, partial injection failure, failed rollback blocking new experiments then retried, unrecovered service reported as unverified, watchdog deadline, stop/404 handling, and detection attribution (new vs. re-fired vs. side effect).

## 5. Live negative tests (real backend, no cluster change)

All rejected with the intended status and message and written to the audit log: unknown service (422), `redis-cart` (422), 86400 s duration (422), no confirmation (422), wrong confirmation (422), unknown scenario (422), an extra `command` field (422 "Extra inputs are not permitted"), out-of-range parameter (422), injection attempt in `downstream` (422), stop of an unknown experiment (404). Kubernetes **read** API down: `/admin/cluster` and a start request return 503 "Kubernetes API unreachable"; both recover when the proxy returns.

## 6. Live fault experiments

All experiments went through the real API against the real cluster; telemetry is real Prometheus data from the OTel span-metrics pipeline.

### 6.1 Formal verification pass (`evaluation/run_verification_suite.sh`, EXP-010 … EXP-014)

| Experiment | Fault | Real effect observed | Rollback | Recovery | Genuine detection by TRACE |
|---|---|---|---|---|---|
| EXP-010 | pod_failure · productcatalogservice · 60 s | pod deleted and replaced within ~1 s; no user-visible change (p95 4.75 → 4.76 ms) | done | verified | **none** (see 6.3) |
| EXP-011 | cpu_stress (20m) · frontend · 180 s | **p95 36 ms → 4.5 s**, rolling restart, 0 % errors | done (limits restored) | verified | re-fired `frontend latency_p95` at **+110.5 s** |
| EXP-012 | memory_stress (24 MiB) · currencyservice · 240 s | `OOMKilled` → `CrashLoopBackOff`, **5 restarts**; the old pod kept serving, so no user-facing change | done | verified | re-fired `currencyservice restarts_5m` at **+147.8 s** |
| EXP-013 | network_latency (500 ms to productcatalogservice) · recommendationservice · 150 s | **p95 4.9 → 975 ms** | done (pod recreated to clear the rule) | verified | new alert `recommendationservice latency_p95` at **+104.6 s** |
| EXP-014 | config_failure (PRODUCT_CATALOG_SERVICE_ADDR) · recommendationservice · 150 s | **almost none**: p95 4.75 → 71 ms, 0 % errors (the service degrades gracefully) | done (env restored) | verified | **none** – the fault barely had an effect |

After the pass: 12/12 deployments `1/1`, no non-Running pods.

### 6.2 Earlier exploratory runs (EXP-001 … EXP-009, run while the controller was being built)

These ran under earlier attribution logic and are kept as history, not as formal results. Real effects seen: frontend pod failure (alert `replicas_available` +19 s), frontend CPU throttling (p95 50 ms → up to 7 s), currencyservice OOM loop, frontend→productcatalog latency 400 ms (p95 100 ms → 4 s, ~1 % errors, alert +98 s), **frontend config failure (`CURRENCY_SERVICE_ADDR`): error rate 0 → 78 %, critical `error_rate` alert +64.9 s**, an early stop of a latency experiment after 25.6 s of 120 s (pod recreated, recovery verified), and a shipping pod failure launched from the browser (EXP-009).

### 6.3 What the results say, honestly

* **Three of the five formal faults changed real telemetry (cpu, memory via restarts, latency) and each was detected: cpu and latency as latency anomalies, memory through the restart rule.** Detection delays of 105–148 s are dominated by the detector's "3 consecutive checks" rule and 30 s polling, which is its design.
* **Pod failure and the recommendationservice config fault were not detected, because they were not harmful**: Kubernetes replaced the pod in about a second, and the recommendation fault is absorbed by the service. The config fault that matters is the frontend one (78 % errors, detected). `recommendationservice` is still offered; treat its config fault as a weak scenario.
* **Memory alerts are a side effect of replacing a pod** (a new pod starts with little memory, which trips the statistical memory check). Those alerts are displayed but flagged `side_effect` and never counted as detection, except in the memory scenario.
* Most alerts show as *re-fired*: incidents group by dependency within 600 s, so back-to-back experiments land in an open incident and the incident manager de-duplicates (increments a counter, writes no new row).
* **Existing detector gap (not changed, not mine):** the critical error-rate rule fired INC-004/INC-005 on 1–2 failed requests at < 0.1 req/s (checkout/payment). It needs a minimum sample size.

### 6.4 Bookkeeping caveat

The "re-fired" detections are measured by a watchdog that watches alert counters while an experiment runs (`observe_detections`). EXP-010…014 ran **before** that existed, so their re-fire delays were reconstructed from the monitoring worker's log with `evaluation/backfill_detection.py`. Part of that log was lost when a stack restart truncated it, so for the EXP-011, -012 and -014 windows the script uses the events I had printed to the console earlier, saved verbatim as `evaluation/worker_events_excerpt_2026-12-06.jsonl`. Records built this way carry `"source": "worker-log"`. All later experiments are observed live.

## 7. Rollback, failure handling and recovery

| Test (live) | Result |
|---|---|
| Rollback after every experiment | restored the exact original spec (checked: resources `{"limits":{"cpu":"200m","memory":"128Mi"},"requests":{"cpu":"100m","memory":"64Mi"}}` identical before/after, `trace.dev/*` annotations removed) |
| Concurrent start while one is running | 409 naming the active experiment |
| **Write proxy killed mid-experiment** (EXP-007) | deadline reached → 5 automatic rollback attempts failed → status `rollback_failed`; the fault stayed in the cluster (cpu limit 30m); **new experiments stayed blocked**; after restoring the proxy a manual rollback returned `stopped / done / verified` with the spec identical to the original |
| Early stop of a latency experiment (EXP-008) | stopped after 25.6 s of 120 s; pod recreated to clear the netem rule; recovery verified |
| Kubernetes read API down | 503 with a clear message; recovered when the proxy returned |
| Deadline enforcement | automatic rollback at the deadline in every run (watchdog) |

## 8. UI verification (Playwright + Chrome)

`docs/verification/screenshots/*control-center*.png` (the redesigned Control center; the original admin screenshots were replaced). Verified against the real API: cluster overview values (nodes 1/1, 12 pods, restarts), 12 service rows, 5 scenario cards, scenario parameter defaults, excessive duration disables the launch button, latency targets restricted to services with a downstream, config targets restricted to the three supported services, `redis-cart`/`loadgenerator` never offered, confirm dialog (Inject disabled until the exact service name is typed and the box ticked, Escape closes), a real experiment launched from the UI (EXP-009: active panel with countdown, launch blocked with a reason while active, then history row with `completed / done / verified`), expandable details with Kubernetes events, the audit log, an error state when the cluster call returns 503, and no horizontal overflow at 820 px. Console errors: only the two 503s injected on purpose for the error-state test.

## 9. Bugs found and fixed during verification

1. UI sent a duplicated `Content-Type`, so FastAPI saw the body as a string (422). Found by the browser test.
2. `stop_all.sh` left the `next-server` child running, so a rebuilt UI was not served. Fixed (process tree).
3. Detection attribution: credited alerts on unrelated services, credited alerts long after rollback, and inferred "re-observed" from a mutable incident timestamp. Replaced with observed counters, a 60 s grace and the side-effect rule.
4. Rollback reason was overwritten by the final result text. Fixed.
5. Repeated error text accumulated on every rollback retry. Fixed.
6. Preflight now refuses (503) before creating an experiment when the write path is down.
7. A healthy pod showed an old termination reason ("Error") as if current. Fixed.
8. Test pollution between test files (shared database). Isolated.

## 10. Limitations

* CPU "stress" is limit throttling, not a load generator. Memory stress usually does not affect users because the rolling update keeps the old pod; it shows up as restarts.
* Latency needs outbound internet once (installs `tc` in a throw-away `alpine` container) and only works for services that have a downstream.
* The write proxy (`:8002`) has no authentication of its own: it listens on localhost only and relies on RBAC, the `TRACE_CHAOS_ENABLED` switch and the API's validation. There is no user login in TRACE, so "triggered by" is a label, not an identity.
* Single node; no multi-node failure scenarios. One experiment at a time by design.
* Link from an experiment to its incident is stored on the experiment (shown in the UI); the incident page does not show the experiment.
* Not tested: backend restart *during* a running experiment (the watchdog is designed to resume it; covered only by the unit test of an expired deadline), keyboard accessibility audit, more than one browser session.
