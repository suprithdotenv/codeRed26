# Member 2 — Observability & Telemetry

Goal: TRACE can see what happens inside Online Boutique, and can **prove** that real telemetry arrives.
Everything in this folder is additive: no file committed by Member 1 was modified. The one change that has to go into
a Member 1 file (registering the API routes) is provided as a patch for them to apply: see [Integration](#integration-changes-needed-in-member-1-files).

## What exists and who built it

| Member 2 task | Where | State |
|---|---|---|
| OTel Collector (traces gateway + spanmetrics) | `infra/observability/50-otel-gateway.yaml` | already in the repo (Member 1 commit `a589f73`) |
| Prometheus, Loki, Jaeger, kube-state-metrics | `infra/observability/10..40-*.yaml` | already in the repo |
| Pod logs → redaction → Loki | `infra/observability/60-otel-logs.yaml` | already in the repo |
| Tracing enabled in services | `infra/observability/90-enable-tracing.sh` (7 of 10 services) | already in the repo |
| Evidence adapters (Prometheus, Loki, Jaeger, Kubernetes) | `backend/app/services/adapters.py`, `prom.py` | already in the repo; **reused, not duplicated** |
| **Kubernetes events collection** (kept 6 h instead of ~1 h) | `infra/observability/70-otel-k8s-events.yaml` | **new** |
| **Health checks per source: reachable *and* data arriving** | `backend/app/telemetry/health.py` | **new** |
| **Per-service signal coverage matrix** | `backend/app/telemetry/health.py` | **new** |
| **Kubernetes workload view** (for the Admin Control Center) | `backend/app/telemetry/kubernetes.py` | **new** |
| **Kubernetes event history adapter** (Loki) | `backend/app/telemetry/kubernetes.py` | **new** |
| **Fault-signal verification** for the 5 Member 1 scenarios | `backend/app/telemetry/faults.py` | **new** |
| **CLI + API** for all of the above | `backend/app/telemetry/verify.py`, `backend/app/api/v1/routes_telemetry.py` | **new** |
| Expectations (traced / untraced services, windows) | `config/telemetry.yaml` | **new** |
| Tests | `backend/tests/test_telemetry.py` (54 tests) | **new** |
| **Pipeline pod check** (restarts, OOM kills, what each restart loses) + read-only diagnostics script | `health.py`, `infra/observability/diagnose-telemetry.sh` | **new** |

## Data flow

```
Online Boutique pods ──OTLP──▶ otel-collector (50) ──▶ Jaeger                         traces
        │                             └─ spanmetrics ──▶ Prometheus                   RED metrics
        │ stdout ──▶ otel-logs DaemonSet (60, redaction) ──▶ Loki                      logs
kubelet/cAdvisor, kube-state-metrics (30) ──▶ Prometheus                               CPU, memory, pod state
Kubernetes API events ──▶ otel-k8s-events (70, NEW) ──▶ Loki {service_name="k8s-events"}  event history
                                   │
            read-only kubectl proxy (infra/run-proxy.sh)
                                   │
backend/app/telemetry  ── health · coverage · workloads · event history · fault verification
backend/app/services/adapters.py ── evidence for incidents (Member 1 / later members)
```

## Deploy the new piece

```bash
kubectl apply -f infra/observability/70-otel-k8s-events.yaml
kubectl -n observability rollout status deploy/otel-k8s-events
```

It runs its own small collector (32Mi request / 128Mi limit), separate from the trace gateway, so it can be added or removed
without touching Member 1's manifests. The existing rollback (`kubectl delete namespace observability` and the
`app.kubernetes.io/part-of=trace-observability` cluster roles) removes it too.

Loki stream: `{service_name="k8s-events", k8s_deployment_name="<service>"}`. Each line reads
`Warning BackOff Pod/paymentservice-7d9f8c6b5-abcde: Back-off restarting failed container (count 5)`, with
`k8s_event_uid / k8s_event_reason / k8s_event_type / k8s_event_count / k8s_object_kind / k8s_object_name` as structured
metadata. IP addresses in event messages are redacted, as in the log pipeline.

## Verify that real telemetry arrives

Start the read-only proxy (`infra/run-proxy.sh`, or `scripts/run_all.sh`) with `.env` pointing at it, then:

```bash
cd backend
.venv/bin/python -m app.telemetry.verify              # health + coverage table; exit 1 if anything is not OK
.venv/bin/python -m app.telemetry.verify health --json
.venv/bin/python -m app.telemetry.verify workloads    # nodes, deployments, pods, recent warnings
.venv/bin/python -m app.telemetry.verify events --service paymentservice --minutes 120
```

What the health report checks (each is a real query against recent data, never just a ping):

| Source | Checks |
|---|---|
| prometheus | `/-/ready`; every scrape job in `config/telemetry.yaml` exists and is up; cAdvisor series per service; kube-state-metrics pod state per service; span metrics per traced service (last 2 min) |
| otel-collector | spans/s accepted, spans refused, spans failing to export to Jaeger (its self-metrics, via Prometheus) |
| loki | `/ready`; log lines per service (last 5 min); **redaction guard**: no stored line still matches the card-number pattern the collector redacts |
| pipeline | every pod in `observability`: ready, restarts in the last 60 min, OOM kills with the memory limit, and what that restart lost |
| k8s-events | events collector health; its own counters (received / sent / failed) compared with the API server's newest event, to tell a quiet cluster from a failing watch; events stored in Loki |
| jaeger | `/api/services`; a trace from each traced service in the last 5 min |
| kubernetes | API reachable; pods (ready / restarts); events retained by the API server |

States: `OK`, `SAMPLED` (part of the data), `EMPTY` (reachable but nothing arriving), `ERROR` (cannot query).
Coverage cells: `ok`, `missing`, `expected_missing` (a known instrumentation gap from `config/telemetry.yaml`, e.g.
cartservice has no tracing code), `unknown` (the source itself failed, so nothing is claimed).

### Checks run while building this (2026-12-06, without a cluster)

No kind cluster was available on the machine this was written on, so the following was verified with the same images
the cluster uses, in Docker:

* `70-otel-k8s-events.yaml` pipeline (contrib 0.116.1): sample Pod / ReplicaSet / Deployment events produced the
  expected lines and deployment labels and redacted IPs. This test found a bug, now fixed: setting stream labels per record
  overwrote them across a batch. The fix is the `groupbyattrs` regroup step.
* Same pipeline → Loki 3.3.2 with the repo's own `40-loki.yaml` config: stream labels and structured metadata names
  match what `event_history()` reads; `event_history()` returned the stored events.
* Member 1's gateway config + Jaeger 1.62 + Prometheus 2.55 with synthetic spans (telemetrygen): span-metric and collector
  self-metric queries returned the expected services; collector 0.116 names its counters without `_total` (the queries
  accept both).
* Redaction guard: a planted 16-digit number in Loki was reported as `ERROR`.

**Not yet verified on the real kind cluster:** the `k8sobjects` watch (needs in-cluster credentials), cAdvisor /
kube-state-metrics queries, and the Kubernetes API checks. Run the commands above on the cluster machine and keep the
output as the deliverable evidence.

## Troubleshooting

Collect everything at once (read-only, changes nothing):

```bash
infra/observability/diagnose-telemetry.sh > telemetry-diagnose.txt 2>&1
```

Any restarting pod in `observability` shows up in the health report's `pipeline` section, with its restart count, the
reason (for example `OOMKilled` plus the memory limit it hit) and what that restart lost.

### Jaeger restarts: OOMKilled at 384Mi (observed on Member 1's cluster, 2026-12-07)

`10-jaeger.yaml` uses Jaeger's **in-memory** store with `--memory.max-traces=20000` under a 384Mi limit. That bound counts
traces, not bytes. At Online Boutique's traffic the store grows past 384Mi, the kernel kills the container (`OOMKilled`), and
Kubernetes restarts it. **Each restart loses every stored trace**, so trace evidence for an incident can disappear, and
it happens again every time the store fills up. Confirm with
`kubectl -n observability describe pod -l app=jaeger` (Last State: Terminated, Reason: OOMKilled), or with the health
report's `pipeline` section.

**Fix: keep the in-memory store, lower `--memory.max-traces`** so the store's full size fits under 384Mi. Once Jaeger
holds that many traces it drops the oldest for each new one, so memory stops growing. Trade-off: a shorter trace history.

Load tests (Docker, `jaegertracing/all-in-one:1.62.0`, 384 MiB limit, telemetrygen; 2026-12-07):

| Test | Result |
|---|---|
| In-memory, `max-traces=20000`, 60 min | Grows steadily and never levels off (215 MiB at minute 59). This is the cluster's crash pattern. |
| **Badger** on an emptyDir, 60 min | **Rejected.** About every 22 min Badger compacts and its memory jumps: 161 MiB, then 293 MiB, settling higher each time (67, then 143 MiB). That was at about a third of the cluster's data volume, so on the cluster a jump would very likely exceed 384 MiB. |
| **In-memory, `max-traces=1000`**, 20 min at 20 spans/s (about the cluster's ~12 MiB/min of new trace data) | **Works.** The limit was reached at minute 8, then memory stayed flat at 152 to 155 MiB from minute 12 to 20, with no restarts. |

Note: telemetrygen's `--rate` counts spans, not traces. The first two tests ran at ~6 large spans/s.

The right number depends on the cluster's trace size. `diagnose-telemetry.sh` prints traces/s and Jaeger's memory growth
(MiB/min): bytes per trace ≈ growth ÷ (traces/s × 60). Choose `max-traces` so that number × bytes per trace stays around
250 MiB. **The patch is pending Member 1's diagnose output.** Applying it is a one-line edit to `args` in
`10-jaeger.yaml`. It restarts Jaeger once, which loses the stored traces, so do it when no fault experiment is running:

```bash
kubectl apply -f infra/observability/10-jaeger.yaml
kubectl -n observability rollout status deploy/jaeger
# rollback: git checkout infra/observability/10-jaeger.yaml && kubectl apply -f infra/observability/10-jaeger.yaml
```

### "Kubernetes events are not arriving"

The `k8s-events` section now reads the events collector's own counters and says which case applies:

| Report says | Meaning | Action |
|---|---|---|
| `collector` ERROR | the collector pod is not running or not reachable | `kubectl -n observability get pod -l app=otel-k8s-events`; check the `pipeline` section |
| counters: 0 received, *informational* "no event since it started" | normal: the watch only sees **new** events | trigger one: `kubectl rollout restart deployment/adservice`, wait 30 s, re-run |
| counters: 0 received, ERROR "watch is failing" | the API server has newer events than the collector start, yet none arrived | `kubectl -n observability logs deploy/otel-k8s-events` (look for `forbidden` = RBAC, or a namespace other than `default`) |
| counters: N failed | Loki rejected or was unreachable | collector logs; Loki `/ready` |
| events stored, but `events --service X` is empty | events exist under another deployment label | the last part of `diagnose-telemetry.sh` lists stored events per `k8s_deployment_name` |

Note: the collector watches namespace **`default`** only. Events about the observability pods themselves (such as Jaeger's
restarts) are not collected; the `pipeline` check covers those instead.

## Verify that an injected fault shows up

After Member 1 injects a fault, pass the experiment's start and end (from the experiment history):

```bash
.venv/bin/python -m app.telemetry.verify fault --scenario cpu_stress --service checkoutservice --minutes 10
.venv/bin/python -m app.telemetry.verify fault --scenario pod_failure --service paymentservice \
    --start 2026-12-06T15:00:00Z --end 2026-12-06T15:08:00Z
```

| Scenario | Signals checked |
|---|---|
| `pod_failure` | events Killing / BackOff / Unhealthy / Failed / FailedCreate / SuccessfulDelete; restarts; available replicas; callers' error rate |
| `cpu_stress` | CPU; p95 latency of the service and of its callers |
| `memory_stress` | memory % of limit; container terminated `OOMKilled`; OOM / BackOff events; restarts |
| `network_latency` | p95 latency of the service and its callers; callers' error rate |
| `config_failure` | events BackOff / Unhealthy / CreateContainerConfigError / ImagePullBackOff…; error-like logs (service and callers, compared with the period before); callers' error rate; available replicas |

Verdict: `observed` (at least one signal clearly present), `not_observed` (all checked, none present),
`inconclusive` (nothing present but some checks could not run). A source failure is never reported as
`not_observed`. Thresholds are the detection engine's own (robust z ≥ 3.5, error rate ≥ 20 %, memory ≥ 95 %), and the
metric baseline is the 30 minutes before the window, so leave about 10 to 30 minutes of quiet traffic before each injection.

Note: span metrics (error rate, latency) do not exist for cartservice / shippingservice / adservice. For faults there,
the callers' signals and the Kubernetes signals carry the check, and the report says which checks could not run.

## API

Once the routes are registered (see below):

| Endpoint | Purpose |
|---|---|
| `GET /api/v1/telemetry/health[?fresh=true]` | full health report + coverage matrix (cached 10 s) |
| `GET /api/v1/telemetry/kubernetes/workloads` | nodes, deployments, pods, warnings of the last 30 min, for the Admin Control Center's cluster panel |
| `GET /api/v1/telemetry/kubernetes/events/history?service=&minutes=` | events stored in Loki (up to 6 h) |
| `GET /api/v1/telemetry/scenarios` | the five scenarios and the signals each must produce |
| `GET /api/v1/telemetry/verify-fault?scenario=&service=&start=&end=` (or `&minutes=`) | fault verification |

## Integration changes needed in Member 1 files

These are **not applied**. They are listed for Member 1 to review and apply.

1. **Register the routes** (required for the API; the CLI works without it):
   `git apply docs/telemetry/register-telemetry-routes.patch` — adds two lines to `backend/app/main.py`.
2. **Use the stored event history in evidence** (optional, recommended): in `backend/app/services/evidence.py`
   `collect_initial`, add a job calling `app.telemetry.kubernetes.event_history(...)` for the origin service. Records use the
   same `event/<uid>` ids as `fetch_kubernetes`, so `persist()` de-duplicates them; this matters for incidents investigated
   more than an hour after the fault.
3. **Admin Control Center cluster panel**: call `GET /api/v1/telemetry/kubernetes/workloads` rather than adding a second
   Kubernetes client, and, after each experiment, `GET /api/v1/telemetry/verify-fault` with the experiment's start/end to show
   "telemetry confirmed the fault".
4. **Docs**: add `70-otel-k8s-events.yaml` as step 7 in `infra/README.md`'s deployment table.
5. **Jaeger OOM restarts**: lower `--memory.max-traces` in `10-jaeger.yaml` to the number calculated from
   `diagnose-telemetry.sh` (patch to follow), then `kubectl apply -f infra/observability/10-jaeger.yaml`. See [Troubleshooting](#jaeger-restarts-oomkilled-at-384mi-observed-on-member-1s-cluster-2026-12-07).

## What Member 2 needs from Member 1

* The kind cluster `trace` running with Online Boutique in namespace `default` (the namespace is `TRACE_KUBERNETES_NAMESPACE`;
  the events collector watches `default`. Change both together if it moves).
* The read-only proxy (`infra/run-proxy.sh`): every new check goes through it, GET only.
* Experiment history with **start and end time (UTC), scenario id and target service** for each injection, using the
  scenario ids above. That is everything fault verification needs.
* Agreement that faults target the Deployment's `app=<service>` pods (the label every adapter selects on).
