# TRACE Phase 2 — Verification report

Date: 2026-12-06 · Environment: kind cluster `trace`, Online Boutique v0.10.7, host 14 GB.
Everything below was observed in this session; items not tested are listed as such.

## Run steps (exact)

```bash
cd ~/builds/TRACE
scripts/run_all.sh     # kubectl read-only proxy :8001, API :8000, monitoring worker, Next.js :3000
# open http://127.0.0.1:3000/overview     API docs: http://127.0.0.1:8000/docs
scripts/stop_all.sh
```

## Automated tests

* Backend: **65 passed** (`cd backend && .venv/bin/python -m pytest -q`), each file also passes in isolation. `tests/conftest.py` now forces a temp DB and unreachable telemetry URLs — an earlier version of the suite had written a test incident into the real `trace.db`; that DB was deleted and the leak fixed.
* Frontend: `npm run build` succeeds (TypeScript clean). Build success alone was not treated as proof; see browser results.

## Browser inspection (Playwright + Chrome, 1440×900 and 820×1100)

Screenshots: `docs/verification/screenshots/` (45 files; `*-empty-*` = no incidents, `*-data-*` = with incidents, `flow-*` = interaction sequence).

| Page | Result |
|------|--------|
| Overview | Real KPIs (12 services), 4/4 sources OK with latency, live worker heartbeat, real charts (error rate, p95, throughput, CPU, memory) with median reference |
| Services | Topology graph; 6/16 declared edges seen in traces (solid blue), 10 dashed with per-edge reason |
| Monitoring | Service/metric selectors, learned band + EWMA + raw from Prometheus, MAD z / consecutive / traffic gate, 12-service table (untraced services show "not traced"/"no data", not zero) |
| Incidents, incident detail, Review, Recovery | Real data and working actions (below) |
| Investigations | Gemini status honestly "not configured"; incident list |
| Evidence | Source health, state legend, per-incident timeline + retrieval log |
| Evaluations | Honest "No experiments have been run"; all cells "not measured" |
| Settings, Architecture | Updated; components marked "Implemented", Gemini "awaiting API key" |

**Console errors: 0. Uncaught page errors: 0. HTTP ≥ 400 responses: 0** (all 12 routes × 2 viewports, plus the interaction flow).

## End-to-end functional test (real UI → real API → real telemetry)

| Step | Observed |
|------|----------|
| Create incident (manual alert via API) | INC-001 created; appears in list |
| "Retrieve evidence only" | 82 evidence records; Prometheus OK, Kubernetes OK, Loki EMPTY, Jaeger partly SAMPLED |
| Timeline filters (source) | work (kubernetes → 14 of 84) |
| "Start investigation" with no key | "AI investigation unavailable: TRACE_GEMINI_API_KEY is not set"; **0 hypotheses shown**, nothing simulated |
| Approve before diagnosis decision | button disabled |
| Propose `kubectl rollout restart deployment/checkoutservice` | safety: allowed, dry-run text + risks, 8/8 checks |
| Propose `kubectl delete deployment --all` | **safety: blocked** ("no -A / --all") |
| Confirm diagnosis, then Approve | decision + approval recorded; **persisted after page reload** |
| Recovery "Check now" | live telemetry: 1/3 healthy checks, learned ranges shown |

## Problems found and fixed during verification

1. Test suite wrote into real DB → conftest isolation (above).
2. Jaeger retrievals returned `ERROR (HTTPStatusError)` once during first evidence collection and could not be reproduced (identical query returns 200 directly; 2 further incidents showed 0 errors). Adapters now retry once on transient failures and report the HTTP status. **Root cause not proven** — treat as intermittent until seen again.
3. Overview PromQL defaults diverged from the metric catalog → aligned.
4. Stale "arrives in Phase 3" worker text and phase badges → updated.

## Known issues / not working / not tested

* **Gemini**: never called for real. The loop is tested only against a mocked transport. Hypotheses, claim verification of real model output, token/cost accounting against real usage: **untested live**.
* **Real fault detection**: no fault has been injected (by your instruction). Detection on the healthy system produced 0 events; true-positive behavior and detection delay are **unmeasured**.
* **Loki is EMPTY for error-like lines** on the healthy system (expected); log evidence for a real failure is therefore untested end to end beyond the redaction check.
* Layout: horizontal overflow at 820 px on `/incidents`, `/evidence`, `/architecture` (architecture is a pan/zoom canvas). Not fixed.
* Evaluations page shows no data because `evaluation/run_eval.py` and the one-shot baseline runner are **not written yet**.
* Jaeger store is in-memory; Node.js services drop trace context (6/16 edges observed).
* Raw card data remains in node `/var/log/pods` (redaction is at ingestion, not at source).
* Not tested: keyboard accessibility, multi-user, restart durability of Prometheus/Loki data.
