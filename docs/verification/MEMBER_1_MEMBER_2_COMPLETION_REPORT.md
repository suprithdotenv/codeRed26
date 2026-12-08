# TRACE: Member 1 and Member 2 completion report

Date: 2026-12-08 (UTC). Branch `main`, GitHub `suprithdotenv/codeRed26`. Status words: **PASS**, **FAIL**, **NOT VERIFIED**.
Gemini investigation and claim verification are **OUT OF SCOPE** for this report and were not configured, called or changed.

## 1. Executive summary

Both members' deliverables work together on the live kind cluster. All 34 fault experiments run since EXP-025 (five scenarios, one at a time) completed,
rolled back and had recovery verified. Detection, incident grouping, evidence collection, automatic recovery and the UI were exercised end to end and
several real defects found by that testing were fixed (section 9). The system is **ready for a local hackathon demonstration**. It is **not production
ready**: authentication is a single shared token, there is one instance of everything, the database is SQLite and Jaeger stores traces in memory (section 10).

## 2. Environment restore

After the host reboot (kind node up 39 min, every pod restarted once) the proxies (8001, 8002), API (8000), worker and UI (3000) were started individually
with logs in `.run/`, with no `run_all.sh` / `stop_all.sh`. API health, UI, worker polling, proxy and cluster health: **PASS**.
Telemetry health reports `SAMPLED` for about 60 minutes after any pod restart; that is the honest state, not a fault.

## 3. Member 1: infrastructure and Admin Control Center

| Item | Result |
|---|---|
| kind cluster, 12 Online Boutique pods Ready, node Ready | **PASS** (checked at start and end) |
| Topology (12 services, declared call graph) | **PASS** (loaded in the container smoke test and the UI) |
| Five fault scenarios, one at a time | **PASS**: 34 of 34 experiments completed, rollback `done`, recovery `verified` |
| Fault changes the intended service | **PASS** (pod replaced, CPU/memory limits changed and restored, 500 ms netem delay seen as p95 5 ms to ~970 ms) |
| Experiment history, audit log, duplicate prevention | **PASS** (every run in history; runner refused to start while one was active) |
| Admin UI (Experiments page) | **PASS** (visual review; reports cluster readiness from live data) |

### Detection by scenario (first alert after injection)

| Scenario | Detected | First alert |
|---|---|---|
| pod_failure | 16 of 17 | 3.2 to 28.9 s. The one miss (EXP-030) was before the pod-age fix; 12 of 12 runs since all detected |
| cpu_stress (frontend) | 4 of 4 | 5.1 to 15.1 s (readiness), latency ~105 to 134 s |
| memory_stress (currencyservice) | 4 of 4 | 3.3 to 33 s (readiness), crash-loop alert 65 to 153 s |
| network_latency (recommendationservice) | 7 of 7 | 69.9 to 94.1 s (one 122 s, after the old 90 s window) |
| config_failure (checkoutservice; only frontend, recommendationservice, checkoutservice are allowed) | 2 of 2 | 64.4 s and 81.3 s |

## 4. Member 2: observability and telemetry

| Component | Result |
|---|---|
| Prometheus | **PASS**: 5 of 5 targets up, 0 down, container and pod-state metrics for all 12 services, 0 out-of-order samples |
| Loki | **PASS**: logs for all 12 services plus `k8s-events` (productcatalogservice only logs at startup, so it can be empty for an hour) |
| Redaction | **PASS**: 9,360 stored lines scanned: 0 emails, 0 IPv4, 0 CVV, no real card numbers. The loose 13-digit pattern matched 1,000 millisecond timestamps and 1 UUID (Luhn-valid rate 10%, equal to chance). 1,428 redaction markers seen |
| Jaeger | **PASS** with limits, see below |
| kube-state-metrics | **PASS** |
| Kubernetes events collector | **PASS**: Ready, events in Loki, health OK (126 received, 126 sent, 0 failed), events of deleted pods still searchable, history API returns events. RBAC is a namespaced Role: get/list/watch on `events` in `default` only (list in kube-system, delete, pods all denied) |
| OpenTelemetry collector | **PASS**: 194,726 spans accepted, 194,700 sent to Jaeger (26 in flight), 0 refused, 0 send failures, export queue 0 |
| Telemetry router and health | **PASS**: five endpoints registered and answering; health reports per-source states and never reports a stopped source as healthy |

### Jaeger (R3), full history

| Attempt | Configuration | Result |
|---|---|---|
| 1 | 4000 traces, 512Mi, 60 min normal load | peak 236 MiB (46%), 0 restarts, **but OOMKilled** ~12 min later during experiments |
| 2 | + `GOMEMLIMIT=380MiB`, 60 min with 4 experiments | **FAIL**: peak 379 MiB (74%), OOMKilled |
| 3 | **2000 traces, 640Mi, `GOMEMLIMIT=450MiB`**, 60 min with 4 experiments | **PASS**: peak 393 MiB (61.4%), 0 restarts, 0 OOM kills |

Since then Jaeger has run with 0 restarts through a further 20 experiments. Traces are held **in memory**: a restart loses them all. Member 2's Badger
patch (disk-backed traces on an `emptyDir`, `docs/telemetry/jaeger-badger-storage.patch`) was reviewed but **not adopted or tested**; it would survive a
container restart but not pod deletion. **Persistent storage: NOT VERIFIED.**

## 5. Incident grouping

Measured defects and fixes (each with a regression test and a live re-run):

1. A lingering re-observed alert kept an incident open, so a later fault on a neighbour was absorbed. Fixed: an incident absorbs only while it gains **new** alerts.
2. A service's own incident lost to a neighbour match (a shared caller pulled cartservice's alert into an adservice incident). Fixed: own incident always wins.
3. `frontend` (caller of everything) chained independent faults into one incident (EXP-050 to 052). Fixed: an alert joins only if it is a **caller** of a service in the incident (symptom) or a **callee of its origin** (root cause detected late).

Clean live validation, EXP-056 to 058 with 45 s gaps: three independent faults produced **three incidents** with correct origins (INC-052 recommendationservice with
frontend as symptom, INC-053 adservice alone, INC-054 cartservice with frontend and redis-cart). **PASS.**

## 6. Evidence collection

| Check | Result |
|---|---|
| Automatic collection when an incident opens or grows, all affected services, 4 sources | **PASS** (e.g. INC-054: 66 records from all four sources; INC-052: 8 services covered) |
| Unique, stable IDs | **PASS**: 54 incidents, 2,736 records, 0 duplicate IDs, 0 malformed IDs; refresh twice kept old IDs and added only EV-019 |
| Timestamps and source references | **PASS**: 0 records missing source_ref, timestamp or source record id |
| Evidence page shows backend IDs, copy action, deep links, refresh | **PASS** (verified earlier in the browser at three sizes; unchanged since) |
| Honest missing-evidence reporting | **PASS** (states OK / EMPTY / ERROR / SAMPLED per source) |

## 7. Recovery

Automatic recovery is **enabled** in the local `.env` only after the controlled live test, with `TRACE_AUTO_RECOVERY_SINCE=2026-12-08T02:17:30Z` so existing incidents are never touched.

| Check | Result |
|---|---|
| Quiet incident starts verification by itself | **PASS** (INC-045 after 150 s of quiet) |
| Resolves only after 5 consecutive healthy checks | **PASS** (five checks 30 s apart over availability, readiness, memory, error rate) |
| Never auto-resolves `investigating` / `awaiting_review` | **PASS** (INC-046 forced to `investigating` for the test: never touched; the status was set directly in the database because no model is available, and restored afterwards) |
| Pre-existing incidents untouched | **PASS** (42 reported `out_of_scope`; INC-001 and INC-006 preserved) |
| Alert re-fires during verification cancels it | **NOT VERIFIED live**; covered by unit tests only |
| Full timeline preserved | **PASS** (68 timeline items for INC-045) |
| Three further incidents (INC-047, 048, 049, one polluted by the grouping defect) resolved automatically | **PASS** |

## 8. Frontend

| Item | Result |
|---|---|
| `tsc --noEmit`, ESLint, production build | **PASS** |
| All 14 routes and deep links (`/services/paymentservice`, `/evidence?incident=…&ev=…`) | **PASS** (HTTP 200) |
| Unknown incident via API | 404 as expected. **Finding:** `/services/nope` returns HTTP 200 (the page renders its own not-found state) |
| Visual review at desktop, tablet and phone of the six main areas | **PASS** (no overflow seen) |
| Service health | **Fixed**: now follows incidents still receiving alerts; a recovered service no longer shows Failing. Payment page reads Healthy with an honest reason |
| Playwright UI suites (225 assertions) and route crawl | **NOT RE-RUN**: the scripts lived in a scratchpad wiped by the reboot, and `npm install playwright` was denied by the permission classifier, so no replacement e2e suite was added. Last results before the reboot: 225 passed, 0 failed, all 11 routes clean |

## 9. Defects found and fixed in this round

Pod-failure detection depended on catching a readiness window shorter than the 15 s scrape (now also uses pod age); grouping defects 1 to 3 above; service health coloured by stale incidents;
extreme latency spikes could end before 3 confirmations (fast path, backtested: 0 alerts outside experiment windows over 1 h); memory shifts at 41% to 50% of the limit created incidents
(statistical memory alerts now need 70% of the limit); network latency default 90 s was shorter than detection time (now 120 s); SQLite had no WAL or busy timeout; the worker could die
mid-poll (now graceful); restore script could not be tested safely (now checks the target file); Command Center and Evidence page overflowed by a few pixels on phones.

## 10. Security and reliability

| Area | Finding |
|---|---|
| Authentication | **PASS (optional)**: `TRACE_API_TOKEN` enforced on every `/api/v1` route except `/health`, constant-time compare; the Next.js proxy adds it server-side (token not present in any client asset). Verified on a throw-away stack. **Default is off**. One shared token, no per-user identity or roles |
| CORS | Closed (browser uses the proxy). Verified: no `Access-Control-Allow-Origin` |
| Rate limiting, security headers | **PASS** (mutating requests limited to 120/min per client, default) |
| Input validation | Experiment requests reject unknown fields; target and scenario allow-listed. **PASS** |
| SQL injection | All queries go through the ORM; no raw SQL. No shell execution in the API. **PASS (review)** |
| Kubernetes RBAC | Events collector least-privilege (above). Chaos service account unchanged from Member 1 |
| Secrets | `.env` git-ignored; no secrets in any commit (scanned) |
| Database | WAL + 15 s busy timeout verified live. `scripts/db_backup.sh` and `scripts/db_restore.sh`: **PASS** (restore of 49 incidents, 153 alerts, 2,487 evidence rows, integrity ok; tampered backup refused; in-use database refused) |
| Migrations | **None**: schema is created on startup. This round added no columns |
| Graceful shutdown | Worker finishes its poll on SIGTERM. API relies on uvicorn |
| Docker | `backend/Dockerfile` and `frontend/Dockerfile` built and smoke-tested (backend non-root, health check passes; frontend serves the UI; frontend image 1.4 GB). Container-to-host API reachability needs the API bound to a reachable address |
| Telemetry outage behaviour | Health reports SAMPLED/ERROR honestly; evidence retrieval records ERROR rather than empty |
| Known noise | Statistical memory alerts above 70% of the limit still follow pod replacement for services that normally run high (adservice, cartservice) |

### Demo versus production

* **Local demo: ready.** Start, stop, backup, restore, rollback and failure modes are documented in `docs/DEPLOYMENT.md` and were exercised.
* **Production: not ready.** Single shared token with no roles, no TLS, SQLite and no migrations, one instance of each component (no high availability), in-memory traces,
  fault injection that must stay disabled outside demos, no load or soak testing of the API itself, and no e2e suite in the repository.

## 11. Test results

| Suite | Result |
|---|---|
| Backend pytest | **PASS**: 217 passed (detection incl. fast path and memory floor, grouping, recovery, evidence, security, route registration, telemetry, chaos, investigation interfaces) |
| `tsc`, ESLint, `next build` | **PASS** |
| Live API checks (health, telemetry, topology, evidence, recovery, lifecycle preview) | **PASS** |
| 34 live fault experiments | **PASS** |
| Playwright UI suite and crawl | **NOT RE-RUN** (see section 8) |

## 12. Commits (all pushed to `origin/main`, author `suprithdotenv`)

`afa754e`, `f5cecbb`, `9e71263`, `5cb7a20`, `f200ac8`, `cdc0fdc`, `eb196d4`, `5e24c57`, `37e6bde`, `a35c855` (earlier round);
`446d535` pod-age detection, `c814f6f` grouping and recovery cutoff, `ee8879f` security, `4e1bb8f` reliability and deployment,
`3be2232` health and fast path, `60fadd8` own-incident grouping, `52b21ef` restore script, `38508a9` memory floor, `fcb5d75` propagation-aware grouping,
`f407bc8` docs, and the commit containing this report.

## 13. Remaining blockers and open items

1. **Browser e2e suite** cannot be re-created until installing Playwright is allowed; until then UI regressions are checked only by type checks, route status codes and screenshots.
2. **Jaeger durability**: traces are lost on restart; disk-backed storage not adopted or soaked.
3. **Alert re-fire during automatic verification** is unit-tested but not staged live.
4. **Production hardening** items in section 10 (roles, TLS, database, HA).
5. Untracked and intentionally not committed: `images/` (design mockups), `telemetry-diagnose.txt` (diagnostic snapshot), `tests/member2-telemetry-v2.tar.gz` (duplicate of committed code), `docs/telemetry/jaeger-badger-storage.patch`.
6. About 35 historical incidents from before the recovery cutoff remain open; the cleanup (R11) was not executed.
7. **OUT OF SCOPE / NOT VERIFIED:** Gemini investigation and live claim verification.
