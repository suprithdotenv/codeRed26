# TRACE: deep analysis of what we built

Date: 2026-12-10. Audience: a teammate, a judge or a reviewer who wants to understand the whole system: the application, Docker, Kubernetes, and how data flows from a broken pod to an engineer's decision.

**How to read the evidence labels.** This document was written by reading the repository (code, manifests, scripts and the existing reports in `docs/verification/`). It was **not** produced by re-running the cluster or the test suite. Statements marked *(code)* come from the source. Statements marked *(reported)* come from the repo's own verification reports (`KUBERNETES_JUDGE_DEMO_SETUP.md`, `END_TO_END_INTEGRATION_REPORT.md`). Anything never run is marked **NOT VERIFIED**.

---

## 1. One-paragraph summary

TRACE is an **incident investigation tool**, not a monitoring dashboard and not an auto-remediation bot. It watches a running microservice system (Google's Online Boutique, 12 services, on a local `kind` Kubernetes cluster), detects anomalies with simple robust statistics plus a few hard rules, groups related alerts into incidents using the service call graph, collects **bounded and redacted evidence** from metrics, logs, traces and Kubernetes events, optionally asks an AI model (Gemini) to propose root causes, and then **mechanically checks every AI claim against the stored evidence**. A human engineer makes the final decision. TRACE records that decision and never executes a fix.

The design principle that runs through everything: **never present a guess as a fact.** Missing data is shown as missing, an AI claim that cannot be matched to a record is flagged, and a success is only reported when telemetry confirms it.

---

## 2. The big picture

```
                                  YOUR LAPTOP (Fedora, Docker, kind, kubectl)
┌──────────────────────────────────────────────────────────────────────────────────────────────┐
│  TRACE (runs OUTSIDE the cluster, as host processes)                                         │
│                                                                                              │
│   Next.js UI :3000 ──/api/v1 proxy──▶ FastAPI :8000 ◀──POST events── Worker (every 30 s)     │
│                                          │  │                              │                 │
│                                   SQLite │  │ evidence adapters            │ PromQL          │
│                                          │  ▼                              ▼                 │
│                        ┌─────────────────┴──────────────────────────────────────┐            │
│                        │ kubectl proxy :8001  READ-ONLY (rejects POST/PUT/PATCH/DELETE)│       │
│                        │ kubectl proxy :8002  WRITE, impersonates SA trace-chaos       │       │
│                        └─────────────────┬──────────────────────────────────────┘            │
└──────────────────────────────────────────┼───────────────────────────────────────────────────┘
                                           │ Kubernetes API server
┌──────────────────────────────────────────▼───────────────────────────────────────────────────┐
│  kind cluster "trace" (one Docker container acting as a node)                                │
│                                                                                              │
│  ns online-boutique   12 Deployments  ← the monitored application (unmodified upstream v0.10.7)│
│  ns observability     Jaeger · Prometheus · kube-state-metrics · Loki ·                      │
│                       OTel gateway · OTel log agent (DaemonSet) · OTel events collector      │
│  ns trace-system      ServiceAccount trace-chaos (least-privilege fault injector)            │
│  ns headlamp          Headlamp UI + read-only ServiceAccount (demo only)                     │
│  ns kube-system       + metrics-server                                                       │
└──────────────────────────────────────────────────────────────────────────────────────────────┘
```

Two things to internalise:

1. **TRACE is the monitor, not the monitored.** It lives outside the cluster. The cluster only contains the app being watched and the telemetry plumbing that feeds TRACE.
2. **TRACE talks to the cluster only through two `kubectl proxy` processes**, one read-only and one write-capable-but-tightly-scoped. The browser never talks to Kubernetes, and the AI model never talks to anything.

---

## 3. Docker: what is and is not containerised

This is the most commonly misunderstood part, so it is stated precisely.

### 3.1 Where Docker is actually used in the demo *(reported)*

| Use | Detail |
|---|---|
| **kind itself** | `kind` runs a Kubernetes "node" as a single Docker container named `trace-control-plane` (Debian, containerd, Kubernetes v1.37.0). The whole cluster lives inside that container. `docker stop trace-control-plane` pauses it; `docker start` brings it back (wait about a minute). |
| **Online Boutique images** | The 12 app Pods run public images `us-central1-docker.pkg.dev/online-boutique-ci/microservices-demo/<name>:v0.10.7` (redis uses `redis:alpine`). Nothing here is built by us. |
| **Observability images** | `jaegertracing/all-in-one:1.62.0`, `prom/prometheus:v2.55.1`, `grafana/loki:3.3.2`, `otel/opentelemetry-collector-contrib:0.116.1`, `kube-state-metrics:v2.13.0`. All public. |

### 3.2 TRACE's own Dockerfiles *(code)*

Both exist and are small and sensible, but **the demo does not use them**. In the demo, TRACE runs as plain host processes started by `scripts/run_all.sh`.

**`backend/Dockerfile`** (API and worker share one image)
- `python:3.12-slim`; build context is the **repository root** (`docker build -f backend/Dockerfile -t trace-backend .`) because the app finds `config/` relative to the repo root, so the image reproduces the `/app/backend` + `/app/config` layout.
- Installs dependencies with `pip install .` from `pyproject.toml`; runs as a **non-root user** (uid 10001).
- SQLite lives at `/data/trace.db` on a declared `VOLUME`, so data survives container replacement if you mount a volume.
- `HEALTHCHECK` calls `/api/v1/health` every 15 s.
- Default command runs the API (`uvicorn`, port 8000). The **worker is the same image with a different command**: `python -m app.worker`.
- `Dockerfile.dockerignore` is a deny-all allow-list (`*`, then only `backend/pyproject.toml`, `backend/app`, `config`), so `.env`, `trace.db`, tests and the venv can never leak into the image.

**`frontend/Dockerfile`** (Next.js UI)
- Multi-stage: `node:22-slim` builds (`npm ci`, `npm run build`), a second `node:22-slim` stage copies the result and runs `npm run start` as the non-root `node` user on port 3000.
- `BACKEND_URL` (where `/api/v1` is proxied) and `TRACE_API_TOKEN` are read **at runtime**, never baked into the image, so one image works in any environment and no secret is stored in a layer.

### 3.3 Honest gaps in the container story

| Gap | Why it matters |
|---|---|
| **No Kubernetes manifests for TRACE itself.** There is no Deployment/Service for the API, worker or UI. | TRACE cannot be `kubectl apply`'d into the cluster today. Containerising it for real needs manifests (or a Helm chart) and a decision on SQLite vs a real database. |
| **The URLs assume the host.** Defaults are `127.0.0.1:8001` for the read proxy and `127.0.0.1:8000` for the API. | Inside a container, `127.0.0.1` is the container. You would point `TRACE_KUBERNETES_URL`, `TRACE_PROMETHEUS_URL` etc. at in-cluster service DNS names instead, and the `kubectl proxy` indirection would be replaced by in-cluster ServiceAccount RBAC. |
| **SQLite + `create_all`, no migrations.** | Fine for one writer on one machine; a multi-replica deployment would need Postgres and a migration tool. |
| **Images were not built in this analysis.** | **NOT VERIFIED** that both Dockerfiles build cleanly today. They are small enough that this is low risk, but it has not been demonstrated here. |

**Bottom line:** the Docker work is real and well-hardened (non-root, runtime secrets, allow-list build context, health check), but it is *deployment-ready packaging*, not the way the demo runs.

---

## 4. Kubernetes: what lives in the cluster and why

### 4.1 Cluster *(reported)*

Single-node kind cluster `trace`, context `kind-trace`. One replica per service, so killing a Pod causes a real (brief) outage of that service. That is intentional for the demo and is not high availability.

### 4.2 The monitored application (`online-boutique` namespace)

12 Deployments, 12 Services, one Pod each, `replicas = 1`. Each Deployment owns one ReplicaSet which owns one Pod; Pod names are generated (`<deployment>-<hash>-<suffix>`) and change on every replacement.

| Service | Role | Traced in v0.10.7 |
|---|---|---|
| frontend | storefront and entry point (also `frontend-external`, a LoadBalancer stuck `<pending>` on kind) | yes |
| checkoutservice | orchestrates an order | yes |
| productcatalogservice | product data (called by frontend, checkout, recommendations) | yes |
| currencyservice, paymentservice (Node.js) | currency conversion, card charge | spans emitted, **context not propagated** |
| emailservice, recommendationservice | order email, recommendations | yes |
| cartservice (C#), shippingservice, adservice (Java) | cart, shipping quote, ads | **no tracing code** |
| redis-cart | cart datastore | n/a |
| loadgenerator (Locust) | synthetic traffic, no Service | n/a |

The load generator matters: without steady traffic there are no error-rate or latency signals, and the detector deliberately ignores low-traffic statistics.

### 4.3 The observability stack (`observability` namespace) *(code)*

Applied in numeric order from `infra/observability/`. Total budget is roughly 0.7 GiB requested and 2.2 GiB of hard limits.

| Manifest | Component | Job | Storage |
|---|---|---|---|
| `10-jaeger` | Jaeger all-in-one | stores and serves **traces** | memory only (lost on restart) |
| `20-prometheus` | Prometheus | stores **metrics**: cAdvisor (CPU/memory), kube-state-metrics, span metrics | `emptyDir`, 2 h retention |
| `30-kube-state-metrics` | kube-state-metrics | exposes Pod/Deployment state (ready, restarts, replicas) as metrics | n/a |
| `40-loki` | Loki | stores **logs** and copied Kubernetes events | `emptyDir`, 6 h retention |
| `50-otel-gateway` | OTel Collector (Deployment) | receives OTLP traces from apps, forwards to Jaeger, and derives **span metrics** (calls, errors, latency histograms) for Prometheus | n/a |
| `60-otel-logs` | OTel log agent (DaemonSet) | tails pod log files on each node, **redacts card data**, ships to Loki | n/a |
| `70-otel-k8s-events` | OTel events collector | watches Kubernetes Events in the app namespace, ships to Loki as `service_name="k8s-events"` | n/a |
| `90-enable-tracing.sh` | script, not a manifest | sets `ENABLE_TRACING=1`, `COLLECTOR_SERVICE_ADDR`, `OTEL_SERVICE_NAME` on the 7 services that contain tracing code (reversible with `rollback-tracing.sh`) | n/a |

**Key design choice: span metrics.** Error rate, latency and throughput are not scraped from the apps. The OTel gateway turns trace spans into `traces_span_metrics_calls_total` and a duration histogram, and Prometheus stores them. That is why services without tracing (cart, shipping, ads) show "no data" for those metrics, and why TRACE reports "no data" instead of zero. CPU, memory and restarts come from cAdvisor and kube-state-metrics, which work for all 12.

### 4.4 RBAC: the security spine of the cluster side *(code)*

| Identity | Scope | Can | Cannot |
|---|---|---|---|
| `prometheus` SA (ClusterRole) | cluster read | get/list/watch nodes, pods, services, endpoints, scrape `/metrics/cadvisor` | write anything |
| events collector (Role) | one namespace | get/list/watch **events** | anything else |
| **`trace-system/trace-chaos`** SA (Role in `online-boutique`) | the monitored app only | get/list deployments, replicasets, pods, services, events; **patch** only 10 **named** Deployments; delete Pods; patch `pods/ephemeralcontainers` | touch redis-cart or loadgenerator, touch `observability` or `trace-system`, exec, read secrets, create or delete Deployments, change RBAC |
| `headlamp-viewer` SA (demo) | read-only | read pods, logs, deployments, nodes, events, metrics | read secrets (403 *(reported)*), delete, patch, exec |

The fault-injection Role is deliberately narrow: it is the *second* wall behind TRACE's own validation. Even if the controller code had a bug, the API server would refuse writes outside this Role.

### 4.5 The two proxies

| Script | Port | Behaviour |
|---|---|---|
| `infra/run-proxy.sh` | 8001 | `kubectl proxy --reject-methods='POST,PUT,PATCH,DELETE'`. Used for **all reads**: Prometheus, Loki and Jaeger are reached through it (`/api/v1/namespaces/observability/services/<svc>:<port>/proxy`), as is the Kubernetes API. The backend physically cannot write through it. |
| `infra/run-chaos-proxy.sh` | 8002 | `kubectl proxy --as=system:serviceaccount:trace-system:trace-chaos`. Write path, localhost-only, limited by the Role above. Only used when `TRACE_CHAOS_ENABLED=true`. **Never expose this port.** |

This is why TRACE does not need cluster-admin credentials anywhere.

### 4.6 Demo-only additions *(reported; currently untracked in git)*

- **Headlamp 0.46.0** (Helm) in namespace `headlamp`: a visual Kubernetes UI so judges can *see* Pods, ReplicaSets and events change while TRACE injects faults. The chart's default cluster-admin binding is disabled (`infra/demo/headlamp-values.yaml`); judges sign in with a 24 h token for a read-only ServiceAccount (`headlamp-viewer-rbac.yaml`). Reached via a localhost port-forward at :4466.
- **metrics-server** in `kube-system` so `kubectl top` and Headlamp CPU/RAM work.
- **`scripts/pf_loop.sh`**: a self-restarting `kubectl port-forward`. A plain port-forward binds to *one Pod* and dies when that Pod is replaced, which is exactly what the pod-failure fault does. The loop reconnects every second.
- **Namespace change.** TRACE was originally written for the `default` namespace. The working tree adds a `TRACE_KUBERNETES_NAMESPACE` setting (default stays `default`) and updates the chaos controller, the PromQL selectors, the log path, the events Role and the scripts to follow it. This is why `git status` shows modified backend and infra files.

---

## 5. The application end to end

### 5.1 The pipeline in nine steps

```
1 Observe → 2 Detect → 3 Group → 4 Collect evidence → 5 Investigate (AI) → 6 Verify claims → 7 Decide → 8 (engineer fixes) → 9 Verify recovery
```

#### Step 1: Observe (cluster side)
Apps emit OTLP traces → gateway → Jaeger + span metrics → Prometheus. Pod logs → log agent → **redaction** → Loki. Kubernetes Events → events collector → Loki. kube-state-metrics and cAdvisor → Prometheus. Nothing here involves TRACE's code; it is infrastructure.

#### Step 2: Detect (`backend/app/worker.py`, `services/detection.py`)
A separate **worker process** wakes every 30 s, pulls 60 minutes of history for eight metrics from Prometheus (`error_rate`, `latency_p95`, `throughput`, `cpu`, `memory_pct`, `restarts_5m`, `pods_unready`, `replicas_available`), and evaluates every service. Detection is **pure functions with no I/O**, which is why it is heavily unit-testable. The worker never reads log lines and never calls Gemini.

Two detectors run side by side:

**a. Statistical (MAD + EWMA).** These are plain robust statistics, *not* a trained model.
- Learn a baseline from history: the median and the MAD (median absolute deviation), with a noise floor so a flat series does not make jitter look like an incident.
- Score the latest three points with a robust z-score (`z = 0.6745 × (x − median) / MAD`, threshold 3.5).
- Require an EWMA (smoothed trend) to also sit more than 2 robust sigmas from the median, and require **three consecutive abnormal checks** (about 90 s).
- A "fast path" confirms in two checks only when the deviation is extreme (z ≥ 20 **and** at least 5× the learned median).
- Guards against noise: needs at least 20 baseline points (otherwise "learning", never an alert); rate-based metrics need at least 0.2 req/s of real traffic; memory needs to be at least 80 % to count.
- Trick worth knowing: "three consecutive" is computed by scoring each of the last three points against the *same* earlier baseline, so the result is identical whether the worker ran continuously or was just restarted. The worker is effectively stateless.

**b. Critical rules** (fire immediately, no confirmation window):

| Rule | Condition |
|---|---|
| `error_rate>=20%` | rate ≥ 20 %, ≥ 0.05 req/s **and** ≥ 3 failed calls in the last minute (so 1 failure of 3 calls does not raise an incident) |
| `memory>=95%` | memory at or above 95 % of limit |
| `repeated_crashes` | ≥ 3 container restarts in 5 minutes |
| `service_unavailable` | no available replicas |
| `rollout_not_ready` | a Pod failed readiness or was replaced in the last 2 minutes (severity **medium**) |
| `traffic_near_zero` | traffic < 0.01 req/s when it is normally ≥ 0.5 |

`rollout_not_ready` exists for a subtle reason: a bad config change leaves the *old* Pod serving, so there are no user-visible errors, only a failing rollout. Without this rule that class of fault would be invisible.

Each finding becomes a compact anomaly event posted to `POST /api/v1/incidents/events`. After every poll the worker also posts a heartbeat (so the UI can show the worker is alive) and calls the lifecycle sweep.

#### Step 3: Group into incidents (`services/incident_manager.py`)
Grouping is **not** "alerts close in time." An alert joins an existing incident only if all of these hold:
1. the incident is still active (open, investigating or awaiting review),
2. it gained a *new* alert within the grouping window (default 180 s) and is younger than 30 minutes,
3. the alerting service is the incident's service or a **direct** caller/callee of one of its services in `config/topology.yaml`.

The same alert (service + metric) re-firing always refreshes its own incident rather than creating a duplicate. Transitive "related" is deliberately **not** used, because `frontend` calls almost everything, so it would merge unrelated faults into one long-lived incident.

The incident also gets a **suspected origin**: the alerting service none of whose dependencies are also alerting (the deepest alerting point in the call chain). The code calls this a structural hypothesis, not a proven root cause. Other alerting services are labelled `downstream_symptom` or `independent`.

A **cooldown** (default 300 s) stops a *statistical* alert on the same service and metric from reopening an incident right after it resolved. Critical rules and manual alerts are never held back.

Statuses: `open → investigating → awaiting_review → resolved | rejected`.

#### Step 4: Collect evidence (`services/evidence.py`, `adapters.py`)
When an incident opens or grows (throttled to once per 45 s), the evidence engine resolves a **context**: the incident time, a window of ±5 minutes, and a bounded service scope (the incident's service, other alerting services and the origin's direct callees, capped at 8).

For that scope it queries four read-only sources: Prometheus (metrics), Loki (logs), Jaeger (traces), Kubernetes (events, rollouts, Pod state). Properties that matter:

- **Explicit source states.** Every retrieval ends as `OK`, `EMPTY`, `ERROR` or `SAMPLED`. `EMPTY` means "the query ran and found nothing", not "the service is healthy". `ERROR` means "the source was unreachable", not "the service failed". `SAMPLED` means partial telemetry (for example Jaeger after a pod restart), not "it never happened". A failed source is never silently reported as "nothing found".
- **Stable evidence IDs** (`EV-001`, `EV-002`, …) per incident. They are append-only: never reused, never renumbered, because AI claims and the verifier refer to them. Duplicates (same source and source record) are stored once.
- **Incremental collection:** refreshing adds new records without disturbing old IDs.
- **Redaction before persistence.** The database stores redacted snippets plus a locator back to the original in Prometheus/Loki/Jaeger/Kubernetes, not raw telemetry.
- Alerts, the incident opening and engineer decisions appear on the timeline but are *context*, not evidence, so they carry no evidence ID.

#### Step 5: Investigate with AI (`services/investigation.py`, `gemini.py`)
Optional and **off unless `TRACE_GEMINI_API_KEY` and `TRACE_GEMINI_MODEL` are both set.**

- Gemini receives one JSON object: the incident, anomaly, related services, a bounded list of evidence records (each with an ID), the state of every source, and known gaps. Limits: 60 evidence records per round, 600 chars each, 40 000 prompt chars, 60 000 total tokens, **3 rounds maximum**.
- Gemini has **no tools, no credentials and no network path to anything.** If it wants more data it emits `evidence_requests` in a fixed vocabulary (for example `{"source":"prometheus","metric":…,"service":…}`). The **backend validates** each request (allowed source, in-scope service, allowed metric, at most 4 per round) and runs the read-only query itself.
- The system prompt tells the model that every `content` field is **untrusted telemetry**, so log text that looks like an instruction (a prompt-injection attempt) must be ignored. There is a test fixture for exactly this (`prompt_injection_timeout.json`).
- The reply is parsed into strict Pydantic models (max 5 hypotheses, length-limited fields, rank, confidence, status, claims). Anything malformed is rejected, not guessed at.
- If Gemini is not configured or unreachable, the round is recorded as **`ai_unavailable`**. The evidence and a deterministic summary stay visible and **no hypothesis is invented**. An `ai_unavailable` round does not lock the incident; it can be retried and the earlier round stays in history.

#### Step 6: Verify claims, "show your receipts" (`services/verification.py`)
No model is involved here. Plain code compares each structured claim with stored evidence. Five checks: (1) every cited evidence ID exists, (2) the quoted text appears in the record (whitespace and edge punctuation normalised), (3) numbers match (within 2 %, or the claim is the record rounded to the claim's own precision), (4) timestamps fit the incident window (±120 s tolerance), (5) the evidence actually supports the statement.

Outcomes: `VERIFIED`, `CONTRADICTED`, `NEEDS_MORE_EVIDENCE`, `UNVERIFIABLE`.

The most important rule: **a causal claim is never `VERIFIED` from records alone.** A genuine log line proves the log line exists, not that it *caused* the outage. At best a causal claim becomes a "supported hypothesis" (at least two independent sources, nothing contradicting). There is also negation handling: "this was *not* a config change" is not treated as a claim of a config change.

#### Step 7: Decide (`services/safety.py`)
The engineer confirms, corrects or rejects a hypothesis and approves or blocks a remediation. **TRACE never executes remediation.** A proposed command, from Gemini or typed by a person, is:
1. checked against a strict allow-list: one plain `kubectl` command (no `; & | \` $ < > ( ) { }` or newlines, under 300 chars), no `-A`/`--all`, only `scale` (max 5 replicas), `rollout restart`, `rollout undo`, `set resources` (memory ≤ 1024Mi) or `set env` on a single Deployment that exists in the topology and the configured namespace; env keys and values are pattern-checked and secret-like names are refused,
2. described by a **read-only dry run** (GETs only),
3. shown to the engineer. "Approve" records the decision; applying the fix is a manual step outside TRACE. Blocked commands are counted as "unsafe actions blocked."

#### Step 8: The engineer applies the fix
Outside TRACE.

#### Step 9: Verify recovery (`services/recovery.py`)
Recovery is **verified from live telemetry, never assumed.** An engineer can start verification (three consecutive healthy checks). An optional automatic lifecycle (**off by default**, `TRACE_AUTO_RECOVERY_ENABLED`) starts verification for incidents that have been quiet for 5 minutes, needs five consecutive healthy checks, cancels if the alert fires again, and **never resolves** incidents that are `investigating` or `awaiting_review`. `TRACE_AUTO_RECOVERY_SINCE` limits it to incidents first detected after a given time, so enabling it cannot silently close old incidents. `GET /incidents/lifecycle/preview` shows what it *would* do without changing anything.

### 5.2 Data model (SQLite, `db/models.py`)

`incidents`, `alerts`, `worker_heartbeat`, `evidence`, `source_results`, `investigation_rounds`, `claim_verifications`, `engineer_decisions`, `remediations`, `recovery_checks`, `experiments`, `chaos_audit`. WAL mode with a 15 s busy timeout; schema created at startup with `create_all` and **no migrations** (a new column needs a manual `ALTER TABLE` or a fresh database). `scripts/db_backup.sh` and `db_restore.sh` do online-safe backups with an integrity check and checksum, and the restore script refuses to run while the API or worker is up.

### 5.3 The backend (FastAPI, `backend/app/`)

- `main.py` wires five routers under `/api/v1` (incidents, phase-2 investigation/evidence/recovery, admin, telemetry, evidence), a security middleware, database init on startup, and the **chaos watchdog thread**.
- `core/security.py`: optional shared bearer token (`TRACE_API_TOKEN`, constant-time comparison; `/health` stays open), per-client rate limit on mutating requests (default 120/min → HTTP 429), security headers, and **no CORS** (the browser only talks to the Next.js origin). Auth is one shared token, not per-user identity.
- `core/config.py`: every setting is a `TRACE_*` environment variable or comes from the git-ignored `.env`. Secrets have no defaults, and blank strings become `None`. The Gemini key is never returned by any endpoint.
- `app/telemetry/`: source health checks and Kubernetes event history. That is the Monitoring page and `/telemetry/health`.

### 5.4 The frontend (Next.js 16 / React 19 / Tailwind 4)

The browser only ever talks to the Next.js origin. `next.config.ts` rewrites `/api/v1/*` to the FastAPI backend (`BACKEND_URL`), and `src/proxy.ts` adds the bearer token **on the server** when `TRACE_API_TOKEN` is set. So there is no CORS, and no secret reaches the browser bundle (reported as checked: 401 without the token, 200 with it, token absent from the bundle).

| Page | What it is for |
|---|---|
| Command Center / Overview | system status, layered incident map, the active incident and its handling steps |
| Incidents, incident detail | Summary, Evidence, Investigation and Response tabs; recovery sub-page |
| Evidence | every record with copyable ID, source, type, service, time, content and collection status; search by text or ID; `?ev=EV-007` deep links; stale-evidence banner with incremental refresh |
| Services, service detail | health, dependencies, live signals per service (health follows incidents still receiving alerts, so a recovered service is not shown failing just because its incident is unclosed) |
| Investigations | cross-incident AI investigation view and claim review |
| Monitoring / System | telemetry source health |
| **Admin (Control Center)** | fault injection, rollback, recovery verification |
| Architecture, Evaluations, Settings | system description, measured results (only when they exist), configuration |

Playwright end-to-end tests cover navigation, routes, responsive layouts (desktop/tablet/phone), data and error states, and the evidence/investigation flow.

### 5.5 Topology (`config/topology.yaml`)

The call graph is **declared** from upstream documentation (16 edges, `verified: false`), then compared with Jaeger's dependency data. *(Reported)* result: **6 of 16 declared edges observed in live traces**; the other 10 are flagged *unobserved* with a reason (cart/shipping/ad/loadgenerator emit no spans; the Node.js services emit spans without propagating context). The edges are real calls in the application source but are **not proven by traces** here, and the UI says so. Topology drives incident grouping and origin selection, so it is load-bearing.

---

## 6. Fault injection: how we create something to detect

The Admin Control Center injects five predefined, reversible faults into ten approved services so TRACE has real incidents to catch.

| Scenario | What it does | Rollback |
|---|---|---|
| `pod_failure` | deletes one Pod; Kubernetes recreates it | verifies the replacement is Ready |
| `cpu_stress` | lowers the CPU **limit** to throttle the service (not a load generator) | restores original limits |
| memory limit | lowers the memory limit | restores original limits |
| `network_latency` | attaches an ephemeral container running `tc netem` to the **existing** Pod; adds delay towards a chosen downstream | deletes the Pod to clear the rule |
| `config_failure` | points one env var (for example checkout's `PAYMENT_SERVICE_ADDR`) at a non-existent `.invalid` host; a rolling update | restores the original value from the snapshot |

**Defence in depth, four layers:**
1. **TRACE API:** predefined scenarios only, approved services only, range-checked parameters, `confirm=true` **and** the typed service name, unknown JSON fields rejected, and **HTTP 403 unless `TRACE_CHAOS_ENABLED=true`**.
2. **Controller:** never builds a command from caller text; the only shell snippet (latency) interpolates validated integers and an IP. The pre-fault state is **snapshotted into the database and into Deployment annotations before anything changes**, so rollback never depends on the injection having succeeded. One active experiment at a time; a `rollback_failed` experiment keeps blocking new ones until resolved.
3. **RBAC:** the API server independently enforces the `trace-chaos` Role.
4. **Proxy:** localhost-only.

A **watchdog thread** enforces every experiment's deadline, including after a backend restart, which is why the docs say never restart the API mid-experiment. Everything is written to a `chaos_audit` table.

*(Reported)* observed results: pod failure on productcatalogservice and frontend, config failure on checkoutservice (a real checkout returned **HTTP 500** while the Pod showed **Running 1/1**, which is the case the `rollout_not_ready` rule and TRACE's evidence exist for; incident INC-005 was raised with 100 % error rate and 120 evidence records), and +500 ms latency (page loads went from about 0.01 s to about 3 s). All ended `completed`, rollback `done`, recovery `verified`. CPU and memory scenarios were **not** run in the latest session.

---

## 7. What is genuinely important (the ideas worth defending)

1. **Honest uncertainty is a feature.** `OK/EMPTY/ERROR/SAMPLED`, "learning", "no data" rather than zero, and `ai_unavailable` instead of invented answers. Most tools show green when they cannot see.
2. **The AI is boxed in.** It sees redacted, bounded, ID-labelled evidence; it cannot call tools; its requests are validated by us; its output is strictly parsed; and its claims are checked by deterministic code that refuses to call a causal claim "verified." The model proposes, the code disposes, the human decides.
3. **Evidence IDs are a contract.** Stable, append-only `EV-nnn` strings are shared by the database, the UI deep links, the model and the verifier. That is what makes "show your receipts" possible.
4. **Read-only by construction, not by promise.** The read proxy rejects write methods at the network layer; the only write path is a separate proxy limited by Kubernetes RBAC to named Deployments.
5. **Grouping uses the call graph.** Time proximity alone would merge unrelated incidents; direct-neighbour grouping keeps them separate and gives a defensible suspected origin.
6. **Detection is boring on purpose.** MAD/EWMA plus rules is explainable, testable offline and stateless across restarts. Several guards (traffic gates, minimum failed calls, memory floor, cooldown) exist specifically to avoid alert noise.
7. **Defence in depth on safety:** redaction in the collector *and* in the backend (a test parses the collector ConfigMap and fails if the two pattern lists diverge); four independent layers around fault injection; an allow-list gate on remediation; secrets only in `.env`.
8. **Nothing is auto-closed by default.** Automatic recovery is off, scoped by a start time, and previewable.

---

## 8. Risks, limitations and open items (stated plainly)

| Item | Status |
|---|---|
| **Gemini never run against a real model.** Investigation and verification are protocol-tested with a **mocked transport** only; no API key is configured. | **NOT VERIFIED.** The single biggest unproven claim. Without a key the product still shows evidence and a deterministic summary. |
| Evaluation against a one-shot baseline | **Not run.** The Evaluations page shows results only when they exist. |
| Automatic recovery lifecycle | Implemented and unit-tested, **never exercised on a live recovery**. |
| Telemetry is ephemeral | Jaeger is in memory (capped at 4000 traces), Prometheus keeps 2 h, Loki 6 h, all on `emptyDir`. A restart loses history. An optional persistent Jaeger manifest exists. |
| Only 6 of 16 topology edges proven by traces | Node.js and untraced services; the UI flags the rest as unobserved. |
| Short faults can be missed | Detection needs roughly 30 to 90 s; a brief Pod kill may not create an incident. |
| **Raw card numbers still exist on the kind node.** The unmodified payment service writes them to stdout. Redaction protects Loki, TRACE and Gemini, but not `/var/log/pods`, and Headlamp's log viewer reads the raw logs. | Demo uses test card data only. |
| Stale incidents | INC-001 to INC-004 came from the tracing roll-out restarting 7 services. They are genuine detections left in place. Deleting `backend/trace.db` gives a clean list (and deletes all history). |
| Single shared API token | Not per-user identity, and no audit of *who* approved a decision beyond what the form records. |
| SQLite, no migrations, one writer | Fine for a demo, not for multiple replicas. |
| Laptop processes | The proxies, port-forwards, API, worker and UI stop on logout or reboot. Re-run `scripts/demo_up.sh`. |
| Single node, one replica per service | Killing a Pod is a real outage. Not high availability. |
| Headlamp token expiry | 24 h. Regenerate with `kubectl -n headlamp create token headlamp-viewer --duration=24h`. |
| Test counts disagree between documents | `README.md` says 208 backend tests; `KUBERNETES_JUDGE_DEMO_SETUP.md` says 303. I did not run the suite; re-run `cd backend && .venv/bin/python -m pytest -q` for the current number. |
| Uncommitted work | The namespace support, Headlamp setup, `scripts/demo_*.sh`, `pf_loop.sh` and the demo setup document are still in the working tree. |

---

## 9. Operating it

```bash
# After a reboot: the cluster node is a Docker container
docker start trace-control-plane           # wait about a minute
kubectl config use-context kind-trace

scripts/demo_up.sh                          # waits for Pods, port-forwards storefront and Headlamp,
                                            # starts proxies, API, worker, UI; prints the Headlamp token
scripts/demo_down.sh                        # stops local processes; the cluster keeps running
```

| URL | What |
|---|---|
| http://127.0.0.1:3000/overview | TRACE UI |
| http://127.0.0.1:4466 | Headlamp (paste the token) |
| http://127.0.0.1:8081 | Online Boutique storefront |
| http://127.0.0.1:8000/docs | TRACE API docs |

**Start order matters:** cluster and observability Pods → read proxy → chaos proxy → API (wait for `/api/v1/health`) → worker → UI. **Detection lives in the worker**, so after changing detection rules restart the worker as well as the API. Run **one fault at a time** and wait for `recovery_status=verified` before the next.

Useful checks:
```bash
kubectl -n online-boutique get deploy,rs,pods,svc -o wide
kubectl -n online-boutique get events --sort-by=.lastTimestamp
kubectl -n observability get pods
curl -s localhost:8000/api/v1/telemetry/health | python3 -m json.tool | head -20
```

---

## 10. Where to read more

| Topic | File |
|---|---|
| Overview and quick start | `README.md` |
| Start/stop, config, backup, Docker, demo vs production | `docs/DEPLOYMENT.md` |
| This cluster's setup and observed fault runs | `docs/verification/KUBERNETES_JUDGE_DEMO_SETUP.md` |
| Integration results, PASS/FAIL/NOT VERIFIED | `docs/verification/END_TO_END_INTEGRATION_REPORT.md` |
| Fault injection guide | `docs/ADMIN_CONTROL_CENTER.md`, `infra/chaos/README.md` |
| Observability stack, budget, rollback | `infra/README.md` |
| Detection and evidence design | `docs/MEMBER_3_DETECTION_EVIDENCE.md` |
| Fault scenarios and fixtures | `evaluation/FAULT_SCENARIOS.md`, `evaluation/fixtures/` |

## 11. Suggested next steps (if the project continues)

1. Run one real Gemini investigation end to end and record the result; it is the largest unverified claim.
2. Commit the demo and namespace work so a fresh clone reproduces the setup.
3. Add Kubernetes manifests (or a Helm chart) for TRACE and move off SQLite if it should run in-cluster.
4. Run the evaluation against a one-shot baseline so the Evaluations page has real numbers.
5. Add persistent volumes for Prometheus, Loki and Jaeger if history across restarts matters.
