# TRACE — Evidence-grounded incident investigation (CodeRed'26 · Niveus PS-02)

TRACE detects anomalies in a running microservice system (Online Boutique on a local kind cluster), groups related alerts into incidents, retrieves bounded and **redacted** evidence from real observability backends, optionally asks Gemini for ranked hypotheses, **verifies every claim against the original records**, and keeps a human in control of every decision and fix.

## Status (honest)

| Area | State |
|------|-------|
| Observability stack (OTel Collector, Prometheus, Loki, Jaeger, kube-state-metrics) | Deployed and verified with real queries |
| Detection (MAD + EWMA + critical rules) on real Prometheus data | Implemented; no false alerts in the healthy-system checks run so far; **detection of real faults not yet measured** |
| Evidence adapters + OK/EMPTY/ERROR/SAMPLED states | Implemented and exercised live |
| Redaction (before Loki, and again before Gemini) | Implemented, tested, verified live (0 leaks in 2000 sampled lines) |
| Gemini investigation loop (≤ 3 rounds) + claim verification | Implemented and protocol-tested with a **mocked transport**; **never run against real Gemini** (no key) |
| Approval workflow, safety gate, dry run, recovery verification | Implemented; exercised through the UI against live telemetry |
| Frontend (redesigned: overview, services, monitoring, incidents, investigations, evidence, control center, architecture, evaluation, settings) | Wired to the real API; browser-verified (see `docs/verification/FRONTEND_REDESIGN.md`) |
| Control center (`/admin`): 5 predefined faults, history, audit, rollback | Implemented and tested live (`docs/ADMIN_CONTROL_CENTER.md`, `docs/verification/ADMIN_VERIFICATION.md`) |
| Evaluation vs. one-shot Gemini baseline | **Not run.** Needs a Gemini key/model; harness not written |

## Run

Prerequisites: kind cluster `trace` with Online Boutique, `kubectl`, Python ≥ 3.11, Node ≥ 20.

```bash
# one-time: observability stack (see infra/README.md for order, resource budget, rollback)
kubectl apply -f infra/observability/00-namespace.yaml   # then 10..60 in order, see infra/README.md
infra/observability/90-enable-tracing.sh                  # optional: enable OTel in 7 services

# backend deps / frontend deps
(cd backend && python -m venv .venv && .venv/bin/pip install -e '.[dev]')
(cd frontend && npm install && npm run build)

cp .env.example .env     # fill in TRACE_GEMINI_API_KEY / TRACE_GEMINI_MODEL when you have them;
                         # set TRACE_CHAOS_ENABLED=true to allow fault injection from /admin

kubectl apply -f infra/chaos/rbac.yaml   # once, for the Admin Control Center (least-privilege identity)
scripts/run_all.sh       # read proxy :8001, write proxy :8002, API :8000, worker, web :3000   (logs in .run/)
scripts/stop_all.sh
```

Open http://127.0.0.1:3000/overview · API docs http://127.0.0.1:8000/docs

Tests: `cd backend && .venv/bin/python -m pytest -q` (101 tests; they use a throw-away DB and unreachable sources, never live telemetry).

## Architecture

```
Online Boutique ──OTLP──▶ OTel Collector ─▶ Jaeger (traces) / span-metrics ─▶ Prometheus
pod logs ──▶ OTel log agent (redaction) ──▶ Loki          kube-state-metrics, cAdvisor ─▶ Prometheus
                         │
        read-only kubectl proxy (GET only; DELETE verified → 403)
                         │
 worker (30 s) ─▶ detection ─▶ POST /incidents/events ─▶ FastAPI + SQLite ─▶ evidence ─▶ [Gemini ≤3 rounds] ─▶ verification
                                                                                │
                                                      Next.js UI ◀──────────────┘   engineer confirm/correct/reject → approve fix → recovery check
```

## Safety properties

* **Read-only infrastructure access.** Adapters issue GET only; the proxy rejects POST/PUT/PATCH/DELETE. TRACE never executes a remediation — approval records the engineer's decision; they run the command.
* **Fault injection is opt-in and bounded.** `TRACE_CHAOS_ENABLED` defaults to false. Only five predefined, reversible scenarios on ten approved services, with typed confirmation, one experiment at a time, hard deadlines and automatic rollback, through a dedicated least-privilege ServiceAccount (`infra/chaos/README.md`).
* **Remediation gate.** Allow-list of `kubectl scale / rollout restart / rollout undo / set resources / set env` on a single topology deployment in `default`; everything else (e.g. `delete`, `--all`, shell metacharacters) is blocked and shown as blocked.
* **Payment data.** Payment logs contain card data. Redaction runs in the collector before Loki and again in the backend before persistence/Gemini. **Known limit:** raw logs still exist in node `/var/log/pods`.
* **No fabricated success.** No key → investigation is "unavailable" with no hypotheses. Causal claims are never marked VERIFIED from records alone.
* Secrets only in `.env` (git-ignored); `.env.example` lists names only.

## Known limitations

* Only 7 of 10 services emit traces; Node.js services drop trace context, so Jaeger observes 6 of 16 declared dependency edges (shown dashed in the UI).
* Span-derived metrics (error rate, latency, throughput) do not exist for cart/shipping/ad ("no data", never zero).
* No DB-connection rule: Online Boutique has no connection pool.
* Prometheus keeps 2 h, Loki 6 h, Jaeger is in-memory — data is lost on pod restart.
* Network-latency injection needs outbound internet once (to install `tc` in a throw-away container). CPU "stress" is limit throttling, not a load generator.
* Existing detector gap (not changed): the critical error-rate rule can fire on 1–2 failed requests at < 0.1 req/s (seen on checkout/payment).

## Docs

`infra/README.md` (stack, backup, rollback) · `infra/chaos/README.md` (fault-injection RBAC) · `docs/ADMIN_CONTROL_CENTER.md` · `evaluation/FAULT_SCENARIOS.md` · `docs/verification/REPORT.md` (browser + API test report) · the organizer-supplied specification (not included in this repository)
