# TRACE: complete frontend and end-to-end functional audit

Date: 2026-12-10 (second pass). Stack: kind cluster `trace` (Kubernetes v1.37.0), Online Boutique v0.10.7 (12 services, namespace `online-boutique`), TRACE API :8000, worker, web :3000, Headlamp :4466, storefront :8081.
Labels: VERIFIED WORKING / FAILED / PARTIALLY WORKING / NOT IMPLEMENTED / NOT TESTED / BLOCKED.
Nothing was committed or pushed, history is untouched, and no incident, alert, evidence record or experiment was deleted. Every real test ran against the live local application and cluster. Where a test feeds the page a fixed API response, it is called "isolated" below and is never used to claim an integration works.

## 0. Update, 2026-12-10 to 2026-12-11 (Gemini enabled; lifecycle, evidence selection, horizontal map, investigation workspace, map-state fix)

This section supersedes sections 1, 2 and 10 where they disagree. Sections 3 onward are the earlier pass and are kept as history; their Gemini statements are out of date (Gemini is now configured and was exercised live, see 0.6). Nothing was committed, pushed or reset; no incident, alert, evidence record or experiment was deleted.

### 0.1 Test results (executed, with counts)
| Suite | Command | Result |
|---|---|---|
| Backend | `cd backend && .venv/bin/python -m pytest -q` | **374 passed** (last run after the final backend change; no backend code changed after) |
| TypeScript | `npx tsc --noEmit` | clean |
| ESLint | `npx eslint src e2e` | clean |
| Production build | `npm run build` | succeeded |
| Playwright, all projects | `npx playwright test` | **390 passed, 30 skipped, 3 failed** in 11.9 min (423 tests across desktop, tablet, mobile) |
| Re-run of the 3 failures | `npx playwright test e2e/functional-audit.spec.ts` | **43 passed, 2 skipped, 0 failed** |
| New specs | `e2e/phase6.spec.ts`, `phase7.spec.ts`, `phase8.spec.ts` | pass in the full run above |

Honest note on the three failures: all were one test ("a live incident is reported as failing", once per project). It assumed exactly one unhealthy service, but the real cluster had four unhealthy at that moment (a fault was being run). The test now mocks every service's health explicitly. After that change I re-ran only that file (43 passed); I did **not** repeat the whole 423-test run, so "all green in one run" is not claimed. The 30 skips are by design (desktop-only, clipboard, or "needs an incident in a given state" guards).
Tests labelled MOCKED serve fixed API responses to reach states the healthy system is not in (a Gemini failure, an invalid answer, a running investigation, a new alert arriving). They prove the page's rules, never that an integration works. LIVE tests use the real app, cluster and stored data.

### 0.2 Fault to incident: real timings (EXP-014, config_failure on checkoutservice, 120 s)
| Stage | Time (UTC) | Since fault |
|---|---|---|
| Fault injected | 18:10:42.6 | 0 |
| First abnormal sample (computed from Prometheus) | 18:11:15 | 32.4 s |
| Prometheus alert `TraceErrorRateHigh` fired | 18:11:17.9 | 35.2 s |
| Alert received by TRACE | 18:11:22.5 | 39.8 s |
| Incident created (INC-033) | 18:11:22.5 | 39.8 s |
| Evidence collected | 18:11:22.5 to 18:11:22.9 | 0.4 s |
| Gemini started / completed | 18:12:30.7 / 18:12:34.7 | 108 s / 112 s (4.0 s call) |
| Fault removed (rollback) | 18:12:45.7 | 123 s |
Before Prometheus alerting rules existed, the same fault (EXP-013) was detected after 91.8 s by TRACE's own 30 s poller. No delay is added on purpose; the remaining latency is Prometheus' 15 s scrape and rule evaluation plus the 1 m rate window and the "at least 3 failed calls" guard on low-traffic services. Older incidents show "not recorded" for stages that predate the new columns; nothing is back-filled. Rollback restored `PAYMENT_SERVICE_ADDR`, 12 of 12 pods were Ready, and recovery was verified. A grid artefact in "first abnormal" was found and fixed (it could land after the alert time).

### 0.3 Evidence sources and Gemini request/response
Source selection (Metrics, Logs, Traces, Kubernetes events), Select all, Clear all, per-source availability, record counts and time ranges, and an inspect panel are on the incident page. The backend filters the package to the chosen sources (`selected_sources`, `not_selected_sources`, per-source omission counts, trace-ID correlations, request dependencies with in- and out-of-scope callers), rejects a model query to a source not chosen, and returns 409 when nothing real exists for the selection. Live check on INC-033: Loki + Kubernetes only, 25 records, 7,017 tokens in, 659 out, HTTP 200, verified claims shown. INC-028: 2 of 2 claims verified. The API key never appears in a response (tested). A missing key shows BLOCKED with the reason (MOCKED test; the real key is configured).

### 0.4 Dependency map (Overview)
Rebuilt as a **horizontal, left-to-right** map with arrows, health states, pan, zoom (buttons, Ctrl+wheel, keys) and Fit. The 16 request dependencies were checked against every Deployment's `*_SERVICE_ADDR` variables: all 16 match; one more is configured (frontend to shoppingassistantservice) but that service does not exist in the cluster, so it is not drawn. Jaeger observes 6 of 16 edges (several services emit no spans); the rest are drawn dotted. Layout is a pure function of the topology, so positions do not move on polling (measured). **Jitter root cause:** not the graph; page content above it changed height when an incident became live or quiet (all nodes moved together by up to 139 px within 100 ms when INC-032 went live, measured in a real fault run). Fixed by giving the map a fixed-height box and removing the changing hero.
Three states: (A) health only; (B) "investigating" while Gemini runs; (C) cause marks after a completed, validated investigation.

### 0.5 The "Checkout is Likely origin straight after the fault" bug
**Cause:** the map drew a *real but unrelated* Gemini result. EXP-017 injected a CPU fault on Checkout at 19:20:11; INC-038 did not exist for about 26 s. Until then the Overview's default incident was INC-033, an old quiet incident whose own investigation also said Checkout, and the map painted it onto live health. INC-038 later got its own valid result (started 40 s after detection, 3 of 3 claims verified). Prometheus labels, the alerting service and hardcoded values were not involved. I cannot tell which of the two the user saw; the first matches "immediately".
**Fix (`lib/graph.ts` `rolesFromInvestigation`, `CommandCenter.tsx`, `DependencyMap.tsx`):** marks only if the result's `incident_id` equals the shown incident (never a fallback), status is completed, TRACE's own checks passed (no invented evidence IDs, no contradicted claim on the top hypothesis), and the origin exists in the real topology (non-existent affected services are dropped with a warning). Only an alerting incident, or one the engineer selected, is drawn. Red arrows: only from a service Gemini named as affected into the origin or another affected service. Starting a new investigation clears earlier findings at once.
**Verified (`phase8.spec.ts`, 15 tests, MOCKED responses unless noted):** no mark before investigation; investigating state; Checkout only after the response; Cart instead of Checkout; uncertain answer shown as a hypothesis; switching incidents removes old marks while the new result is loading; new investigation clears findings; Gemini failure keeps the plain topology; invented evidence, a contradicted claim and an unknown service each show a warning and draw nothing; a quiet incident is drawn only when selected; LIVE: the real default never paints a quiet incident, and a result carrying another incident's ID is ignored.

### 0.6 Incident page, Overview, Experiments (redesign)
- **Incident page:** summary (alert, alerting service, detection time, status, evidence available), then the Gemini workspace on the same page: evidence cards, a six-stage progress view driven by backend state (no percentages), and a report (root-cause assessment with confirmed/hypothesis label, impact analysis with the map, evidence tabs by source with IDs linking to Evidence, remediation with risks and required human approval, conclusion). "Investigation" is no longer a tab; old `?tab=investigation` links scroll to it. TRACE still does not execute fixes: an engineer approves and applies, TRACE verifies recovery.
- **Overview:** health, active incidents, alerts today, services; the main incident; the map; recent alerts. Detection activity, recovery activity and key metrics moved to Monitoring; telemetry sources to System health; experiment history stays in the Experiments workspace.
- **Alert shake:** a new alert (stable key incident+time+title) shakes once for about 0.7 s, only that box; the first load and unchanged polls do not shake; reduced motion disables it (MOCKED test).
- **Experiments:** its own sidebar entry ("Test lab"), not an investigation category; scenario cards, service cards, duration presets and sliders, a live summary; all five scenarios, history and rollback unchanged. The duration range check can no longer be violated by typing, so that test now asserts the slider's limits.
- **Load generator:** Locust, 10 simulated users, 1/s, to `frontend:80`. Verified live: 73,492 requests and rising, 0.16% failures, 3.0 req/s by Locust and 3.09 req/s measured independently by Prometheus. It is simulated traffic, not real users; shown on `/services/loadgenerator`. Intensity was not changed.

### 0.7 Files changed in this work (all uncommitted)
Backend: `app/db/models.py`, `db/session.py`, `schemas/incidents.py`, `api/v1/routes.py`, `routes_phase2.py`, `routes_evidence.py`, `routes_loadgen.py` (new), `core/config.py`, `worker.py`, `main.py`, `services/{incident_manager,evidence,evidence_package,investigation,lifecycle,prom_rules,evidence_sources,loadgen}.py`; tests `test_prom_alerts.py`, `test_selection_lifecycle.py` (new), `test_worker.py` (fake Prometheus extended, no assertion weakened). Infra: `infra/observability/20-prometheus.yaml` (5 alert rules; applied as a ConfigMap and reloaded in place, backup in `.run/`), `apply-alert-rules.sh`. Frontend: `lib/{graph,types,api,hooks,useNewIds}.ts`, `components/command/{CommandCenter,DependencyMap}.tsx`, `components/domain/{investigation,InvestigationReport,EvidenceSelector,Lifecycle}.tsx`, `components/service/{ServiceDetail,LoadGenCard}.tsx`, `components/layout/Sidebar.tsx`, `app/{incidents/[id],admin,monitoring,system,investigations}/page.tsx`, `app/globals.css`; e2e `phase6/7/8.spec.ts` (new) and edits to `data`, `functional-audit`, `full-controls`, `navigation`, `redesign`, `sidebar` specs to match the new UI.
Backend/API additions: `GET /incidents/{id}/lifecycle`, `GET /incidents/{id}/evidence/sources`, `GET /evidence/package?sources=`, `POST /incidents/{id}/investigate` with optional `{sources}`, `GET /loadgen`.

### 0.8 Remaining limitations
- The chat-style `/investigations` page still sends all four sources; choosing sources is on the incident page.
- Only 7 of 12 services emit traces, so 10 of 16 dependencies cannot be confirmed from Jaeger (they are real calls per the Deployment config).
- Prometheus keeps 2 h: "first abnormal" for older incidents is reported as unavailable, not estimated.
- A Gemini answer is a hypothesis until an engineer confirms it; the map says so when confidence is below high or uncertainty is stated.
- Live Gemini has been exercised on a handful of incidents (for example INC-028, INC-033, INC-036, INC-038, INC-040); latency and answers vary between runs and are not guaranteed.
- On a phone the map opens at a readable zoom and is panned; Fit shows the whole graph at a small size.
- The root `env` file holds the real key and is not git-ignored; it should be deleted or ignored (awaiting the owner's decision).
- The full 423-test run was not repeated after the final one-test fix (see 0.1).

## 0D. Update, 2026-12-11 (incident-investigation redesign)

**What changed (frontend, integrated into the existing routes):** Overview attention state; one persistent dependency map and a six-stage lifecycle rail on the incident page; a primary-hypothesis panel with an explicit diagnosis status (adds *Probable* semantics and *Insufficient evidence*) and eight section tiles; clickable evidence IDs and service chips; two Approve/Reject action cards, "I applied this change" and a decision-history table; an inline conversation (engineer questions, context notes, Gemini answers) with a composer; selectable source panels; a source-to-Gemini handoff view.
**What changed (backend):** `engineer_messages` table, `POST /incidents/{id}/investigation/messages`, `answer_to_engineer`, an `applied` attestation, `engineer_decisions.remediation_id`, migration `0002`, and an off-by-default evidence fixture mode (`TRACE_EVIDENCE_FIXTURE_FILE`) used only by `scripts/insufficient_demo.sh`.

| Requirement | Status | How it is checked |
|---|---|---|
| Alerting node pulses only while an active incident has no investigation; stops when it starts; never the page | Functional | `phase12`: MOCKED investigation state (a real fault was not injected) |
| Reduced motion: static ring, no animation | Functional | `phase12` with `prefers-reduced-motion` |
| Map unchanged by Investigate or by clicking a service (positions, sizes, zoom) | Functional | `phase12`: node boxes relative to the canvas, before and after |
| Evidence panels with count, status, range, services, selected state, review tray | Functional | Seen live; existing `phase6` selector tests pass |
| Staged transition, no fake progress | Functional | Stages read backend state; the handoff line animates only while `in_progress` |
| Diagnosis status vocabulary; no "Confirmed" without an engineer | Functional | `verdictOf`; Confirmed only after an engineer decision |
| Approve (dialog says approval is not execution), Reject (reason required), more evidence, defer | Functional | `phase12` (decision endpoint MOCKED so nothing is recorded) |
| Applied is never implied | Functional | `applied` only after the engineer attests; the rail stays at "Approved, not applied" until then |
| Conversation: questions start a real round; suggestions never send | Functional | `phase12` (POST MOCKED), plus a LIVE run below |
| Insufficient-evidence scenario | **Simulated, real Gemini** | Isolated instance; see below |
| Recovery presentation (no misleading green) | Functional | Rail shows "Healthy, not credited" when recovered without a recorded applied change |

**Journey C, live Gemini on synthetic evidence (isolated instance on :8030/:3001, its own database, live telemetry URLs pointed at a closed port, incident `source=fixture`, banner "SIMULATED SCENARIO"):** Gemini (`gemini-3.5-flash-lite`) returned low confidence; TRACE showed "INSUFFICIENT EVIDENCE — ROOT CAUSE NOT ESTABLISHED" with 1 supporting record, 3 of 4 sources unavailable, and the gaps listed. Gemini also asked for Jaeger, Loki and Kubernetes evidence; the backend refused each because the engineer had not selected those sources, and the UI said so. An engineer-initiated question ("Why does the cited evidence support this root cause?") then started round 2 and Gemini's answer was stored and shown. That follow-up was **engineer-initiated, not a Gemini-requested fetch**.

**Not exercised:** Journey A and D against a live fault. No fault was injected in this pass (the earlier approval covered one experiment only); the pulse and the applied state were tested with mocked API state, labelled above. A Gemini-requested follow-up fetch with live Gemini has still never been triggered, because Gemini has not asked for evidence the backend could accept in any live run.

## 0C. Update, 2026-12-11 (investigation report, approval workspace and follow-up redesign)

**Report:** one document with a header (status, incident, severity, verdict, round, last update, headline diagnosis, five at-a-glance answers) and sections A to I: executive summary, root-cause assessment, evidence table (expandable rows with source, service, time, supports/contradicts, "why it matters" from the claims that cite it), failure propagation (observed vs inferred) with the map, impact (only measured values), alternative hypotheses, evidence gaps (including empty/errored/sampled sources), next actions (investigate vs remediate), recovery criteria (from real recovery checks). The duplicate "Investigation conclusion" card and the duplicate recovery section were removed. Verdict is derived, never invented: Confirmed by an engineer / Hypothesis, not confirmed / Cause not established / Contradicted by evidence / Inconclusive.
**Approval workspace** (now in the main incident flow, not a tab; `?tab=response` still lands on it): action class (restart, scale, config, rollback, investigation only; disruptive flagged), current-versus-proposed table (current only from what the dry run read), preconditions, rollback only when derivable from the read configuration, five-step lifecycle with decision maker, time and reason, audit history. Approve / Reject (reason required) / Defer / Request more evidence, with native modal dialogs. Approval does not mark anything applied.
**Follow-up:** round timeline (each round, what was retrieved between rounds, failed rounds), stage label, "Fetch requested evidence" now shows the exact queries and window in a confirmation dialog first, "Request different evidence" (engineer-originated requests pass the same backend gate: `POST /incidents/{id}/investigation/request-evidence`), Defer / Resume / Stop / Retry.
**Defects found while inspecting the real UI and fixed:** the Loki context lines (long unbroken JSON) made `/evidence` 908 px wide on phones; the recovery table overflowed by 24 px on phones once it moved into the main flow; the approval card and fetch button overflowed on phones.
**Results on the final code:** backend 394 passed; `tsc` and `eslint src e2e` clean; production build succeeded; Playwright full suite (desktop, tablet, mobile) **447 passed, 30 skipped, 0 failed**. Several older tests were updated to the new UI (three tabs instead of four, confirm-before-fetch, reject needs a reason, report sections); none were removed.
**Live Gemini:** a fresh live round on INC-051 returned HTTP 200 (one transient retry first), 18,765 tokens in, 783 out, 14 s, 69 evidence records, 0 invented references, claims validated. Gemini concluded and asked for nothing, so there was again NO live follow-up; the follow-up UI and backend are verified with mocked Gemini and controlled responses only.
**Not run:** the live fault-to-recovery demonstration (disruptive; needs your explicit approval). Not committed or pushed, as requested.

## 0B. Update, 2026-12-11 (final pass): engineer workflow, investigation controls, fresh full test run

**Added:** `POST /incidents/{id}/acknowledge | assign | resolve | reopen` (resolve needs a written reason; every action is an audited decision; TRACE never does these on its own). `POST /incidents/{id}/investigation/hold` (defer, stop, resume; earlier rounds are never deleted, and a hold blocks follow-up fetches). Retry: if Gemini fails after follow-up evidence was fetched, the evidence is kept and `POST .../investigation/follow-up` re-asks Gemini without querying the sources again (this closed a real gap: the fetched requests were marked executed, so nothing could be retried). New incident columns (acknowledged_at/by, assignee, resolution_note, investigation_hold) were added by the idempotent startup migration; verified on the real database by restarting the API (existing incidents intact). Frontend: Incident handling panel on the incident page, and Retry / Defer / Resume / Stop in the follow-up panel. README: new endpoints, troubleshooting table, corrected limitations.

**Final results, run after the last code change:**
| Check | Result |
|---|---|
| Backend `pytest -q` | **392 passed** |
| `tsc --noEmit`, `eslint src e2e` | clean |
| `npm run build` | succeeded |
| Playwright, full suite, desktop + tablet + mobile | **438 passed, 30 skipped, 0 failed** (13.7 min) |

**Live versus mocked, stated plainly:** Live Gemini: round-one investigations on real incidents (INC-045, 044, 042, 041) ran against the real provider and real Loki/Prometheus/Jaeger/Kubernetes evidence. Gemini concluded each time, so a live follow-up round was NOT produced and none is claimed. Follow-up rounds, retry, hold, approval and incident workflow are verified with mocked Gemini and mocked browser responses (`test_follow_up.py`, `phase9.spec.ts`, `phase10.spec.ts`) plus the real endpoints. No fault was injected this pass, so detection through recovery was not re-run end to end today (it was run earlier: EXP-014 / INC-033).

**Not done:** Alembic migrations (additive startup migrations are used); applying an approved remediation from inside TRACE (by design TRACE does not execute fixes; the engineer applies it and TRACE verifies recovery); rollback plans (Gemini supplies none, so none are shown); a live fault-to-recovery run in this pass; the alert shake repeats only once per new alert.

## 0A. Update, 2026-12-11: Loki logs bug, Gemini follow-up rounds, remediation approval

### Loki "Logs: 0" bug
**Root cause (traced with real Loki queries):** Loki was healthy and held large volumes (6 h: frontend about 195,000 lines, cartservice about 59,600, checkoutservice about 6,100, paymentservice about 4,100; productcatalogservice only 4). Label `service_name` was correct. TRACE's automatic query kept ONLY error-like lines; Online Boutique mostly logs ordinary request lines and many faults leave no error text, so incident windows returned 0 or 1 error-like lines out of dozens to thousands. Not a UI counter, timestamp or label problem.
**Fix (`services/adapters.py fetch_logs`):** error-like lines first, then a de-duplicated sample of ordinary lines as marked `context` records (own evidence IDs), plus the number of lines Loki holds in the window. Unreachable Loki and a rejected query are reported differently; a failed count/context query never hides the error lines; Gemini's "logs containing X" follow-ups return exact matches only. `evidence_sources.py` adds `status`/`status_text` (records, sampled, no_matching, unavailable, query_failed, not_collected, collecting); chips and cards show these instead of a bare 0.
**Real result after a live evidence refresh (nothing deleted; a new evidence round was added):** INC-038 0 to 12 log records, INC-040 0 to 25, INC-029 0 to 1.

### Gemini follow-up rounds
**Defects found in the existing flow:** (1) the model was never given its own earlier hypotheses in later rounds, only the evidence, so context was lost; (2) requests were executed automatically inside one background call, so the engineer never saw or approved them, and once an investigation existed there was no way to continue; (3) claims from every round were stored without a round label, so rounds could not be told apart.
**Now:** `POST /incidents/{id}/investigate` runs ONE round (`step=True`) and stops, storing Gemini's requests after backend validation (allowed source, in-scope service, catalog metric, safe LogQL text, not already answered). `GET /incidents/{id}/investigation/follow-up` returns pending requests, rejected requests and "round N of 3". `POST` on the same path (engineer clicks "Fetch requested evidence and continue investigation") re-validates, queries the real sources, stores records under new stable IDs, sends them to Gemini together with `previous_rounds` (earlier hypotheses, what was asked, which evidence IDs came back), validates the reply and its claims, and stores one new round. Maximum 3 rounds; 409 when nothing is pending, Gemini concluded, or the limit is reached. New DB column `claim_verifications.round` (idempotent migration). The old automatic loop remains for scripts/tests (`step=False`).
**UI:** follow-up panel on the incident page: round indicator, Gemini's requested evidence and why, the fetch action, "Gemini is investigating..." with an animated ellipsis driven by the backend `in_progress` flag (no artificial delay), duplicate-click guard, error with Retry, a history of rounds showing "Retrieved N record(s): EV-..." only after the backend confirms, and refused requests shown as refused.

### Remediation approval
Each recommendation shows the proposed change, expected result, current configuration (from the dry run), what the command would do, supporting evidence IDs, risks, safety checks, and a four-stage strip (Recommended, Engineer approval, Applied, Recovery verified). Actions: Approve change (opens a confirmation stating the exact command and that TRACE will not run it), Reject recommendation, Request more evidence, Defer decision. Backend accepts `approve | reject | block | defer | more_evidence`; only approve/reject/block close the recommendation. Approval is refused until the diagnosis is confirmed and when the safety gate failed. **Rollback:** the model supplies no rollback plan, so the card says so rather than inventing one.

### Verification actually run
| Check | Result |
|---|---|
| Backend `pytest -q` | **389 passed** (new: `test_loki_logs.py` 9, `test_follow_up.py` 6) |
| `tsc --noEmit`, `eslint src e2e` | clean |
| `e2e/phase9.spec.ts` (all 3 projects) | **30 passed** (MOCKED responses) |
| Live Gemini, round 1 in step mode | INC-045, 044, 042, 041: completed; Gemini concluded each time and asked for no more evidence |
| Live follow-up fetch | **NOT exercised live**: no live round asked for more evidence. Verified only with mocked Gemini (`test_follow_up.py`: three rounds, evidence IDs, context carried forward, validation, cap) and mocked browser tests. Do not read this as live end-to-end proof. |
| Full Playwright run (3 projects) | **411 passed, 30 skipped, 12 failed** (14.4 min). The 12 were 4 tests x 3 projects: three depended on which incident happened to be first (one picked INC-041, where Gemini made a contradicted claim, so the map correctly drew nothing; one expected a bare `0` that now reads "no matching records"; one assumed the API's first incident is on page 1 of the list). I fixed those tests (they now pick a validated investigation, check the new status text, and open the first visible row) and re-ran only `data.spec.ts:5` and `phase7.spec.ts`: **55 passed, 2 skipped, 0 failed**. The whole suite was NOT re-run after those test edits. |

### Not done in this pass
No live fault run (the cluster was left alone); no loading-state audit of every page beyond the follow-up, investigation and approval flows; "Request more evidence" records the choice but does not itself start a round; alert shake unchanged from Phase 7 (one finite shake per new alert, not repeated until acknowledged); rollback plans are not generated.

## 1. Verdict
**Ready for a judged demo, with named limits. Not "complete" in the strict sense: live Gemini is BLOCKED, so the AI investigation workflow, the one workflow that depends on it, is unverified.**
Everything else a judge can touch (frontend, backend, Kubernetes, telemetry, detection, incidents, all five fault types, rollback, recovery, the storefront) was exercised for real and works. Two real defects were found and fixed in the first pass. This pass found no new application defect; it found test-side issues and one tooling mistake of mine (section 14).

## 2. Test results (all run after the last application-code change; nothing reused)
| Suite | Command | Result |
|---|---|---|
| Backend | `cd backend && .venv/bin/python -m pytest -q` | **310 passed**, 0 failed |
| TypeScript | `npx tsc --noEmit` | clean |
| ESLint | `npx eslint src e2e` | clean, 0 warnings |
| Production build | `npm run build` | succeeded |
| Playwright (desktop, tablet, mobile) | `npx playwright test` | **211 passed, 17 skipped, 0 failed** |
| Control sweep (real browser, mutations blocked) | `node sweep.mjs <viewport>` | desktop 412 and mobile 293 controls operated with request capture; tablet 280 operated in an earlier run before the capture was fixed (controls and errors valid, per-control requests not captured); **0 console errors, 0 failed or 5xx requests in all three** |

The 17 skips are by design (desktop-only keyboard tests, clipboard permission, "creates a real incident" tests run on one viewport, "needs more than 15 incidents" guard). Backend tests include API, database, incident, experiment and evidence tests (310 in total, the full suite).

## 3. Route inventory (reconfirmed from `src/app`, 16 page files plus the 404)
`/`, `/overview` (redirects to `/`), `/incidents`, `/incidents/[id]`, `/incidents/[id]/recovery` (redirects to `?tab=response`), `/investigations`, `/investigations/[id]/review` (redirects to `?tab=investigation`), `/services`, `/services/[id]`, `/monitoring`, `/evidence`, `/architecture`, `/evaluations`, `/system`, `/settings`, `/admin`. All VERIFIED WORKING, 0 console, page or network errors.

## 4. Controls tested
Method: a real-browser sweep clicked, selected or typed into every visible control on 19 route/tab combinations at three viewports (50 per route cap, two samples of repeated list rows), recording the API request each one sent. Every non-GET request was held back and logged as "would send", so the sweep could not change data. Scripted tests then exercised the behaviours.

| Area | Result |
|---|---|
| Sidebar (4 categories, collapse, links), header bell, search palette (Ctrl+K, `/`, Enter, Escape), mobile drawer | VERIFIED WORKING |
| Overview: hero, KPI tiles, quiet banner, incident cards, service chips, map nodes | VERIFIED WORKING |
| Incidents list: search, severity/status/origin/Activity filters, sort, scope, Clear, row click | VERIFIED WORKING |
| **Incidents pagination** | VERIFIED WORKING, **isolated** (40 fixed incidents): 15 per page, Next/Previous, both ends disabled, `?page=` deep link. With real data (14 incidents) no pager shows, which is also correct. Pagination over real data: **VERIFIED WORKING later the same day**, once audit activity had created 16 incidents (page 1 shows 1–15, page 2 shows 16, Previous/Next and the URL behave correctly, 0 console errors) |
| **Report a problem (submit alert)** | VERIFIED WORKING: required service blocks the submit, Cancel and Escape post nothing, the payload is exact (`service, metric, trigger:"manual", severity, description`), the incident is stored as `source=manual`, the page navigates to it, and a 422 from the API is shown inside the open modal |
| Incident detail: 5 tabs, evidence copy/search/chips/refresh, response controls | VERIFIED WORKING |
| **Evidence page (`/evidence`)** | VERIFIED WORKING on real data (INC-005, 160 records): incident picker requests that incident's evidence; all six category chips list exactly the number they show; search, impossible search, service filter, "Most relevant only", "Also show alerts"; a row opens the inspector for that record with a correct copy-ID button; timeline bars select records; Refresh posts once; a 503 is shown in words |
| Services (pie/list, search, filters, drawer, detail, unknown service), Monitoring (service and metric selectors send the right query), System (Re-check now), Architecture, Evaluations ("not run"), Settings (read-only) | VERIFIED WORKING |
| Experiments: validation gates, typed-name gate, acknowledgement, Cancel, history/cluster/audit tabs | VERIFIED WORKING |
| **Experiment form payloads** for cpu_stress, memory_stress, network_latency, pod_failure | VERIFIED WORKING (POST intercepted, nothing started; parameters in the request are exactly those chosen) |
| Investigations chat | PARTIALLY WORKING: composer, history, incident menu work; Send is disabled with the reason shown because the model is not configured |
| Number inputs in the sweep | Not typed into by the sweep (a sweep limitation); covered by the range-check spec |

### Frontend action → endpoint → state change (all seen in a real request)
| Control | Request | State change |
|---|---|---|
| Confirm / Correct / Reject diagnosis | `POST /incidents/{id}/decision` `{decision, note?, corrected_cause?}` | row in `engineer_decisions`, `incidents.engineer_decision` set |
| Propose a fix | `POST /incidents/{id}/remediations` | safety check; `delete namespace` is stored as `blocked` with the reason |
| Approve / Block | `POST /incidents/{id}/remediations/{rid}/decision` | status `approved` / `blocked` |
| Start verifying / Check now | `POST /incidents/{id}/recovery/start`, `/recovery/check` | `recovery_checks` rows; 3 healthy checks set the incident `resolved` |
| Refresh evidence | `POST /incidents/{id}/evidence/refresh` | new evidence rows only; IDs never change |
| Report a problem | `POST /incidents/events` | alert + incident via normal grouping |
| Review and inject / Inject fault | `POST /admin/experiments` | real Kubernetes change, `chaos_audit` rows |
| Stop and roll back now | `POST /admin/experiments/{id}/stop` | rollback, recovery verification |

## 5. API, types and database
36 of 37 frontend calls map to real backend routes and methods (the 37th is a regex artifact on `/telemetry/health`). Backend routes the UI does not call: worker heartbeat, lifecycle preview/sweep, admin services, experiment by id, telemetry health/events history/scenarios/verify-fault, evidence package. Evidence package export is **NOT IMPLEMENTED in the UI** (backend exists).
Database (`backend/trace.db`): `PRAGMA integrity_check` ok, no foreign-key violations, no orphan alerts or evidence, API incident and experiment counts equal the database, every `alert_count` matches, no incident with a NULL `last_alert_at`. Polling: the Overview no longer polls experiments every 3 s when none is running (every 15 s instead). No page shows duplicate requests on load except three `/metrics/timeseries` calls on the Overview.

## 6. Kubernetes and Online Boutique
All 12 Deployments 1/1, 12 pods Running 1/1, 12 services, node Ready (364m CPU, 2.3 GiB). kubectl, Headlamp (read-only SA) and TRACE agree: same 12 pod names, 0 ready or restart mismatches, 0 availability mismatches, 6 Warning events in kubectl and the same in TRACE, namespace `online-boutique`. VERIFIED WORKING.
**Storefront shopping flow, real browser, VERIFIED WORKING:** home (9 products), product page (price, recommendations), add 2 to cart, cart (Cart (2), qty 2), currency switch to EUR and back, checkout form, order confirmation with Confirmation and Tracking IDs, total paid $48.97, emailservice logged the confirmation request, cart empty afterwards. Notes: the card field accepts digits only (my first attempts failed on that and a missing CVV, which were my input errors, not defects); an unknown product id returns HTTP 500 and the stock storefront scripts throw a harmless `reading 'fn'` page error. Both come from the unmodified upstream storefront, not TRACE.

## 7. Observability (queried directly, not inferred from running pods)
- **Prometheus:** 5 jobs, all targets up (cAdvisor, kube-state-metrics, collector, span metrics, Prometheus). 12 running pods and 12 fully available Deployments seen through kube-state-metrics; cAdvisor series for 12 pods; frontend CPU and memory returned. Span metrics (`traces_span_metrics_calls_total`) exist for all 7 traced services. The OpenTelemetry Collector reports 0 failed and 0 refused spans.
- **Loki:** labels `k8s_namespace_name`, `k8s_pod_name`, `service_name`, and others; the only namespace is `online-boutique`; 12 services plus `k8s-events`. frontend, checkoutservice and paymentservice each returned logs in the last 15 minutes tagged with the right namespace, including my checkout's `[PlaceOrder]` line. **The card number I submitted appears in 0 log lines** (redaction works).
- **Jaeger:** 8 services. frontend, checkoutservice and productcatalogservice each returned 20 traces in 1 h; my checkout produced a 35-span `PlaceOrder` trace across 7 services. cartservice, shippingservice and adservice have no traces **by design**: those images have no tracing code in v0.10.7 (documented in `90-enable-tracing.sh`).
- **kube-state-metrics, Kubernetes events collector:** working (events are queryable in Loki and in TRACE evidence). VERIFIED WORKING.

## 8. Detection and incident lifecycle
Detection, alert grouping, creation, updates, evidence collection and detail rendering all worked on real faults (section 9). Live, quiet, resolved/closed states, Overview counters, bell and service health agree with each other and with the API (INC-006 fix reverified: at the end of the run the API and UI both say 12 open, 0 live, 12 quiet, all 12 services healthy, and the headline reads "All 12 services are healthy").
- **INC-007, INC-009 and INC-011** are each a single `frontend latency_p95` statistical alert (44, 63 and 96 ms) that coincides with my own builds and Playwright runs, not a fault. INC-011 was not mentioned in the first report; it was created at 09:25 during a test run. The system cannot know the cause, so it keeps them open as the user required; they are classified **quiet** and have no effect on current health or on the headline.
- **INC-013 and INC-014** are manual incidents created by the Report-a-problem tests (service emailservice, severity low, metric `audit_manual_report`).
- **Closure model (documented, no new functionality added):** an incident becomes `resolved` only through recovery verification (3 consecutive healthy checks), shown for INC-010. There is no manual resolve, acknowledge or assign action (**NOT IMPLEMENTED**). The `rejected` status exists in the model but no code path ever sets it: "Reject" only records a diagnosis verdict. A design decision is needed before adding either (section 12).

## 9. Fault injection and recovery (one at a time, bounded)
| Exp | Scenario | Target and parameters | Observed real effect | Detected | Result |
|---|---|---|---|---|---|
| EXP-001 | pod_failure | productcatalogservice | pod replaced | yes | completed, verified |
| EXP-002 | config_failure | checkoutservice (`PAYMENT_SERVICE_ADDR`) | checkout returned 500 with the pod Running | yes (INC-005) | completed, verified; checkout 200 after rollback |
| EXP-003 | network_latency | frontend to productcatalogservice, +500 ms | page latency about 11 ms to about 3.0 s | yes | completed, verified |
| EXP-004 | pod_failure | frontend | brief outage, replaced | yes | completed, verified |
| EXP-005 | pod_failure (via UI) | adservice | pod replaced | INC-008 | completed, verified |
| EXP-006 | config_failure (via UI, stopped early) | recommendationservice | service failing | INC-010 | stopped, rollback done, verified |
| **EXP-007** | **cpu_stress** | productcatalogservice, `cpu_limit_m=20` (limit 200m), 120 s | rollout, storefront 500 after 11.5 s at +30 s, then slow responses (0.14 to 0.47 s versus 0.015 s) | yes: INC-012 (`pods_unready`, frontend latency 465 ms, recommendationservice) | completed, rollback done, recovery verified; limits restored to 200m/128Mi |
| **EXP-008** | **memory_stress** | recommendationservice, `memory_limit_mi=24` (limit 450Mi, working set about 34Mi), 240 s | new pod OOMKilled 5 times (exit 137) while the old pod kept the storefront at HTTP 200 throughout | yes: joined INC-012 (`pods_unready`, `restarts_5m` 5.17, latency); evidence EV-067 records OOMKilled | completed, rollback done, recovery verified; limits restored to 450Mi |

Before each run the implementation was read: both stress scenarios only lower a container's own limits (they cannot raise node CPU or memory), keep a snapshot of the original resources and restore from it; parameter ranges are enforced (CPU 5 to 100m, memory 16 to 128 MiB). The host stayed healthy (7.5 GB free). The cluster ends with 12 of 12 pods Ready, no active experiment, original resource limits in place.
Telemetry check per run: Prometheus (pod readiness and restarts, latency), Kubernetes events (OOM, BackOff, Unhealthy) and Loki/Jaeger evidence were collected into INC-012 (130 records: Kubernetes, Prometheus, Loki, Jaeger). Each fault except EXP-007 and EXP-008 was verified in the first pass; those two were driven through the API with the form payloads proven separately in the UI tests, so the live-run view was not re-observed for cpu_stress or memory_stress (PARTIALLY WORKING for UI-driven stress runs).

## 10. Gemini: BLOCKED — API KEY NOT CONFIGURED (history; superseded by section 0, the key is now configured)
`/ai/status` returns `available:false, "TRACE_GEMINI_API_KEY is not set"`. No live call was attempted and no key was sought or invented. The UI reports this in words (Send disabled with the reason; evidence retrieval and the deterministic summary still work). The backend suite includes **mocked** Gemini tests for the client, investigation rounds, verification and error handling (for example `test_gemini_client.py`, `test_investigation.py`); they pass, are mocked, and are **not** live Gemini verification. AI hypotheses, claim verification, the investigation chat and the Inspector are BLOCKED.

## 11. Bugs fixed (cumulative)
1. Overview headline, tiles and bell contradicted each other (INC-006): live versus quiet activity now comes from the backend using the same 150 s rule as service health. Nothing is auto-closed.
2. Decisions and recovery checks reset the freshness clock, so a recovered service looked failing again: new `incidents.last_alert_at`, moved only by ingested alerts, with an idempotent SQLite migration (database backed up first).
3. Experiments were polled every 3 s on every page: now 3 s only while one runs.
4. Tests depended on the developer's `.env` namespace: `conftest.py` pins `default`.
5. "Command Center" strings left over after the rename to Overview.

## 12. Known limitations and remaining issues
- Gemini BLOCKED (section 10).
- No manual resolve, acknowledge or assign; `rejected` is unreachable. **Design decision needed from the project owner before any change.**
- Evidence package export is not exposed in the UI.
- Pagination cannot be demonstrated on real data until there are more than 15 incidents.
- cpu_stress and memory_stress were run through the API, not through the live-run UI view.
- Jaeger has no traces for cartservice, shippingservice and adservice (upstream limitation).
- Statistical latency alerts fire on host CPU load from builds and test runs (INC-007, 009, 011). They are honest detections but may surprise a judge if the machine is busy during a demo; keep it idle.
- The storefront's unknown-product 500 and a `reading 'fn'` script error are upstream.
- Each full Playwright run creates one `source=manual` incident (the real Report-a-problem test, desktop only).

## 13. Data created by this audit (none deleted)
INC-005 to INC-014 and EXP-001 to EXP-008. INC-010 is resolved; all others are open and quiet. Backup: `~/trace-backups/db/` (outside the repository).

## 14. Test-side corrections (each investigated before changing)
`redesign.spec.ts` (ambiguous `Severity` label, hidden table copy on narrow screens), `data.spec.ts` (same hidden-copy issue), `responsive.spec.ts` (clipped `.truncate` spans, no real overflow), `test_incident_lifecycle.py` (helper now sets `last_alert_at`). Expectations were not weakened: each still asserts the same behaviour. Tooling mistakes of mine, not app defects: a sweep that truncated the request capture (fixed and rerun), typing text into number inputs, and checkout inputs (digits-only card, CVV).

## 15. Final Git status
HEAD is still `0f2e779`. Nothing committed or pushed; 40 changed or new paths, all local. New this pass: `frontend/e2e/full-controls.spec.ts`. Earlier: `backend/tests/test_incident_activity.py`, `frontend/e2e/functional-audit.spec.ts`, `infra/demo/`, `scripts/demo_*.sh`, `scripts/pf_loop.sh`, and `docs/verification/` (this report and the Kubernetes demo setup).
