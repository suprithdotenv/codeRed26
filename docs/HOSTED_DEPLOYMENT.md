# ORBIT/TRACE: free hosted deployment (Render + Vercel + Supabase)

Goal: a public link that works while the laptop is off, at a cost of ₹0. This page says what that deployment can and cannot do,
because the answer depends on one fact: **the live telemetry (Prometheus, Loki, Jaeger, Kubernetes) and Online Boutique run in a kind
cluster on the laptop. None of the free hosts can run that cluster.** The hosted copy is therefore a *recorded-data* deployment.

## 1. Audit

### Architecture today
| Part | Technology | Where it runs now |
|---|---|---|
| Web UI | Next.js 16 (`next start`), `/api/v1/*` rewritten to the API, `src/proxy.ts` adds the API token server-side | laptop |
| API | FastAPI, SQLAlchemy 2, Alembic (head `0005`), WebSocket at `/api/v1/ws`, background tasks | laptop |
| Database | SQLite file (`backend/trace.db`, 132 incidents, ~10k evidence rows, ~6 MB of evidence text) | laptop |
| Monitoring worker | separate process (`python -m app.worker`): polls Prometheus, posts anomalies to the API | laptop |
| Telemetry | Prometheus, Loki, Jaeger, Kubernetes API, reached through `kubectl proxy` | kind cluster on the laptop |
| Workload | Online Boutique (12 services), fault injection through a second, write-capable proxy | kind cluster on the laptop |
| AI | Gemini over HTTPS, key from `TRACE_GEMINI_API_KEY` | Google (works from anywhere) |

### What can run without the cluster, and what cannot
| Works on the hosted copy | Needs the cluster (does not work, and says so) |
|---|---|
| Incident list and incident pages (alerts, timeline, stored evidence) | Live service health and the dependency-map colours (shown as **Unknown / No data**) |
| Investigation reports and every stored Gemini round | Detecting new incidents (the worker needs Prometheus) |
| **New Gemini rounds and follow-up questions on stored evidence** (verified, section 5) | Collecting *new* evidence (Prometheus/Loki/Jaeger/Kubernetes) |
| Engineer decisions, approvals, notes, resolve/dismiss | Fault injection and the Experiments console (`TRACE_CHAOS_ENABLED=false`) |
| Evidence pages, claim verification, lifecycle view of stored incidents | Remediation execution (off by default; needs the write proxy) |
| Overview counts of stored incidents, honest source status (all `ERROR: Unreachable`) | Live charts and the Telemetry explorer |

Nothing is mocked: every number shown is either stored from the real run or reported as unavailable.

### Blockers found, and how each is handled
| Blocker | Handling |
|---|---|
| SQLite file on an ephemeral disk | PostgreSQL support added (`TRACE_DATABASE_URL` / `DATABASE_URL`); SQLite stays the local default |
| Env var named `TRACE_DATABASE_URL`, hosts hand out `postgres://` URLs | `DATABASE_URL` accepted too; `postgres://` and `postgresql://` rewritten to the psycopg 3 driver |
| API hard-coded to port 8000 | Dockerfile now binds `$PORT` (defaults to 8000) |
| No Render/Vercel configuration | `render.yaml`, `frontend/vercel.json` |
| Public UI: the server adds the API token for every visitor | accepted: the UI is open on purpose so judges can use it without a login; the token stays server-side (see Security review) |
| WebSocket does not pass through Vercel | `NEXT_PUBLIC_LIVE_WS=off` makes the UI poll and label itself "Refreshing every few seconds" instead of "Reconnecting" forever |
| Free hosts have no always-on worker | the worker is **not** run in the hosted copy (it only talks to Prometheus, which is absent). The UI reports it as *stale*; see limitations |
| Database may not be reachable at start | start-up retries 5 times, 3 s apart; a query failure later returns 503 with a plain message (already existed) |

### Security review
* No secret is in the repository. `.env` and `frontend/.env*` are git-ignored; `.env.example` holds placeholders only.
* The browser never sees the API token, the Gemini key or the database URL; the UI proxies `/api/v1` on its own server.
* CORS stays **off** (the UI proxies server-side). `TRACE_CORS_ORIGINS` exists for a direct browser client and rejects `*`.
* Fault injection and remediation execution are off in `render.yaml`. The Kubernetes API and Headlamp are not exposed.
* **The API keeps its token.** Every `/api/v1` call to the API needs `TRACE_API_TOKEN`; without it the API answers 401. The token is read by
  the UI's **server** (`frontend/src/proxy.ts`) and added to the forwarded request. It is not a `NEXT_PUBLIC_` variable and is not in any browser file.
* **The UI itself has no login, by decision.** Anyone who opens the Vercel link can do what the UI allows: read incidents, approve or reject
  decisions, resolve or dismiss incidents, and start Gemini rounds (which use your Gemini quota). Fault injection and remediation execution are
  off, so nothing can change a cluster. If the link is shared publicly, expect strangers to be able to change the recorded decisions.
* The stored evidence is redacted log/metric text from your own demo cluster. Treat the database as readable by anyone with the UI link.

## 2. Architecture

```mermaid
flowchart LR
  B[Browser] -->|HTTPS, no login| V[Vercel: Next.js UI<br/>adds API token server-side]
  V -->|/api/v1 rewrite + bearer token| R[Render free: FastAPI API<br/>Docker, bound to $PORT]
  R -->|SQL over TLS| S[(Supabase free PostgreSQL<br/>recorded incidents and evidence)]
  R -->|HTTPS, key from env| G[Gemini API]
  K[kind cluster on the laptop<br/>Prometheus, Loki, Jaeger, Online Boutique] -.->|not connected in the hosted copy| R
```

## 3. What was changed in the repository

| File | Change |
|---|---|
| `backend/app/core/config.py` | `DATABASE_URL` alias, URL normalisation, `cors_origins` (exact origins, no wildcard) |
| `backend/app/db/session.py` | PostgreSQL engine settings (pre-ping, small pool, pooler-safe), start-up retry in `init_db` |
| `backend/app/main.py` | optional `CORSMiddleware`, only when `TRACE_CORS_ORIGINS` is set |
| `backend/pyproject.toml` | `psycopg[binary]` dependency |
| `backend/Dockerfile` | binds `$PORT`; health check follows it |
| `backend/scripts/sqlite_to_postgres.py` | one-way copy SQLite → PostgreSQL (source opened read-only, refuses a non-empty target, checks counts) |
| `backend/tests/test_hosting_config.py` | tests for the URL forms, CORS rules and start-up retry |
| `frontend/src/proxy.ts` | unchanged from before hosting: adds the API token server-side to `/api/v1` calls |
| `frontend/src/lib/live.tsx`, `command/CommandCenter.tsx` | `NEXT_PUBLIC_LIVE_WS=off` mode |
| `frontend/vercel.json`, `render.yaml`, `.env.example` | hosting configuration with placeholders |

## 4. Environment variables

**Render (API).** `render.yaml` creates them; fill the `sync: false` ones in the dashboard.

| Variable | Value |
|---|---|
| `TRACE_DATABASE_URL` | Supabase **Session pooler** string, port 5432, ending `?sslmode=require` (secret) |
| `TRACE_GEMINI_API_KEY` | your Gemini key (secret) |
| `TRACE_API_TOKEN` | generated by Render; copy it into Vercel (secret) |
| `TRACE_GEMINI_MODEL` | `gemini-3.5-flash-lite` (preset) |
| `TRACE_ENVIRONMENT` | `local-kind` (preset; the recorded incidents carry this label) |
| `TRACE_CHAOS_ENABLED`, `TRACE_EXECUTION_ENABLED`, `TRACE_KUBERNETES_ENABLED` | `false` (preset) |

**Vercel (UI).**

| Variable | Value |
|---|---|
| `BACKEND_URL` | the Render URL, e.g. `https://orbit-api.onrender.com` (no trailing slash) |
| `TRACE_API_TOKEN` | the same value as on Render (secret) |
| `NEXT_PUBLIC_LIVE_WS` | `off` |

## 5. Verification done so far (local, honest)

| Check | Result |
|---|---|
| Backend tests, SQLite, after the changes | **491 passed** (before adding the new test file) |
| New hosting tests (`test_hosting_config.py`) | **9 passed** |
| Frontend `tsc --noEmit`, `eslint src`, `next build` | clean |
| Hosted-mode run on a **copy** of the database, **no login**: no Prometheus/Loki/Jaeger/Kubernetes, chaos off, `TRACE_API_TOKEN` set on both servers | UI pages answer 200 with no credentials; API through the UI server 200; API called directly with no token or a wrong token → 401 |
| Token exposure, same run | the token string is absent from every browser-delivered file (`.next/static`), from the page HTML and from every response body checked; the browser sent 0 requests with an `Authorization` header; the only `NEXT_PUBLIC_` variable is `NEXT_PUBLIC_LIVE_WS` |
| Same run, honesty of the screens | all four sources `ERROR: Unreachable`; once the copied heartbeat went stale, worker `stale` and **all 12 services `Unknown / No data`** (none shown healthy) |
| Real Gemini follow-up question on stored incident INC-116 through the UI server, no login, no cluster | round 2 completed on `gemini-3.5-flash-lite`; the original database was not touched |
| PostgreSQL | **not yet run against a real PostgreSQL server** (none was available). The code path, the migrations and `sqlite_to_postgres.py` are untested on PostgreSQL until step 6 below is done |

## 6. Dashboard steps (you do these; none costs money)

1. **Supabase** (supabase.com, free plan): New project. Choose the region nearest Render's. Set a database password and keep it private.
   Then *Connect → Session pooler* and copy the URI (port 5432). Replace `[YOUR-PASSWORD]`, and add `?sslmode=require` if it is not there.
   Use the **pooler** string: the free plan's direct host is IPv6-only, which Render's free tier cannot reach.
2. **Load the data** (from this laptop, once):
   `cd backend && .venv/bin/python scripts/sqlite_to_postgres.py --source trace.db --target "<the URI>" --dry-run`, then again without `--dry-run`.
   It prints per-table counts and exits non-zero if any differ. Your `trace.db` is never modified.
3. **Push the changes** to GitHub (they are committed locally only after you approve; pushing is your call).
4. **Render** (render.com, free plan, no card needed for a free web service): *New → Blueprint*, connect the GitHub repository, pick the
   branch. Render reads `render.yaml`. Enter `TRACE_DATABASE_URL` and `TRACE_GEMINI_API_KEY` when asked. Deploy. When it is live,
   open `https://<name>.onrender.com/api/v1/ready`: expect `{"status":"ready","schema_version":"0005"}`. Copy `TRACE_API_TOKEN` (Environment tab).
5. **Vercel** (vercel.com, Hobby plan): *Add New → Project*, import the repository, set **Root Directory = `frontend`**, add the three
   variables above, Deploy. Open the Vercel URL: the Overview opens directly, with no login.
6. **Check** with the list in section 8.

## 7. Limits of the free plans (known and accepted)

* **Render free** sleeps after about 15 minutes without traffic; the first request afterwards takes about a minute. The UI keeps retrying and recovers.
  512 MB RAM (the API uses NumPy/SciPy; not measured on Render). 750 instance-hours a month is enough for one always-awake service.
* **Supabase free** pauses a project after about a week with no activity and has a 500 MB limit (this data is a few MB). A free uptime
  monitor that calls `/api/v1/ready` every 5 minutes keeps both awake; that needs an account at a monitoring service, so it is your choice.
* **Vercel Hobby** is for non-commercial use. Rewrites do not carry WebSockets (hence `NEXT_PUBLIC_LIVE_WS=off`).
* **Gemini** free-tier rate limits apply; a 503 from Gemini shows as "AI unavailable" on that round (6 of 48 rounds did earlier).
* **No new incidents.** The worker is not deployed, so the overview says *detection worker stale*. Running it on a free host would add nothing
  (it needs Prometheus) and would hide that fact. A fully live deployment needs the cluster on a machine that stays on (the Oracle VM plan).
* Pages that explain "live telemetry" still describe the full system; on the hosted copy they show *No data* or *Unreachable*.

## 8. Verification checklist after deploying

- [ ] `https://<render>/api/v1/health` returns `ok`; `/api/v1/ready` returns `ready` and schema `0005`.
- [ ] `https://<render>/api/v1/incidents` without a token returns **401**.
- [ ] The Vercel URL opens the Overview directly (no login box).
- [ ] Incidents list shows the 132 recorded incidents; an incident page shows its evidence and Gemini report.
- [ ] Overview shows **Unknown / No data** and *detection worker stale*, not "Healthy".
- [ ] A follow-up question on an incident completes a Gemini round (uses quota).
- [ ] No key, token or password is visible in the page source or network responses.
- [ ] The Experiments console cannot start a fault (chaos disabled).
