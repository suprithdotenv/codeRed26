# TRACE: final demo readiness report

Date: 2026-12-08 (UTC). Baseline commit `4b251bb`; this report adds everything after it (latest commit: see section 13). Status words: **PASS**, **FAIL**,
**BLOCKED**, **NOT VERIFIED**. Gemini investigation and claim verification remain **OUT OF SCOPE** and were not configured or called.

## 1. Verdict

**Local hackathon demo: ready.** The scripted fault-to-recovery demonstration passes all ten steps, the final five-scenario regression passes, 219 backend tests and
76 browser checks pass. **Production: not ready** (section 11). Six defects were found and fixed in this phase (section 12); each has a test or a live re-run.

## 2. Architecture status

Unchanged: kind cluster `trace`, Online Boutique (12 services), Prometheus, Loki, Jaeger, OTel gateway and log agent, kube-state-metrics, Kubernetes-events
collector, FastAPI backend and worker (SQLite, WAL), Next.js UI. Changes in this phase were limited to detection thresholds, incident recovery and grouping rules,
one UI header fix, configuration, documentation and tests. No architecture change.

## 3. Automatic recovery re-fire test (A)

**PASS**, observed live on INC-053 (adservice, pod failure), automatic recovery enabled (quiet 300 s, 5 checks), nothing in the history edited:

| Time (UTC) | Event |
|---|---|
| 03:13:32 | `auto_started` (no alert for 329 s) |
| 03:14:02 to 03:15:32 | checks 1, 2, 3, **4** of 5 healthy |
| 03:16:02 | a new adservice fault (EXP-059) fires the alert again: `auto_reopened`, incident stays `open`, **not resolved** one check short |
| 03:22:33 | `auto_started` again (quiet 300 s after the last alert) |
| 03:23:02 | second fault (EXP-060) injected at the very start of this verification: `auto_reopened` again |
| 03:30:02 | `auto_started` (third time) |
| 03:30:33 to 03:32:32 | five **new** consecutive healthy checks 1 to 5; resolved/recovered at 03:32:32 |

The old streak of 4 was discarded, the incident resolved only after five fresh checks. The first re-fire was an unplanned overlap with my test driver rather than a
re-fire timed by me; the second was timed at the start of verification, so neither is a "re-fire after two checks" run, but the 4-of-5 case is the stricter one.
Regression test added: `test_refire_on_the_last_check_discards_the_streak_and_needs_five_new_healthy_checks`.

## 4. Browser UI testing (B)

Playwright was installed after the user's explicit request (`@playwright/test` as a dev dependency; the previous denial no longer applied). Suite in `frontend/e2e/`,
config `frontend/playwright.config.ts`, run with `npm run e2e` against the running stack. It is read-only (it never starts an experiment).

| Area | Result |
|---|---|
| 11 routes plus 3 deep links, at desktop 1440, tablet 820, phone 390: HTTP 200, no console errors, no failed or 5xx API calls, no horizontal overflow | **PASS** |
| Navigation to the six areas (sidebar at desktop, drawer on tablet and phone) | **PASS** |
| Incidents list counts equal the API; row opens detail; severity and status equal the API | **PASS** |
| Evidence page: IDs are `EV-NNN`, unique, selected incident honoured, first backend ID shown | **PASS** |
| Services list and service detail health equal the topology API | **PASS** |
| Experiments: history equals the API, no experiment active after the suite | **PASS** (start itself is covered by the live runs, not by the browser suite) |
| Backend failure (503) and slow API states | **PASS**: "Could not load the system", "The cluster is unavailable" and similar, no crash screen |
| Result | **76 passed, 2 skipped (phone-only test on wider viewports), 0 failed** |

Found by the suite: the header's "New Investigation" button overflowed a 390 px phone by 3 px (fixed). Not covered: starting an experiment through the browser form
(done through the same API by `scripts/demo_run.py`), real touch input, browsers other than Chromium.

## 5. Jaeger persistence decision (C)

| | In-memory (current default) | Badger on a PVC (optional) |
|---|---|---|
| Restart of the pod | all traces lost | **traces kept** (verified: 600 traces searchable after pod deletion, 600 new ones ingested) |
| Memory | peak 393 to 416 MiB under 60 min of experiments (soaked) | peak about 404 MiB on a synthetic 4,200-trace load; **not soaked** under real fault load |
| Disk | none | about 34 MB for ~4,200 traces (~100k spans), 2 h TTL |
| Complexity | none | needs a StorageClass, `Recreate` strategy, `fsGroup`; no `--memory.max-traces` |

Decision: **retain in-memory as the default** (it is the configuration that passed the 60-minute soak); ship the tested persistent variant as
`infra/observability/optional-10-jaeger-persistent.yaml` (server dry-run valid; verified only on an isolated throw-away namespace with synthetic traces, since removed).
The old untracked emptyDir patch (384Mi) is superseded and not committed. Persistence under real load: **NOT VERIFIED**.

## 6. Historical incidents (D)

42 incidents pre-date the automatic-recovery cutoff. Classified from live telemetry with read-only checks, then handled only through the existing recovery rules:

| Class | Count | Action |
|---|---|---|
| Recovered but unresolved (telemetry healthy for every signal) | 9 (INC-035, 037 to 044) | engineer-started verification (3 consecutive healthy checks) resolved all 9; evidence and timelines untouched |
| Active (a signal still outside its learned range when checked) | 1 (INC-036, frontend latency) | left open |
| Uncertain (telemetry older than the 2 h retention, so no baseline: "unverifiable") | 32 (INC-002 to 034 except those above); 25 of them were never linked to a planned experiment (early manual and test alerts) | left open; no deletion |
| In-scope incidents (INC-045 onwards) still open | 0 | all resolved automatically or by the rules |

Open now: 33 old incidents (32 uncertain, 1 active). Nothing deleted; INC-001 and INC-006 preserved.

## 7. Untracked files (E)

| Path | Finding | Decision |
|---|---|---|
| `images/` (two 1.5 to 1.9 MB design mockup PNGs) | not referenced by any document | not committed; kept on disk, excluded locally via `.git/info/exclude` |
| `telemetry-diagnose.txt` | stale diagnostic snapshot (pre-fix Jaeger restarts); no secrets found | not committed, kept |
| `tests/member2-telemetry-v2.tar.gz` | older snapshot of Member 2's files; 11 of 16 files differ from the committed, newer versions | not committed, kept |
| `docs/telemetry/jaeger-badger-storage.patch` | superseded (emptyDir, 384Mi) | not committed, replaced by the tested manifest |
| `backend/trace.db-wal`, `-shm` | SQLite working files | now covered by `.gitignore` (`*.db-wal`, `*.db-shm`) |

## 8. Clean-environment deployment test

Procedure: fresh `git clone` into an isolated directory, then only the documented steps, on other ports (18000, 13000) with its own database; the live stack was not touched.

| Step | Result |
|---|---|
| `python3 -m venv` plus `pip install -e '.[dev]'`; `npm ci` plus `npm run build` | **PASS** |
| Backend and frontend Docker images build, run non-root, health checks pass (earlier phase) | **PASS** |
| API start with an unmodified `.env.example` | **FAIL, fixed**: blank Prometheus/Loki/Jaeger URLs made telemetry health ERROR. `.env.example` now points at the read-only proxy; clone then reports OK for all 7 sources |
| Worker pointed at a second API | **FAIL, fixed**: `TRACE_API_URL` was ignored (real name was `TRACE_TRACE_API_URL`), so a second worker briefly posted heartbeats to the live API (about 30 s, no events). Both names are now accepted and documented |
| Token mode: 401 without or with wrong token, 200 with it, `/health` open, UI proxy injects the token, token absent from the browser bundle, worker polls successfully | **PASS** |
| Backup, restore, tamper refusal, in-use refusal | **PASS** (earlier phase, 49 incidents restored) |
| Observability manifests apply in a **new** cluster | **NOT VERIFIED**: a second kind cluster does not fit this 15 GB machine next to the live one; manifests were validated with server-side dry-run only |
| Shutdown and rollback commands | documented; rollback of the observability stack not re-executed |

`docs/DEPLOYMENT.md` gained a verified first-time-setup section (section 0) and the persistent-Jaeger note.

## 9. End-to-end demonstration

Run with `scripts/demo_run.py` (documented in `docs/DEMO.md`): pod failure on cartservice, 60 s. Final run EXP-063 / INC-058, real telemetry, no simulation:

| Step | Result |
|---|---|
| 1 Healthy services before | **PASS** (12 of 12, all pods 1/1) |
| 2 Fault injected through the Admin API | **PASS** (EXP-063) |
| 3 Telemetry and detection | **PASS**: first alert 12.2 s |
| 4 Incident created | **PASS**: INC-058 |
| 5 Correct service | **PASS**: origin cartservice, related checkoutservice and frontend, critical |
| 6 Automatic evidence | **PASS**: 81 records from all four sources (kubernetes 16, prometheus 21, jaeger 16, loki 28) |
| 7 Evidence IDs | **PASS**: `EV-001`... unique; visible in the UI (screenshot `docs/verification/screenshots/final-demo-evidence-INC-058.png`) |
| 8 Rollback | **PASS** (done) |
| 9 Recovery verification | **PASS** (completed / verified) |
| 10 Service health updated | **PASS**: map back to all Healthy within the script's wait |

Two earlier runs of the same script **failed step 10** (cartservice still Failing five minutes after recovery) and led to two fixes (section 12). Incident INC-058 then resolved by itself.

### Final five-scenario regression (latest code, one at a time, 330 s apart)

| Experiment | Scenario | Rollback / recovery | Detected | Incident |
|---|---|---|---|---|
| EXP-064 | cpu_stress, frontend | done / verified | 19.3 s | INC-059 high, origin frontend, 120 evidence records, 4 sources |
| EXP-065 | memory_stress, currencyservice | done / verified | 28.1 s | INC-060 medium, origin currencyservice, 28 records |
| EXP-066 | network_latency, recommendationservice | done / verified | 72.8 s | INC-061 critical, related frontend, 67 records |
| EXP-067 | config_failure, checkoutservice | done / verified | 80.2 s | INC-062 critical (the runner printed "not detected" because it read the result before detection was frozen; the API shows `detected: true`) |
| EXP-068 | pod_failure, adservice | done / verified | 9.4 s | INC-063 critical, origin adservice |

Each fault produced its own incident with the right origin; none merged with another. Evidence for fast incidents was still filling when the runner sampled it (INC-063: 18 records, 3 sources); the demo script waits and then sees all four.
Totals since EXP-025: **44 of 44 experiments completed, rolled back and verified.**

## 10. Frontend demo quality (5)

Checked by the browser suite and screenshots: navigation, status data equal to the API, no console errors, no failed requests, no overflow at three widths, evidence IDs
present, honest error states. Fixed: header overflow (phone). Fixed: map staying Failing about 5 min after recovery (window 300 s to 150 s) and statistical memory alerts
from a replaced pod's start-up peak (floor 80%). Known cosmetic: `/services/<unknown>` returns HTTP 200 and renders its own not-found state.

## 11. Security and operations review (6)

| Limitation | Status |
|---|---|
| Shared API token, no roles | **unchanged**; token auth verified in the clean clone |
| No TLS | **unchanged**; needs a reverse proxy |
| SQLite, no migrations | **unchanged**; WAL and busy timeout verified; backup and restore verified |
| Single instance of everything, no HA | **unchanged** |
| Jaeger traces lost on restart | **unchanged by default**; optional tested persistent manifest (section 5) |
| Fault injection | opt-in, bounded, audited; must stay disabled on shared clusters |
| Automatic recovery | enabled in the local `.env` only, with a cutoff (`2026-12-08T02:17:30Z`); default in the repository is off |
| Statistical alerts on a warming pod | reduced (80% floor) but not eliminated for other metrics, e.g. latency under host load: host contention from builds and browser tests produced INC-055 (frontend latency z=4.2); the tooling is sensitive to a busy machine |

**Local demo readiness:** met. **Production readiness:** not met (identity and roles, TLS, server database with migrations, HA, durable traces, load testing of TRACE itself).

## 12. Defects found and fixed in this phase

1. Header "New Investigation" overflowed a 390 px viewport by 3 px (Shell).
2. `.env.example` left observability URLs blank, so a fresh install reported telemetry ERROR.
3. Worker URL variable was `TRACE_TRACE_API_URL`; `TRACE_API_URL` is now honoured.
4. Recovery treated a harmless post-restart memory shift as unhealthy, so INC-050 and INC-051 never resolved (recovery now applies the detector's alert floor).
5. A replaced pod's memory start-up peak (61 to 77%) raised statistical alerts after recovery; floor raised to 80% (the 95% rule and crash-loop rule are unchanged).
6. The map stayed Failing about 5 min after recovery; freshness window now 150 s.

## 13. Test results

| Suite | Result |
|---|---|
| Backend pytest (detection, grouping, recovery incl. re-fire, evidence, security, telemetry, chaos, investigation interfaces) | **PASS: 219 passed**, 0 failed |
| `tsc --noEmit`, ESLint, `next build` | **PASS** |
| Playwright (3 viewports) | **PASS: 76 passed, 2 skipped, 0 failed** |
| Cluster: node Ready, 12 of 12 application pods 1/1; 7 observability pods 1/1 (1 restart each from the reboot); Prometheus targets 5 of 5 up; telemetry health OK for all 7 sources | **PASS** |
| Live experiments in this phase | **PASS**: EXP-059 to 068 all completed, rolled back, verified |
| Backup and restore | **PASS** (previous phase) |

Commits in this phase (all on `origin/main`, author `suprithdotenv`): see `git log 4b251bb..HEAD`; key ones: `b1f24f3` Playwright suite, `5acf9c7` header, `f034a14` re-fire test, `b47270f` persistent Jaeger manifest,
`f80e979` config, `e2c99ab` deployment docs, `14a2cef` recovery floor, `f5c194a` demo script and 150 s window, `d37f63c` 80% floor, `123c52b` demo docs. The commit that adds this report is the latest.

## 14. Remaining limitations and not-verified items

* Observability manifests on a brand-new cluster: dry-run only.
* Persistent Jaeger under real fault load: not soaked.
* Starting an experiment from the browser form is not in the automated suite.
* 33 historical incidents remain open (32 unverifiable, 1 active); no cleanup performed by design.
* The setup is sensitive to host load: run browser tests and builds before, not during, a demonstration.
* Out of scope: Gemini investigation and claim verification.
