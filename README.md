# ORBIT — Evidence-grounded cloud incident investigation

**CodeRed'26 · Niveus PS-02.** ORBIT watches a running microservice system, turns anomalies into incidents, gathers
bounded and redacted evidence from metrics, logs, traces and Kubernetes events, and lets an AI model propose root causes
that are then checked against that evidence. An engineer makes the decisions. ORBIT never changes the cluster to "fix" anything.

The demo system is Google's Online Boutique (12 services) on a local `kind` cluster named `trace`.

---

## Contents

1. [What ORBIT does](#what-orbit-does)
2. [Current status](#current-status)
3. [Architecture](#architecture)
4. [Repository layout](#repository-layout)
5. [Getting started](#getting-started)
6. [Configuration](#configuration)
7. [How it works](#how-it-works)
8. [API overview](#api-overview)
9. [The web UI](#the-web-ui)
10. [Fault injection (Admin Control Center)](#fault-injection-admin-control-center)
11. [Safety properties](#safety-properties)
12. [Testing](#testing)
13. [Known limitations](#known-limitations)
14. [Documentation index](#documentation-index)

---

## What ORBIT does

| Stage | What happens |
|---|---|
| **Observe** | OpenTelemetry, Prometheus, Loki, Jaeger and kube-state-metrics collect metrics, logs, traces and pod state. |
| **Detect** | A worker polls Prometheus every 30 s. Statistical detection (MAD + EWMA, three consecutive checks) and a few critical rules raise anomaly events. |
| **Group** | The incident manager merges alerts into one incident only when services are directly linked in the call graph and the alerts are close in time. |
| **Gather evidence** | For each incident ORBIT collects metrics, logs, traces and cluster events for every affected service. Each record gets a stable ID such as `EV-007`. |
| **Investigate** | An AI model (Gemini, optional) can run up to three rounds, asking for more evidence through a validated request vocabulary. |
| **Verify** | Every claim the model makes is checked against the stored evidence. Invented IDs, misquotes and unsupported causal claims are flagged. |
| **Decide** | The engineer confirms, corrects or rejects a hypothesis and approves a remediation. ORBIT records the decision and **does not execute it**. |
| **Recover** | Recovery is verified from live telemetry, never assumed. |

## Current status

Status is stated plainly. "Verified" means checked against the running cluster; anything else is labelled.

| Area | State |
|---|---|
| Observability stack (OTel Collector, Prometheus, Loki, Jaeger, kube-state-metrics, Kubernetes events collector) | Deployed on the kind cluster |
| Detection with low-volume protection and rollout-health rule | Implemented and unit-tested; backtested on real Prometheus history |
| Incident grouping, incremental evidence, investigation retry | Implemented and tested |
| Automatic recovery lifecycle | Implemented and tested, **off by default**; not yet exercised on a live recovery |
| Evidence page with stable, copyable evidence IDs | Implemented; browser-verified at desktop, tablet and phone sizes |
| Command Center, service detail pages | Implemented; browser-verified |
| Admin Control Center (five fault scenarios, rollback, recovery check) | Implemented; the end-to-end re-run after the latest changes is tracked in `docs/verification/END_TO_END_INTEGRATION_REPORT.md` |
| Gemini investigation loop and live claim verification | Implemented and protocol-tested with a **mocked transport**; **never run against a real model** (no key configured) |
| Evaluation against a one-shot baseline | **Not run** |

The authoritative, dated results (PASS / FAIL / NOT VERIFIED) are in
[`docs/verification/END_TO_END_INTEGRATION_REPORT.md`](docs/verification/END_TO_END_INTEGRATION_REPORT.md).

## Architecture

```
Online Boutique ──OTLP──▶ OTel Collector ──▶ Jaeger (traces)
                                         └─▶ span metrics ─▶ Prometheus
pod logs ──▶ OTel log agent (redaction) ──▶ Loki
Kubernetes events ──▶ OTel events collector ──▶ Loki   {service_name="k8s-events"}
kube-state-metrics, cAdvisor ──▶ Prometheus
                         │
         read-only kubectl proxy :8001  (GET only)
                         │
 worker (30 s) ──▶ detection ──▶ POST /incidents/events ──▶ FastAPI + SQLite ──▶ evidence engine
                                                                  │                    │
                                       lifecycle sweep ◀──────────┤                    ▼
                                                                  │        [Gemini, up to 3 rounds] ──▶ claim verifier
                                                                  ▼
                                                           Next.js UI :3000
                      engineer decision ──▶ approved fix (run by the engineer) ──▶ recovery verified from telemetry
```

Ports: API `8000`, read-only cluster proxy `8001`, fault-injection proxy `8002`, web UI `3000`.

## Repository layout

```
backend/               FastAPI service, worker and tests
  app/api/v1/            routes (incidents, phase 2 investigation/evidence/recovery, admin, telemetry)
  app/services/          detection, incident_manager, evidence, adapters, investigation, gemini,
                         verification, recovery, redaction, safety, chaos, topology, overview
  app/telemetry/         telemetry health checks and Kubernetes event history
  app/worker.py          30 s monitoring loop
  tests/                 pytest suite (throw-away database, unreachable telemetry sources)
frontend/              Next.js 16 / React 19 / Tailwind 4 web UI
infra/
  observability/         Kubernetes manifests: Jaeger, Prometheus, Loki, collectors, events collector
  chaos/                 least-privilege RBAC for fault injection
  backup/                pre-change snapshot of the Online Boutique manifests
config/                topology.yaml (call graph) and telemetry.yaml
evaluation/            fault scenarios and live experiment scripts
docs/                  admin guide, telemetry notes, verification reports
microservices-demo/    Online Boutique (unmodified upstream)
scripts/               run_all.sh / stop_all.sh
```

## Getting started

### Prerequisites

`kind`, `kubectl`, Docker, Python 3.11 or newer, Node 20 or newer. A kind cluster named `trace` with Online Boutique deployed.

### 1. Observability stack (one time)

Apply the manifests in numeric order. Details, resource budget and rollback are in [`infra/README.md`](infra/README.md).

```bash
kubectl apply -f infra/observability/00-namespace.yaml
# then 10-jaeger, 20-prometheus, 30-kube-state-metrics, 40-loki, 50-otel-gateway, 60-otel-logs, 70-otel-k8s-events
infra/observability/90-enable-tracing.sh        # optional: enable tracing in 7 services
kubectl apply -f infra/chaos/rbac.yaml          # optional: only if you will use fault injection
```

### 2. Backend and frontend

```bash
(cd backend  && python -m venv .venv && .venv/bin/pip install -e '.[dev]')
(cd frontend && npm install && npm run build)
cp .env.example .env
```

### 3. Run

```bash
scripts/run_all.sh      # proxies, API, worker and web UI; logs in .run/
scripts/stop_all.sh
```

Open <http://127.0.0.1:3000> · API docs <http://127.0.0.1:8000/docs>

To restart a single piece by hand (for example after a backend change), start only that process:

```bash
cd backend && .venv/bin/uvicorn app.main:app --host 127.0.0.1 --port 8000
cd backend && .venv/bin/python -m app.worker
cd frontend && npm run start -- --hostname 127.0.0.1 --port 3000
```

## Configuration

All settings are environment variables prefixed `TRACE_`, read from `.env` (git-ignored). `.env.example` lists the names only.

| Variable | Purpose | Default |
|---|---|---|
| `TRACE_GEMINI_API_KEY`, `TRACE_GEMINI_MODEL` | Enable the AI investigation. Without both, investigations are recorded as `ai_unavailable` and no hypotheses are invented. | unset |
| `TRACE_CHAOS_ENABLED` | Allow fault injection from the Admin Control Center. | `false` |
| `TRACE_PROMETHEUS_URL`, `TRACE_LOKI_URL`, `TRACE_JAEGER_URL` | Override source URLs (default: through the read-only proxy). | proxy paths |
| `TRACE_KUBERNETES_ENABLED`, `TRACE_KUBERNETES_URL`, `TRACE_KUBERNETES_NAMESPACE` | Kubernetes events/rollout evidence. | enabled, `default` |
| `TRACE_GROUPING_WINDOW_S`, `TRACE_GROUPING_MAX_AGE_S` | How long an incident keeps absorbing related alerts. | 180 s, 1800 s |
| `TRACE_AUTO_COLLECT_EVIDENCE`, `TRACE_EVIDENCE_MIN_INTERVAL_S` | Collect evidence automatically when an incident opens or grows. | on, 45 s |
| `TRACE_AUTO_RECOVERY_ENABLED` | Let quiet incidents start recovery verification on their own. | **`false`** |
| `TRACE_AUTO_RECOVERY_QUIET_S`, `TRACE_RECOVERY_REQUIRED_CHECKS` | Quiet time before verification starts, and consecutive healthy checks needed. | 300 s, 5 |
| `TRACE_API_TOKEN` | Require `Authorization: Bearer <token>` on every `/api/v1` route except `/health`. Set the same variable for the web server so its proxy adds it server-side. | unset (open, loopback demo only) |
| `TRACE_RATE_LIMIT_PER_MIN` | Per-client limit on mutating requests. | 120 |
| `TRACE_AUTO_RECOVERY_SINCE` | Only incidents first detected after this ISO time are handled by automatic recovery. | unset |
| `TRACE_HEALTH_FRESH_WINDOW_S` | An open incident colours its services on the map only while it received an alert within this many seconds. | 150 |
| `TRACE_TELEMETRY_FILE` | Optional telemetry source description file. | unset |

## How it works

### Detection

* **Statistical:** MAD + EWMA on error rate, p95 latency, CPU and memory, firing after three consecutive abnormal checks.
* **Critical rules:** fire immediately. The error-rate rule needs at least 20 % errors, 0.05 requests/s **and** at least three failed calls in the last minute, so one or two failures at low traffic do not raise an incident.
* **Rollout health:** a pod that failed readiness in the last two minutes raises a **medium**-severity `rollout_not_ready` alert. This catches bad configuration changes, which otherwise leave no user-visible errors because the old pod keeps serving.

### Incident grouping

An alert joins an existing incident only if the incident is still active, was updated within the grouping window, and the alerting service is the incident's service or a **direct** caller or callee of one of its services. The same alert never creates a duplicate. Unrelated faults stay separate incidents.

### Evidence

* Sources: Prometheus (metrics), Loki (logs), Jaeger (traces), Kubernetes (events, rollouts, pod state).
* Each retrieval has an explicit state: `OK`, `EMPTY`, `ERROR` or `SAMPLED`. A failed source is never reported as "nothing found".
* IDs are `EV-001`, `EV-002`, … per incident, and are **the same strings** the investigation agent and claim verifier cite.
* Collection is incremental: existing IDs never change, duplicates (same source and source record) are stored once, and new records get the next number.
* Everything is redacted before it is stored. Payment-card data never reaches evidence or the model.
* Alerts, the incident opening and engineer decisions appear on the timeline but are context, not evidence, so they have no evidence ID.

### Investigation and claim verification

Up to three rounds, with a token budget and a validated request vocabulary. Each claim is checked for: cited IDs exist, quote appears in the record, service and time match, and (for causal claims) whether the evidence supports the cause. A causal claim is **never marked VERIFIED from records alone**; the best outcome is a supported hypothesis. An `ai_unavailable` round does not lock the incident: it can be retried and the earlier round stays in the history.

### Recovery

An engineer can start recovery verification after applying a fix (three consecutive healthy checks). The optional automatic lifecycle (off by default) starts verification for incidents that have been quiet, requires five consecutive healthy checks, cancels if the alert fires again, and **never resolves** incidents that are `investigating` or `awaiting_review`. `GET /api/v1/incidents/lifecycle/preview` shows what it would do without changing anything.

## API overview

Interactive docs at `/docs`. Main groups, all under `/api/v1`:

| Group | Examples |
|---|---|
| Incidents | `GET /incidents`, `GET /incidents/{id}`, `POST /incidents/events` (worker) |
| Evidence | `GET /incidents/{id}/evidence`, `GET /incidents/{id}/timeline`, `POST /incidents/{id}/evidence/refresh` |
| Investigation | `POST /incidents/{id}/investigate` (one round), `GET /incidents/{id}/investigation`, `GET`/`POST /incidents/{id}/investigation/follow-up` (fetch what Gemini asked for, or retry its answer), `POST .../investigation/hold` (defer, stop, resume) |
| Incident handling | `POST /incidents/{id}/acknowledge`, `/assign`, `/resolve` (written reason required), `/reopen`; all audited |
| Decisions and response | `/incidents/{id}/decisions`, `/incidents/{id}/remediations`, `POST .../remediations/{rid}/decision` (`approve`, `reject`, `defer`, `more_evidence`). Approval never runs anything: the engineer applies the change and ORBIT verifies recovery |
| Recovery | `/incidents/{id}/recovery`, `/recovery/start`, `/recovery/check`, `/incidents/lifecycle/preview`, `/incidents/lifecycle/sweep` |
| Telemetry | five read-only endpoints for source health and Kubernetes event history |
| Admin | `/admin/status`, `/admin/scenarios`, `/admin/experiments`, `/admin/audit` |

## The web UI

| Page | Purpose |
|---|---|
| Command Center | System status, layered incident map, the active incident and its handling steps |
| Incidents / incident detail | Summary, Evidence, Investigation and Response tabs |
| Evidence | Every record with its evidence ID (copy button), source, type, service, time, content and collection status; search by text or ID; `?ev=EV-007` deep links; stale-evidence banner with an incremental refresh |
| Services / service detail | Health, dependencies and current signals per service. Health follows incidents that are still receiving alerts, so a recovered service is not shown as failing just because its incident has not been closed |
| Investigations, Monitoring | Cross-incident views and source health |
| Admin | Fault injection, rollback and recovery verification |
| Architecture, Evaluations, Settings | System description, measured results (shown only when they exist), configuration |

## Fault injection (Admin Control Center)

Five predefined, reversible scenarios on ten approved services: pod failure, CPU limit throttling, memory limit, network latency and configuration failure.
One experiment at a time, typed confirmation of the target, automatic deadline and rollback, and a recovery check afterwards. Disabled unless `TRACE_CHAOS_ENABLED=true`.
Writes go through a separate least-privilege proxy and service account (`infra/chaos/rbac.yaml`). See [`docs/ADMIN_CONTROL_CENTER.md`](docs/ADMIN_CONTROL_CENTER.md).

## Safety properties

* **Read-only by default.** Evidence adapters issue GET requests only, and the read proxy rejects anything else.
* **No remediation execution.** Approval records the engineer's decision. Remediation commands pass an allow-list gate (`scale`, `rollout restart/undo`, `set resources/env` on one topology deployment in `default`) and are shown, not run.
* **Fault injection is opt-in, bounded and audited.**
* **Payment data.** Redaction runs in the collector before Loki and again in the backend. Known limit: raw logs still exist in the kind node's `/var/log/pods`, outside Loki and ORBIT.
* **Events collector RBAC** is a namespaced Role: `get/list/watch` on `events` in `default` only.
* **No fabricated success.** Without an AI key an investigation is "unavailable" with no hypotheses.
* **Secrets** live only in `.env`, which is git-ignored.
* **Optional API authentication and rate limiting**, security headers, and no CORS (the browser only talks to the web server, which proxies `/api/v1`). Authentication is a single shared token, not per-user identity.
* **Database** is SQLite in WAL mode with a busy timeout; `scripts/db_backup.sh` / `scripts/db_restore.sh` back up and restore it safely.

## Testing

```bash
cd backend && .venv/bin/python -m pytest -q          # about 390 tests; temp database, no live telemetry
cd frontend && node_modules/.bin/tsc --noEmit        # TypeScript
cd frontend && node_modules/.bin/eslint .            # lint
cd frontend && npm run build                         # production build
```

Backend tests cover detection rules, incident grouping, evidence ID stability and deduplication, investigation retry, the recovery lifecycle, route registration, redaction, the safety gate, claim verification, telemetry and fault-injection logic.

## Known limitations

* **Live Gemini** has run round-one investigations (live provider verified). Live Gemini has not yet asked for follow-up evidence, so the follow-up rounds are verified with a mocked transport and mocked browser responses only.
* Schema changes are Alembic migrations (`backend/migrations`, head `0002`), applied at startup by `app/db/session.py`; `GET /api/v1/ready` reports the schema version. The database is SQLite.
* `POST /api/v1/incidents/{id}/investigation/messages` (engineer context or a question that starts a real Gemini round); remediation decision `applied` is an engineer attestation, never an action ORBIT takes.
* Remediation execution is OFF by default (`TRACE_EXECUTION_ENABLED=true` turns it on). When on, an engineer-approved `scale`, `rollout restart`, `set env` or `set resources` can be applied as a separate explicit step (`POST /incidents/{id}/remediations/{rid}/execute`) through the least-privilege chaos write proxy; it is bound to the approved recommendation, preflighted, logged, and rollback-able except restarts. `rollout undo` is never executed by ORBIT. Execution never marks recovery; telemetry does. Resolving an incident is always an engineer action.
* `scripts/insufficient_demo.sh up|down` runs an isolated simulated scenario (synthetic evidence, real Gemini) on :8030/:3001; it never touches live monitoring.
* Only 7 of the 10 application services emit traces; the Node.js services drop trace context, so some dependency edges are inferred rather than observed.
* Span-derived metrics do not exist for cart, shipping and ad services; they show "no data", never zero.
* Prometheus keeps 2 h, Loki 6 h, and Jaeger is in memory only (capped at 4000 traces), so history is lost on restart.
* Network-latency injection needs outbound internet once to install `tc` in a throw-away container. CPU "stress" is limit throttling, not a load generator.
* A configuration failure shows up as a failed rollout and a not-ready pod, not as user-visible errors, because Kubernetes keeps the old pod serving.
* Historical incidents from earlier experiments are still open (a stale-incident cleanup has not been run). They no longer colour the service map once they stop receiving alerts.
* Pod failure is detected from either a readiness failure or a pod younger than two minutes, because a replacement pod can become Ready between two 15 s scrapes.

## Documentation index

* [`docs/HOSTED_DEPLOYMENT.md`](docs/HOSTED_DEPLOYMENT.md): free hosting (Render API, Vercel UI, Supabase PostgreSQL): what runs without the cluster, steps, limits
* [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md): start/stop, configuration, backup and restore, rollback, Docker, demo vs production readiness
* [`docs/verification/END_TO_END_INTEGRATION_REPORT.md`](docs/verification/END_TO_END_INTEGRATION_REPORT.md): integration audit, results, remaining issues
* [`docs/verification/FRONTEND_REDESIGN.md`](docs/verification/FRONTEND_REDESIGN.md): UI redesign notes and screenshots
* [`docs/ADMIN_CONTROL_CENTER.md`](docs/ADMIN_CONTROL_CENTER.md): fault injection guide
* [`infra/README.md`](infra/README.md): observability stack, budget, backup and rollback
* [`infra/chaos/README.md`](infra/chaos/README.md): fault-injection RBAC
* [`evaluation/FAULT_SCENARIOS.md`](evaluation/FAULT_SCENARIOS.md): the fault scenarios
* [`docs/telemetry/`](docs/telemetry/): telemetry design notes

## Troubleshooting

| Symptom | Cause and fix |
|---|---|
| A source shows "Logs: no matching records" | Loki answered but returned nothing for that service and window. This is not an outage. "Source unavailable" or "Query failed" means Loki could not be reached or rejected the query; check `kubectl -n observability get pods` and the read-only proxy (`infra/run-proxy.sh`). |
| "AI unavailable" | `TRACE_GEMINI_API_KEY` or `TRACE_GEMINI_MODEL` is not set in the backend `.env`. The key lives only in the backend and is never sent to the browser. Keep it in `.env` (git-ignored; a bare file named `env` is ignored too). |
| Follow-up says "Gemini did not answer" | The evidence was fetched and kept; use Retry. It does not query the sources again. |
| Web page shows old data after a change | Rebuild and restart the Next.js server (`npm run build && npm run start`); production mode does not hot-reload. |
| Detection is slow | Alert rules are in `infra/observability/20-prometheus.yaml`; apply with `infra/observability/apply-alert-rules.sh`. |
