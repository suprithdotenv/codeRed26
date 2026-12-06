# TRACE observability stack (kind cluster `trace`)

All components live in namespace `observability`. Everything is applied with `kubectl` only.
Nothing here modifies the Online Boutique manifests on disk (`microservices-demo/` is untouched);
the only change to the running app is the reversible env patch in `infra/observability/90-enable-tracing.sh`.

## Backup (taken before any change)
`infra/backup/online-boutique-<timestamp>/` holds `kubectl get -o yaml` of every Deployment, plus the
Services/ConfigMaps/ServiceAccounts, plus the original release manifest. `infra/backup/LATEST` names the newest.

## Rollback
```bash
# 1. Undo the tracing patch only (app returns to its pre-Phase-2 env):
infra/observability/rollback-tracing.sh          # re-applies each deployment's backed-up env (see script)
# or per deployment, using kubectl's own revision history:
kubectl rollout undo deployment/<name>
# 2. Remove the whole observability stack:
kubectl delete namespace observability
kubectl delete clusterrole,clusterrolebinding -l app.kubernetes.io/part-of=trace-observability
# 3. Nuclear option: restore the app exactly as first deployed:
kubectl apply -f microservices-demo/release/kubernetes-manifests.yaml
```

## Deployment sequence and resource budget
Host: 14 GB RAM (about 6.7 GB available at start; the kind node and the 12 app pods use about 850 MiB).
Rule: deploy one component, run its smoke test, record real usage, only then continue. Stop if host
`MemAvailable` < 2.5 GB.

| # | Component | Memory request / limit | Retention | Smoke test |
|---|-----------|------------------------|-----------|------------|
| 1 | Jaeger all-in-one (OTLP in, memory store, 20k traces) | 128Mi / 384Mi | in-memory, lost on restart | `/api/services` responds |
| 2 | Prometheus (+ kubelet/cAdvisor scrape, 2h retention) | 256Mi / 640Mi | 2h | `up` query returns series |
| 3 | kube-state-metrics | 32Mi / 96Mi | - | `kube_pod_status_phase` query |
| 4 | Loki single-binary, filesystem | 128Mi / 384Mi | 6h | `/ready`, push+query a probe line |
| 5a | OTel Collector gateway (OTLP traces -> Jaeger, spanmetrics -> Prometheus) | 96Mi / 256Mi | - | spans appear in Jaeger and `traces_span_metrics_*` in Prometheus |
| 5b | OTel log agent DaemonSet (filelog -> redact -> Loki) | 96Mi / 256Mi | - | live query of Loki finds no PAN/CVV/email/IP |
| 6 | Patch 7 Online Boutique services with `ENABLE_TRACING=1` | - | - | traces appear in Jaeger |

Budget: about 0.7 GiB requested, about 2.2 GiB hard limit for the whole stack.

## Security: payment-data redaction
Payment service logs full PANs and CVVs. Redaction happens inside the OTel Collector log pipeline
**before the Loki exporter**, so Loki never stores them. The TRACE backend redacts again before any
evidence is persisted or sent to Gemini (`backend/app/services/redaction.py`).
Known limitation: the raw lines still exist in the kubelet's pod log files on the kind node
(`/var/log/pods`) because the unmodified application writes them to stdout. That is outside Loki/TRACE and
is called out in the README.

## Verified results (2026-12-06, real queries against the running cluster)
| Check | Result |
|---|---|
| Jaeger `/api/services` | 7 instrumented services + jaeger itself |
| Prometheus targets | prometheus, cadvisor, kube-state-metrics, otel-collector (8888, 8889) up; cAdvisor series for all 12 pods |
| Span metrics | `traces_span_metrics_calls_total` for all 7 traced services (frontend ~33 spans/s) |
| Loki labels | `service_name` = the 12 real service names (derived from pod name, see below) |
| Redaction in Loki | 2000 stored lines scanned: 0 PAN, 0 CVV, 0 email, 0 IPv4, 0 "ending NNNN"; payment line stored as `[REDACTED_PAN]` / `[REDACTED_CVV]` |
| Memory | whole observability stack about 410 MiB working set (limits total about 1.9 GiB); host MemAvailable about 6 GB |

## Problems found and how they were handled (not hidden)
* **Loki 503 on first start**: `start_at: beginning` backfilled ~35 min of logs in 3.7 MB batches and hit Loki's
  4 MB/s limit and the collector memory limiter. Fixed: live-only tailing (`start_at: end`) and raised Loki limits to 8/16 MB.
* **Wrong service labels**: containers are named `server`/`main`, so `service_name` was meaningless. Fixed: derive from pod name.
* **Node.js services do not propagate trace context** (currencyservice, paymentservice emit parentless root spans), so
  Jaeger's dependency graph has no checkout->payment, checkout->currency or frontend->currency edge. Spans exist; they just
  do not join their callers. TRACE reports edges as *observed* / *not observed* and never flips `verified: true` wholesale.
* **cartservice, shippingservice, adservice have no tracing code in v0.10.7** -> traces from them are absent. Reported as SAMPLED/partial, not as "no failure".
* **emailservice restarts at start-up** (liveness probe `timeout=1s`, `delay=0`, 200m CPU limit; tracing makes the Python start-up slower).
  Original pod also restarted once before any change. Settled at 4 restarts, none after. Probe left unmodified.
* **Raw logs remain on the node**: the unmodified payment service writes card data to stdout; kubelet keeps those files
  in `/var/log/pods` on the kind node. Redaction protects Loki, TRACE's DB and Gemini, not the node's own log files.
* Prometheus/Jaeger/Loki use `emptyDir`: **telemetry is lost if their pods restart** (accepted for a laptop prototype).
