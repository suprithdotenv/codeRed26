# TRACE: deployment and operations guide

This describes how to start, stop, back up, restore and roll back TRACE. It covers the **local demo deployment** (kind cluster,
processes on one machine) that has been verified, and notes what is **not** covered for a production deployment.

## 0. First-time setup (followed in a clean clone and verified)

Prerequisites: Docker, `kind`, `kubectl`, Python 3.11+ (verified with 3.14), Node 20+ (npm), a kind cluster named `trace` with Online Boutique running, about 8 GB of free RAM.

```bash
git clone https://github.com/suprithdotenv/codeRed26.git TRACE && cd TRACE
kubectl apply -f infra/observability/00-namespace.yaml                  # then 10 to 70, in numeric order (infra/README.md)
(cd backend  && python3 -m venv .venv && .venv/bin/pip install -e '.[dev]')
(cd frontend && npm ci && npm run build)
cp .env.example .env                                                    # URLs already point at the read-only proxy; add TRACE_API_TOKEN if wanted
infra/run-proxy.sh                                                      # keep running: Prometheus, Loki, Jaeger and the Kubernetes API are reached through it
```

Then start the API, worker and UI as in section 1. Verified end to end from a fresh clone: install, build, API health, telemetry health `OK` for all seven
sources, worker polling, UI routes and `/api/v1` proxying with a token (401 without it, 200 with it, token absent from the browser bundle). To run a second
copy on other ports set `TRACE_API_URL` (worker), `BACKEND_URL` (UI) and start uvicorn with `--port`; it gets its own `backend/trace.db`.

## 1. Components and ports

| Component | Port | Start command (run from the repo root) | Log |
|---|---|---|---|
| Read-only cluster proxy | 8001 | `infra/run-proxy.sh` (GET only; rejects POST/PUT/PATCH/DELETE) | `.run/proxy.log` |
| Fault-injection proxy (only if `TRACE_CHAOS_ENABLED=true`) | 8002 | `infra/run-chaos-proxy.sh` (least-privilege service account) | `.run/chaosproxy.log` |
| API | 8000 | `cd backend && .venv/bin/uvicorn app.main:app --host 127.0.0.1 --port 8000` | `.run/api.log` |
| Worker | none | `cd backend && .venv/bin/python -m app.worker` | `.run/worker.log` |
| Web UI | 3000 | `cd frontend && npm run start -- --hostname 127.0.0.1 --port 3000` | `.run/web.log` |

`scripts/run_all.sh` and `scripts/stop_all.sh` start and stop all of them together. To restart one piece, stop only that process and start it
with the command above, for example after a backend change restart the API and the worker but not the proxies.

**Start order:** cluster and observability pods, read proxy, chaos proxy, API (wait for `/api/v1/health`), worker, UI.
**Detection code lives in the worker, not the API**: after changing detection rules restart the worker as well as the API.
**Never restart the API while an experiment is running**: the experiment watchdog resumes after a restart, but you lose the live view.

## 2. Pre-flight checks

```bash
kubectl --context kind-trace get nodes                         # Ready
kubectl -n default get pods                                    # 12 application pods 1/1 (after a reboot each shows 1 restart)
kubectl -n observability get pods                              # jaeger, kube-state-metrics, loki, otel-collector, otel-k8s-events, otel-logs, prometheus
curl -s localhost:8000/api/v1/health                           # {"status":"ok"}
curl -s localhost:8000/api/v1/telemetry/health                 # per-source states; SAMPLED is normal for ~60 min after any pod restart
```

## 3. Configuration

Copy `.env.example` to `.env` (git-ignored). Important settings:

| Variable | Notes |
|---|---|
| `TRACE_API_TOKEN` | If set, every `/api/v1` route except `/health` requires `Authorization: Bearer <token>`. The worker sends it automatically. Set the **same** variable in the environment of the Next.js server: `src/proxy.ts` then adds it server-side, so the browser never sees it. Empty means no authentication, which is acceptable only on a loopback-only demo machine. |
| `TRACE_RATE_LIMIT_PER_MIN` | Per-client limit on mutating requests (default 120, 0 = off). |
| `TRACE_API_URL` | Where the worker posts anomalies (default `http://127.0.0.1:8000`). |
| `TRACE_CHAOS_ENABLED` | `true` only on machines where fault injection is wanted. |
| `TRACE_AUTO_RECOVERY_ENABLED` | Automatic recovery lifecycle. Pair with `TRACE_AUTO_RECOVERY_SINCE=<ISO time>` so incidents that existed before enabling are never touched. |
| `TRACE_GROUPING_WINDOW_S` | How long after its newest new alert an incident can absorb a directly related alert (default 180). |
| `BACKEND_URL` (web server) | Where the UI proxies `/api/v1` (default `http://127.0.0.1:8000`). |

CORS is intentionally not enabled: the browser only talks to the Next.js origin.

## 4. Stopping

Send SIGTERM to each process (`kill <pid>`). The worker finishes its current poll and exits; the API closes cleanly. Do not stop while an experiment
is active: wait for it to finish or stop it from the Admin page (rollback runs).

## 5. Database

SQLite file `backend/trace.db` (git-ignored), in WAL mode with a 15 s busy timeout. The schema is managed by **Alembic** (`backend/alembic.ini`,
`backend/migrations/`). The API runs the migrations itself on startup (`init_db`), so a normal start needs no extra step:

| Database found at startup | What happens |
|---|---|
| none / empty | every migration runs; the baseline (`0001`) creates the tables |
| created before Alembic was introduced | missing columns are added (the old idempotent step), the database is marked as being at `0001`, later migrations run. No row is touched |
| already managed by Alembic | only the migrations it has not had yet run |

Manual control (from `backend/`, with the same `TRACE_DATABASE_URL` the API uses):

```bash
.venv/bin/alembic current                 # which revision the database is at
.venv/bin/alembic upgrade head            # apply what is missing (also what startup does)
.venv/bin/alembic revision --autogenerate -m "describe the change"   # after editing app/db/models.py; review the generated file
.venv/bin/alembic downgrade -1            # undo the last migration
```

**Rollback is destructive for the baseline.** `downgrade base` drops every table, so take a backup first (below). Downgrading later migrations is
only as safe as that migration's `downgrade()`; read it before running it. Verified on a copy of the live database: upgrade kept every row
(64 incidents, 4,910 evidence records); `downgrade base` then `upgrade head` returned an empty, current schema.

`GET /api/v1/ready` is the readiness probe (database answers and is migrated; 503 otherwise). `GET /api/v1/health` is liveness only.

```bash
scripts/db_backup.sh                      # online-safe copy + integrity check + sha256 to ~/trace-backups/db (outside the repo)
# restore: stop the API and worker first (the script refuses otherwise)
scripts/db_restore.sh ~/trace-backups/db/trace-<timestamp>.db   # keeps the replaced file as trace.db.before-restore-<timestamp>
```

Schedule `scripts/db_backup.sh` (for example hourly with cron) for any deployment you care about.

## 6. Observability stack

Manifests are in `infra/observability/` and are applied in numeric order (`infra/README.md` has the resource budget and the original-manifest backup).

* **Jaeger** keeps traces **in memory**: 2000 traces, 640Mi limit, `GOMEMLIMIT=450MiB`. All traces are lost whenever the pod restarts. An optional disk-backed
  replacement, `infra/observability/optional-10-jaeger-persistent.yaml` (Badger on a PersistentVolumeClaim, 2 h TTL), was verified on an isolated instance: traces
  stay searchable after the pod is deleted and new ones are ingested. It has **not** been soaked under real fault load, so it is not the default.
  Apply it instead of `10-jaeger.yaml` (the Deployment uses `Recreate`; a PVC needs a StorageClass, kind provides `standard`).
* **Prometheus** keeps 2 h, **Loki** 6 h. Kubernetes events are copied into Loki so they outlive the API server's ~1 h.
* The events collector (`70-otel-k8s-events.yaml`) has a namespaced Role limited to `get/list/watch` on events in `default`.

### Rollback

```bash
kubectl delete -f infra/observability/70-otel-k8s-events.yaml          # remove only the events collector
git checkout <previous-commit> -- infra/observability/10-jaeger.yaml && kubectl apply -f infra/observability/10-jaeger.yaml   # previous Jaeger sizing
infra/observability/rollback-tracing.sh                                # undo the tracing env patch on the application
kubectl apply -f infra/backup/$(cat infra/backup/LATEST)/              # restore the original Online Boutique manifests
```

## 7. Containers

`backend/Dockerfile` (build context = repo root) and `frontend/Dockerfile` are provided for running the API, worker and UI as containers:

```bash
docker build -f backend/Dockerfile -t trace-backend .
docker build -t trace-frontend frontend/
```

The containers still need network access to the cluster's Prometheus, Loki, Jaeger and Kubernetes API (for example via the read-only proxy).
Both images were built and smoke-tested (backend: runs as uid 10001, health check passes, topology loads, WAL database in `/data`; frontend: serves the
UI). Notes: the frontend image is large (about 1.4 GB, no standalone output build); the API listens on `127.0.0.1` by default, so a UI container needs the API
bound to a reachable address (`--host 0.0.0.0` behind your own network controls, with `TRACE_API_TOKEN` set) and `BACKEND_URL` pointing at it.
Cluster-side manifests for TRACE itself are **not** provided: TRACE runs outside the cluster.

## 8. Local demo readiness versus production readiness

| | Local demo | Production |
|---|---|---|
| Start/stop, health checks, backup/restore, rollback | Documented and exercised | Same, plus scheduling and monitoring of TRACE itself |
| Authentication | Optional token, verified | Needs real identity (SSO/RBAC) and TLS in front |
| Authorisation | Single shared token | Per-role permissions (read, investigate, run experiments) are not implemented |
| Fault injection | Safe by design (opt-in, bounded, audited) | Must stay disabled on any shared or production cluster |
| Data store | SQLite on one disk, Alembic migrations | Needs a server database (the migrations are SQLite-tested only) |
| Trace storage | In memory, lost on restart | Needs durable, sized storage |
| High availability | None (single instance of everything) | Not designed for it |
