# TRACE: End-to-End Integration Report

> **Update 2026-12-07/08: remediation and re-verification.** Sections A to G below are the original audit and describe the system
> *before* the fixes. This section records what was fixed and re-tested afterwards. Status words: **PASS**, **FAIL**, **NOT VERIFIED**.

## 0. Post-remediation results

### 0.1 Commits pushed to `origin/main` (author `suprithdotenv`)

| Hash | Content |
|---|---|
| `afa754e` | R5 low-volume error-rate guard, R6 rollout-health rule, R7 incident grouping, R9 investigation retry, R10 recovery lifecycle (off by default) + tests |
| `f5cecbb` | Telemetry router registration, `.env.example`, R8 incremental evidence engine, lifecycle endpoints, route tests |
| `9e71263` | Frontend: Command Center, service detail pages, Evidence page with visible/copyable evidence IDs |
| `5cb7a20` | Audit report and frontend redesign notes |
| `f200ac8` | Fix Command Center overflow on phones |
| `cdc0fdc` | Jaeger first sizing and events-collector RBAC (namespaced Role) |
| `eb196d4` | Project README |
| `5e24c57` | Evidence page honours `?incident=`, phone overflow fix |
| `37e6bde` | Final Jaeger sizing (2000 traces, 640Mi, GOMEMLIMIT 450MiB) |

### 0.2 R3, Jaeger stability

| Attempt | Configuration | Result |
|---|---|---|
| 1 | 4000 traces, 512Mi, 60 min at normal load | **PASS** for normal load: peak 236 MiB (46%), 0 restarts. But **OOMKilled at 19:09Z** about 12 min after the sampler ended, during the first fault-experiment run. |
| 2 | + `GOMEMLIMIT=380MiB`, 60 min with 4 experiments | **FAIL**: peak 379 MiB (74%, above the 70% target) and **OOMKilled at 19:57Z** when the network-latency experiment started. |
| 3 | **2000 traces, 640Mi, `GOMEMLIMIT=450MiB`**, 60 min with 4 experiments inside the window | **PASS**: full 60 min, peak **393 MiB = 61.4% of 640Mi**, **0 restarts, 0 OOM kills**, 8 services searchable throughout. |

The 70%-of-limit target and zero OOM restarts were met only in attempt 3, and only for one 60-minute window. Memory is not flat under fault load (it rose to 393 MiB during memory stress and fell back to about 160 MiB), so this is a measured pass for this load, not proof of unlimited stability. Traces are still in memory and are lost on any restart. Trace evidence was non-empty in every incident created by an experiment (Jaeger records 1 to 37 per incident).

### 0.3 R4, Kubernetes events collector

| Check | Result |
|---|---|
| Six manifest objects inspected and applied | **PASS** |
| RBAC limited to `get/list/watch` on `events` | **PASS**, and tightened from a ClusterRole to a Role in `default`. `auth can-i`: list events in `default` yes; kube-system, delete events, list pods all no |
| Collector pod Ready | **PASS** (0 restarts after 3 h 27 min) |
| Events reach Loki, `{service_name="k8s-events"}` stream | **PASS**: 8 streams for paymentservice after EXP-025 |
| Telemetry health reports events OK | **PASS**: `collector` OK, `stored_events` OK |
| Events history API returns real events | **PASS**: 7 events, state OK (route is `/api/v1/telemetry/kubernetes/events/history?service=`) |
| Events of a deleted pod remain searchable | **PASS**: `Killing Pod/paymentservice-…-pc9gr` found after the pod was gone; pod IPs redacted to `[REDACTED_IP]` |

### 0.4 Member 1: fault experiments (one at a time, never concurrent)

Run 1 (before the Jaeger resize): EXP-025 to EXP-029. Runs 2 and 3 repeated the first four under Jaeger soaks (EXP-030 to EXP-033, EXP-034 to EXP-037).

| Experiment | Target | Detection (first alert after injection) | Rollback | Recovery |
|---|---|---|---|---|
| pod_failure | paymentservice | 15.4 s, **none (EXP-030)**, 5.5 s | done, 3 of 3 | verified, 3 of 3 |
| cpu_stress | frontend | 15.1 s, 13.7 s, 5.1 s (latency alert ~105 s) | done | verified |
| memory_stress | currencyservice | 4.7 s, 3.3 s, 24.6 s (restart alert ~65 to 93 s) | done | verified |
| network_latency | recommendationservice | 94.1 s, 92.7 s, 83.8 s | done | verified |
| config_failure | checkoutservice (emailservice is not an allowed target) | 64.4 s (error rate); readiness alert only at 124 s | done | verified |

* **Rollback 9 of 9 and recovery verified 9 of 9** over experiments EXP-025 to EXP-037 (EXP-029 included): **PASS**.
* **Detection: PASS for 12 of 13 runs.** EXP-030 (pod failure) produced only a memory alert, which TRACE correctly does not count as detection of the fault. The readiness rule saw nothing, most likely because the pod was replaced between the 30 s polls. Pod-failure detection is therefore **intermittent**: 2 of 3 runs.
* The new readiness rule (R6) was the fastest signal for pod failure, CPU and memory faults (3 to 25 s). Before R6 these took 45 s or more.
* The UI test suite and route crawl pass after the experiments, and the Command Center and Incident pages show the right service and state.

### 0.5 Incident grouping and evidence

* **Grouping, PASS with a caveat.** No unrelated fault was merged: each run produced its own incident unless services were direct caller/callee. Within a run, cpu_stress on `frontend`, memory_stress on `currencyservice` and network_latency on `recommendationservice` all joined one incident (INC-030, INC-034, INC-036) because `frontend` calls both and the earlier incident was still receiving alerts inside the 180 s window. That follows the R7 rule but means three separate injected faults appear as one incident. Shortening the window or requiring a shared alert would separate them; not changed.
* **Evidence engine, PASS.** Every incident had evidence from all four sources, unique IDs, and covered the affected services plus their direct neighbours (up to 8 services). Examples: INC-036 had 198 records (Prometheus 8 services, Kubernetes 8, Jaeger 2, Loki 1); INC-035 (pod failure) had 30. Evidence refresh is incremental and kept IDs stable. One quirk: an incident can show `stale: true` until the next alert triggers collection, since collection is throttled to once per 45 s.
* Loki had little for `frontend` and `currencyservice` incidents (1 service), because those services log only at startup.

### 0.6 Test results

| Suite | Result |
|---|---|
| Backend pytest (includes telemetry, chaos, route registration, lifecycle) | **PASS**: 197 passed |
| Telemetry + chaos + route tests alone | **PASS**: 93 passed |
| Frontend `tsc --noEmit` | **PASS** |
| ESLint | **PASS** |
| Production build | **PASS** |
| UI test suite (Playwright, `cc2_test.mjs`) | **PASS**: 225 passed, 0 failed (after fixing a phone overflow found by the first run: 224/1) |
| Route crawl (11 routes, desktop and phone) | **PASS**: all clean (after fixing a 4 px overflow on `/evidence`) |
| Evidence page against live data (desktop, tablet, phone) | **PASS**: every record shows its ID, IDs unique, copy gives the exact ID, details open on click, existing IDs and content unchanged after refresh |
| Claims reference existing evidence IDs | **NOT VERIFIED live**: no claims exist because no AI key is configured. Covered by backend unit tests only |
| Live Gemini investigation and claim verification | **NOT VERIFIED**: not configured, by instruction |
| Automatic recovery lifecycle on live incidents | **NOT VERIFIED**: kept off (`TRACE_AUTO_RECOVERY_ENABLED=false`). Unit-tested; the dry-run preview changed nothing |

### 0.7 Remaining issues

1. Pod-failure detection is intermittent (2 of 3 runs).
2. Faults on neighbouring services in quick succession merge into one incident.
3. Jaeger passed one 60-minute soak under fault load after two failures; it stays in-memory and loses traces on restart.
4. 34 incidents (historical and from these experiments) remain open (stale-incident cleanup is intentionally not run). INC-001 and INC-006 are preserved.
5. No AI model has run, so AI investigation and live claim verification are unproven.
6. The `images/`, `telemetry-diagnose.txt`, `tests/` tarball and `docs/telemetry/jaeger-badger-storage.patch` files are untracked and were not committed.

### 0.8 Ready for a live demonstration?

**Yes for detection, evidence and the UI; not for AI investigation.** Fault injection, detection (usually within 3 to 25 s via the readiness rule, up to about 95 s for latency), evidence from all four sources, rollback and recovery verification work on the live cluster. A demo must not claim AI root-cause analysis or claim verification on live data until a model is configured and tested. Pod-failure detection may occasionally miss.

---

Audit date: 2026-12-07 (UTC). Audit only. No source file, manifest or Jaeger/telemetry setting was changed, nothing was committed or pushed, and no branch was switched.

## A. Executive summary

**TRACE works end to end for detection and evidence collection, and does not yet work end to end for AI investigation and claim verification, which could not be exercised live. It is not demo-ready as it stands.**

What was proven live on the real cluster (five fault scenarios, run one at a time):

- Fault injection changes the real cluster, TRACE detects 4 of the 5 faults, and an incident is created or updated.
- Rollback and recovery verification succeeded 5 of 5 times and the cluster ended at 12/12 pods running.
- The evidence engine retrieves real, timestamped, source-referenced records from Prometheus and Kubernetes.

What is broken or missing:

1. **Member 2's telemetry API is not wired in.** `origin/main` contains Member 2's code but `backend/app/main.py` never registers `routes_telemetry`. All five `/api/v1/telemetry/*` endpoints return 404 on the running backend. The fix is a 2-line patch that Member 2 supplied but nobody applied.
2. **Jaeger is unstable.** It has been OOM-killed 44 times (limit 384Mi). Each restart deletes all stored traces, so trace evidence is frequently empty and trace search returns HTTP 503 during load.
3. **Kubernetes events are not being collected.** The events collector is not deployed (manifest exists, validated client-side only). Loki holds no event history.
4. **No AI model is configured** (`TRACE_GEMINI_API_KEY` unset). The investigation agent and live claim verification therefore could not run. Nothing was simulated.
5. **Incident grouping lets one incident absorb unrelated faults**, and evidence is a one-time snapshot that does not follow the incident as it grows.
6. **Detector false positives:** `paymentservice` raises a critical "error rate 33%" incident roughly every 1 to 2 hours with no fault injected.

## B. Component status

| Component | Status | Basis |
|---|---|---|
| kind cluster `trace` | WORKING | Node Ready; 12/12 Online Boutique pods Ready |
| Online Boutique deployment | WORKING | All 12 expected deployments present; `emailservice` has 4 old restarts only |
| Observability namespace | PARTIALLY WORKING | 5 of 6 pods stable; Jaeger crash-looping on OOM |
| OpenTelemetry Collector (gateway + logs) | WORKING | Running 24h, 0 restarts; span metrics for 7 traced services |
| Prometheus | WORKING | 5/5 scrape targets up (cadvisor, kube-state-metrics, otel self, otel spanmetrics, prometheus) |
| Loki (application logs) | WORKING | All 12 services now present. `productcatalogservice` was absent until its pod was replaced by EXP-020 (it only logs at startup) |
| Jaeger (traces) | PARTIALLY WORKING | 8 services known, but 44 OOM restarts; traces lost on each; HTTP 503 on searches during load |
| kube-state-metrics | WORKING | Up; `kube_pod_status_ready` reports 12 |
| Kubernetes events collection | BROKEN | `otel-k8s-events` not deployed; Loki has 0 event streams. (Direct Kubernetes API reads for events do work and feed evidence.) |
| Telemetry API (`/api/v1/telemetry/*`) | BROKEN on main | Code present and correct when registered, but router not registered, so 404 |
| Telemetry config (`config/telemetry.yaml`) | WORKING | Loaded correctly by the module |
| Member 1 admin/experiments API | WORKING | 5 scenarios, confirm-target safety check, audit log, stop/rollback |
| Fault injection and rollback | WORKING | 5/5 applied, rolled back, recovery verified |
| Detection engine and monitoring worker | PARTIALLY WORKING | Polling every 30s with no errors. Detects 4/5 scenarios; misses `config_failure`; false positives on low-traffic `paymentservice` |
| Incident manager | PARTIALLY WORKING | Creates and updates incidents; groups unrelated faults into one long-lived incident; never auto-resolves |
| Evidence engine | PARTIALLY WORKING | Real records with timestamps, source refs, queries and honest gap reporting; snapshot only; frozen once an investigation round exists |
| Investigation agent | NOT VERIFIED | No AI key; round recorded as `ai_unavailable` (correct, honest behaviour) |
| Claim verifier | NOT VERIFIED live | Unit tests pass; no live claims exist to verify |
| Backend to frontend | WORKING | 12 routes crawl clean at desktop/tablet/mobile; 225 UI checks pass against live data |

## C. Integration flow

| Stage | Result |
|---|---|
| 1. Online Boutique on kind | Connected |
| 2. Controlled fault trigger | Connected (`POST /admin/experiments`) |
| 3. Service state actually changes | Connected (pods deleted/replaced, restarts, rolling updates observed in Kubernetes events) |
| 4a. Metrics collected | Connected |
| 4b. Logs collected | Connected |
| 4c. Traces collected | Degraded: Jaeger OOM loop |
| 4d. Kubernetes events in the telemetry store | **Break:** collector not deployed |
| 4e. Telemetry exposed through the telemetry API | **Break:** router not registered |
| 5. Detection | Connected for 4 of 5 scenarios |
| 6. Incident created or grouped | Connected, with grouping weakness |
| 7. Evidence retrieved | Connected, on demand only |
| 8. Investigation agent | **Break (configuration):** no AI key |
| 9. Claim verification | Not reachable without stage 8 |
| 10. Presentation in the frontend | Connected |

Evidence retrieval does not call the telemetry module. It uses the older adapters in `app/services/adapters.py`, so Member 2's health and verification code is not part of the live detection-to-evidence path today. It is only an additional reporting API, and it is not served until registered.

## D. Experiment results

Method: scripted driver, one scenario at a time, `confirm_target` set, 45s settle between runs. Parameters match the earlier EXP-010..014 runs. Baseline and telemetry were read directly from Prometheus, Loki, Jaeger and Kubernetes. Raw output was captured in the audit scratch directory (not in the repository).

| Exp | Fault | Target | Telemetry in window | Alert | Detection delay | Incident | Evidence | Investigation / verification | Rollback / recovery |
|---|---|---|---|---|---|---|---|---|---|
| EXP-020 | pod_failure | productcatalogservice | Metrics yes; 4 log lines; Jaeger query failed (503); 6 k8s events (Killing, Scheduled, Started...) | `replicas_available` critical rule | **8.8 s** | New: INC-025 | 0 at creation; 15 after manual refresh (7 Prometheus, 8 Kubernetes); logs EMPTY, traces SAMPLED | `ai_unavailable` | done / verified |
| EXP-021 | cpu_stress (limit 20m) | frontend | Metrics yes; 898 log lines; 200 traces; k8s events | `memory_pct` (side effect of pod replacement) then `latency_p95` | **131.8 s** (latency) | Joined INC-025 | Not refreshed for this fault | not run | done / verified |
| EXP-022 | memory_stress (24Mi) | currencyservice | Metrics yes; 1000 log lines (cap); 200 traces; BackOff/Unhealthy events | `restarts_5m` repeated-crashes rule | **93.8 s** | Joined INC-025 | Not refreshed | not run | done / verified |
| EXP-023 | network_latency (500 ms to productcatalogservice) | recommendationservice | Metrics yes; 186 log lines; 200 traces; k8s events | `latency_p95` | **93.6 s** | Joined INC-025 | Not refreshed | not run | done / verified |
| EXP-024 | config_failure | recommendationservice | Metrics yes; 36 log lines; 200 traces; Unhealthy events | Only `memory_pct` (excluded as a pod-replacement side effect) | **Not detected** | None | n/a | n/a | done / verified |

Notes:

- "Detected" follows TRACE's own `detection` record on each experiment, which excludes memory alerts caused by a replacement pod.
- Earlier history agrees: EXP-010 (pod_failure on productcatalogservice) and EXP-014 (config_failure) were also recorded as "TRACE raised no detector alert". EXP-020 detected the same pod failure in 8.8 s. The difference is that EXP-010 happened while an older open incident for the same service already existed.
- Incident recovery: the experiment-level recovery check reports "verified", but incident recovery stayed `not_started` (needs 3 consecutive checks via `/recovery/start` and `/recovery/check`, which were not run). No incident closed itself.
- Side effect of this audit: INC-025 was investigated once with no AI key. That recorded an `ai_unavailable` round. Afterwards `POST /investigate` returns 409 for INC-025 (the round lock, E5). `POST /evidence/refresh` also returns 409, but for the separate once-only rule (E6), because the first refresh had already collected evidence. INC-025 now holds 15 evidence records, all for `productcatalogservice`, while its alerts cover four services.

## E. Problems discovered

### E1. Telemetry router not registered (High)
- Component: `backend/app/main.py` (on `origin/main`).
- Reproduce: `curl -s -o /dev/null -w "%{http_code}" localhost:8000/api/v1/telemetry/health`.
- Actual: 404 for health, scenarios, verify-fault, kubernetes/workloads, kubernetes/events/history.
- Expected: 200. With the router added in a scratch copy, health returns 200 and overall `ERROR` (honest, because of E3).
- Fix: apply `docs/telemetry/register-telemetry-routes.patch` (2 lines), plus `docs/telemetry/env-example-kubernetes.patch` for `.env.example`.

### E2. Jaeger OOM loop (High)
- Component: `infra/observability/10-jaeger.yaml` (memory limit 384Mi, in-memory store).
- Reproduce: `kubectl -n observability get pod -l app=jaeger` shows 44 restarts; last state OOMKilled exit 137.
- Actual: every restart wipes all traces. During this audit trace search returned 503, and evidence for INC-025 showed traces SAMPLED/empty.
- Expected: stable trace store covering the incident window.
- Fix (needs approval, not applied): raise the limit and cap the store (for example `--memory.max-traces`), or switch to a persistent store. Member 2's README documents load-test sizing.

### E3. Kubernetes events collector not deployed (High)
- Component: `infra/observability/70-otel-k8s-events.yaml` (present, not applied).
- Reproduce: `kubectl -n observability get svc otel-k8s-events` returns NotFound; Loki query `{job="k8s-events"}` returns 0 streams.
- Actual: no event history in Loki; Member 2's `k8s-events` source reports ERROR.
- Expected: events stored in Loki and queryable after pods are gone.
- Fix (needs approval): `kubectl apply -f infra/observability/70-otel-k8s-events.yaml` (client dry-run validates all 6 objects).

### E4. AI investigation cannot run (High for the demo)
- Component: `.env` (`TRACE_GEMINI_API_KEY` empty, `TRACE_GEMINI_MODEL` empty).
- Actual: `GET /ai/status` returns `available: false`; investigation rounds are `ai_unavailable`. The UI says so and invents nothing.
- Expected for the demo: hypotheses, claims with evidence links, and verification results.
- Fix: provide a key and model in `.env`, then run a live investigation. This must be tested before any demo.

### E5. An `ai_unavailable` round permanently blocks re-investigation (Medium)
- Component: `backend/app/api/v1/routes_phase2.py` (`start_investigation`, line 164).
- Reproduce: call `POST /incidents/{id}/investigate` with no key, then call it again after adding a key.
- Actual: 409 "an investigation already exists for this incident", because any `InvestigationRound` row blocks it, including a failed `ai_unavailable` one.
- Expected: a failed or unavailable round should not block a real investigation.
- Fix: the lock should apply only to rounds that completed or are running; keep history and number new rounds sequentially.
- Correction (2026-12-07): an earlier version of this report said the same round also blocked `POST /evidence/refresh`. That was wrong. Evidence refresh is blocked by its own once-only rule (`collect_evidence_only`, "evidence already collected", line 178). That is a separate defect, covered by E6.

### E6. Evidence does not follow the incident (Medium)
- Component: `backend/app/services/evidence.py` / incident manager.
- Reproduce: INC-025 grew from 1 to 8 alerts across 4 services (frontend, currencyservice, recommendationservice, productcatalogservice).
- Actual: evidence stays at the 15 records captured once, all for the first service.
- Expected: evidence refreshed for every affected service, or at least flagged as stale.
- Fix: refresh on alert growth, or show "evidence is older than the latest alert".

### E7. Unrelated faults grouped into one incident (Medium)
- Component: `backend/app/services/incident_manager.py`.
- Actual: CPU stress on frontend, crash loop on currencyservice and latency on recommendationservice all joined INC-025, which began as a pod replacement on productcatalogservice. Open incidents also never close (23 of 25 are open; only INC-001 and INC-006 are resolved).
- Expected: separate incidents for unrelated causes, or a time window after which a quiet incident is closed or resolved.
- Fix: bound grouping by time and by dependency path.

### E8. Detector false positives on a low-traffic service (Medium)
- Component: `backend/app/services/detection.py` (`evaluate_rules`: error rate 20% with a traffic gate of 0.05 req/s).
- Reproduce: open incidents INC-007, 009 to 012, 016, 018 to 019, 021 to 024 are all `paymentservice` plus `checkoutservice` with "error rate 33.3%".
- Actual: real `UnacceptedCreditCard` errors (about 14 of 3,996 calls a day, a normal Online Boutique load-test behaviour) cross 20% when a 1-minute window holds only about 3 calls. 33.3% is exactly 1 of 3.
- Expected: no critical incident for 1 failed call.
- Fix: require a minimum number of failed requests (for example at least 5) in addition to the rate. This is a detection-logic change and needs approval.

### E9. config_failure goes undetected (Medium)
- Component: detection rules / metric catalog.
- Actual: EXP-014 and EXP-024 produced only memory alerts, which are excluded as a pod-replacement side effect. The fault left a real signal (Unhealthy events, 36 log lines versus 543 baseline) that no rule watches.
- Expected: an alert or incident for a broken downstream address.
- Fix: add a rule on error rate of callers, or on probe failures from kube-state-metrics.

### E10. Service health does not reflect recovery (Low to Medium)
- Component: `backend/app/services/topology.py`.
- Actual: after all five experiments recovered, `productcatalogservice` still reports `failing` and others `degraded`, with a "structural hypothesis, not proven" reason, because health is derived from still-open incidents, not from current metrics.
- Expected: health recovers once the service is measurably healthy.
- Fix: combine open-incident state with current metric health and say which one caused the colour.

### E11. Working-tree copy of Member 2 differs from `origin/main` (Low, process)
- Local untracked Member 2 files are an earlier V2 copy. Differences: `faults.py` 90 lines, `health.py` 92, `verify.py` 32, `test_telemetry.py` 126, others small. Local `main` is also one commit behind `origin/main` (`74e1f96`).
- Risk: pulling `origin/main` will conflict with these untracked files.
- Fix: back up and remove the local copies, then fast-forward.

### E12. `loki` evidence EMPTY after a pod replacement (Low)
- Component: log collection for quiet services.
- Actual: for the 6 minutes after EXP-020 `productcatalogservice` produced only 4 startup lines, and the error-like query returned nothing. The service was also absent from Loki for about 21 hours before.
- Expected: the log gap should be understood as "quiet service", which the evidence engine already states honestly. This is not a defect in the engine.

## F. Test results

| Check | Command | Exit | Result |
|---|---|---|---|
| Backend, `origin/main` committed code (exported with `git archive`) | `pytest -q` in the export | 0 | **155 passed** |
| Backend, working tree (local `main` + uncommitted Member 2 copy) | `backend/.venv/bin/python -m pytest -q` | 0 | **148 passed** |
| Telemetry tests | included above (`test_telemetry.py`) | 0 | passed (54 in committed version, fewer in local copy) |
| Frontend typecheck | `npx tsc --noEmit` | 0 | clean |
| Frontend lint | `npx eslint src` | 0 | clean |
| Frontend production build | `npm run build` | 0 | compiled successfully |
| Frontend UI suite against live data | `node cc2_test.mjs` (Playwright, 1440/820/390) | 0 | **225 passed, 0 failed**; only logged error is the deliberate unknown-service 404 |
| Route crawl | `node crawl.mjs` (12 routes x 3 sizes) | 0 | all routes clean |
| Live experiments | scripted driver | 0 | 5 of 5 completed, rolled back and recovery verified |

Limits of these tests: backend tests use a temporary database and unreachable telemetry URLs by design, so they cannot show that Prometheus, Loki, Jaeger and the worker are connected. The live runs above cover that. There are no automated end-to-end tests of the AI path.

## G. Final verdict

1. **Does Member 1's infrastructure work?** Yes. Cluster, 12 services, 5 fault scenarios, rollback and recovery verification all worked.
2. **Does Member 2's telemetry work?** Mostly. Metrics, logs and cluster state work. Traces are unreliable (Jaeger OOM), the events collector is not deployed, and the telemetry API is not registered.
3. **Are Member 1 and Member 2 properly integrated?** Partly. Faults produce real telemetry that TRACE detects, but Member 2's health/verification module is not wired into the running backend.
4. **Does fault injection lead to a real incident?** Yes for 4 of 5 scenarios (8.8 s to 131.8 s). `config_failure` was not detected, and later faults were folded into an existing incident.
5. **Does the evidence engine retrieve relevant evidence?** Yes for what it collects: 15 timestamped records with queries and source references, and honest gap reporting. It is a one-time snapshot, it covered only the first service, and trace evidence is hurt by Jaeger.
6. **Does the investigation and verification pipeline work?** Not verified. No AI key is configured. The system fails honestly. Verification logic passes unit tests but has not run on a live investigation.
7. **Is the complete TRACE system ready for a live demonstration?** **No, not yet.** Minimum fixes before a demo: register the telemetry router (E1), stabilise Jaeger (E2), deploy the events collector (E3), configure and test the AI path end to end (E4), and clean up the stale open incidents and the paymentservice false positives (E8). Items E5 to E7 should follow.

No code was changed to produce these results. Every fix above needs approval before it is made.
