# Kubernetes judge demo: setup and verification

Date: 2026-12-10. Everything below was run on this laptop and checked against the live cluster. Items that could not be verified are marked **NOT VERIFIED**.

## 1. What the judges see

| # | What | URL | Shows |
|---|---|---|---|
| 1 | TRACE UI | http://127.0.0.1:3000/overview | detection, incidents, evidence, investigation, Admin Control Center (fault injection) |
| 2 | Headlamp | http://127.0.0.1:4466 | real Pods, Deployments, ReplicaSets, Services, events, logs, restarts, CPU/RAM |
| 3 | Online Boutique storefront | http://127.0.0.1:8081 | the monitored application |

TRACE API docs: http://127.0.0.1:8000/docs (optional).

## 2. Architecture

```
                       laptop (Fedora, 12 CPU, 16 GB)
 ┌────────────────────────────────────────────────────────────────────────────┐
 │ browser tabs:  :3000 TRACE UI     :4466 Headlamp      :8081 storefront     │
 │                   │                  │                   │                 │
 │ Next.js :3000     │          pf_loop (self-restarting kubectl port-forward)│
 │   │ /api/v1       │                  │                   │                 │
 │ FastAPI :8000 + worker (30 s)        │                   │                 │
 │   │ reads                │ writes (fault injection only) │                 │
 │ kubectl proxy :8001   kubectl proxy :8002                │                 │
 │ (GET only)            (impersonates SA trace-system/trace-chaos)           │
 └───┬──────────────────────┬──────────────────────────────┬──────────────────┘
     │                      │                              │
 ┌───▼──────────────────────▼──────────────────────────────▼──────────────────┐
 │ kind cluster "trace"  (1 node: trace-control-plane, Kubernetes v1.37.0)    │
 │                                                                            │
 │  ns online-boutique   12 Deployments / 12 Pods / 12 Services (v0.10.7)    │
 │  ns observability     Jaeger, Prometheus, kube-state-metrics, Loki,        │
 │                       OTel Collector, OTel log agent, OTel events collector│
 │  ns headlamp          Headlamp + read-only ServiceAccount headlamp-viewer  │
 │  ns trace-system      ServiceAccount trace-chaos (least privilege)         │
 │  ns kube-system       + metrics-server                                     │
 └────────────────────────────────────────────────────────────────────────────┘
```

TRACE runs **outside** the cluster; it is the monitor, not the monitored application. The monitored application is Google's unmodified Online Boutique.

## 3. Cluster

| Item | Value |
|---|---|
| Cluster | kind `trace`, context `kind-trace` |
| Node | `trace-control-plane`, Debian 13, containerd 2.3.4, Kubernetes v1.37.0, amd64 |
| Namespaces | `online-boutique`, `observability`, `headlamp`, `trace-system`, `kube-system`, `local-path-storage`, `default` (empty) |
| Host | Fedora, kernel 7.3.8, Docker 29.10.1, kind 0.33.0, kubectl 1.37.3, Helm 4.2.2 |

**Namespace decision.** TRACE was written for the `default` namespace. To use a dedicated `online-boutique` namespace, TRACE now reads `TRACE_KUBERNETES_NAMESPACE` (default stays `default`; the 303 backend tests pass unchanged). See section 12 for the exact changes.

## 4. Microservice inventory (namespace `online-boutique`)

All images `us-central1-docker.pkg.dev/online-boutique-ci/microservices-demo/<name>:v0.10.7` (redis: `redis:alpine`). All Deployments 1/1, all Pods Ready, 0 restarts.

| Deployment / Service | Port | Language | CPU req/limit | Mem req/limit | Traced in v0.10.7 |
|---|---|---|---|---|---|
| frontend (+ `frontend-external` LoadBalancer, `<pending>` on kind) | 80 | Go | 100m/200m | 64Mi/128Mi | yes |
| checkoutservice | 5050 | Go | 100m/200m | 64Mi/128Mi | yes |
| cartservice | 7070 | C# | 200m/300m | 64Mi/128Mi | no |
| productcatalogservice | 3550 | Go | 100m/200m | 64Mi/128Mi | yes |
| currencyservice | 7000 | Node.js | 100m/200m | 64Mi/128Mi | yes |
| paymentservice | 50051 | Node.js | 100m/200m | 64Mi/128Mi | yes |
| shippingservice | 50051 | Go | 100m/200m | 64Mi/128Mi | no |
| emailservice | 5000 | Python | 100m/200m | 64Mi/128Mi | yes |
| recommendationservice | 8080 | Python | 100m/200m | 220Mi/450Mi | yes |
| adservice | 9555 | Java | 200m/300m | 180Mi/300Mi | no |
| redis-cart | 6379 | Redis | 70m/125m | 200Mi/256Mi | n/a |
| loadgenerator (no Service) | n/a | Python/Locust | 300m/500m | 256Mi/512Mi | n/a |

Each Deployment owns one ReplicaSet, which owns one Pod (replicas = 1). Pod names are generated (`<deployment>-<hash>-<suffix>`) and change on every replacement.

## 5. Observability and dashboards

| Component | Namespace | Purpose |
|---|---|---|
| Jaeger all-in-one | observability | traces (in memory, lost if the pod restarts) |
| Prometheus | observability | metrics, cAdvisor, span metrics (2 h retention) |
| kube-state-metrics | observability | Pod/Deployment state |
| Loki | observability | logs and copied Kubernetes events (6 h) |
| OTel Collector / log agent / events collector | observability | pipelines; logs are redacted before Loki (card data) |
| metrics-server | kube-system | `kubectl top`, Headlamp CPU/RAM |
| Headlamp 0.46.0 (Helm chart 0.46.0) | headlamp | the visual Kubernetes UI |

**Why Headlamp only.** Headlamp covers every item requested (nodes, namespaces, Deployments, ReplicaSets, Pods, containers, Services, Ingresses, ConfigMaps, events, logs, restart counts, metrics). Kubernetes Dashboard would be redundant, so it was not installed.

**Headlamp security.** The chart's default `cluster-admin` binding is disabled (`infra/demo/headlamp-values.yaml`). Judges sign in with a token for `headlamp-viewer`, which has read-only access (`infra/demo/headlamp-viewer-rbac.yaml`). Verified: pods, logs, deployments, nodes, events and metrics are readable; `secrets` returns 403; delete, patch and exec are denied. Headlamp is bound to `127.0.0.1` through a port-forward and is not exposed beyond this laptop.

## 6. Topology (from real data, not names)

`curl localhost:8000/api/v1/topology/edges` compares the declared call graph (`config/topology.yaml`, from the upstream docs) with Jaeger's dependency data for the last hour. Verified result: **6 of 16 declared edges observed in live traces**:

```
frontend → productcatalogservice   frontend → recommendationservice   frontend → checkoutservice
checkoutservice → productcatalogservice   checkoutservice → emailservice   recommendationservice → productcatalogservice
```

The other 10 are reported by TRACE as *unobserved*, each with a reason: cartservice, shippingservice, adservice and loadgenerator emit no spans in v0.10.7; currencyservice/paymentservice (Node.js) emit spans without propagating context, so no parent-child link forms. The edges are still real calls in the application source, but they are **not** proven by traces here. The TRACE UI shows the same observed/unobserved flag.

The Kubernetes-level mapping (Deployment → ReplicaSet → Pod → Service) is visible in Headlamp: Workloads → Deployments / Pods, Network → Services.

## 7. TRACE integration (verified)

| Check | Result |
|---|---|
| Namespace discovered | `GET /api/v1/telemetry/kubernetes/workloads` → namespace `online-boutique` |
| Deployments / Pods | "1 nodes, 12 deployments (12 healthy), 12 pods" |
| Services, node, warning events | returned by the same endpoint and `/api/v1/admin/services` |
| Pod health / restarts | per-pod phase, ready, restarts, node (`/api/v1/admin/services`) |
| Telemetry health | overall OK; sources pipeline, prometheus, otel-collector, loki, k8s-events, jaeger, kubernetes all OK |
| Metrics | cAdvisor and kube-state-metrics arrive for all 12 services |
| Logs | Loki has `service_name` for all 12 services plus `k8s-events` |
| Fault injection | pod_failure, config_failure and network_latency executed, rolled back and verified (section 8) |
| Incident creation | INC-005 "Checkout service failure", critical, rule `error_rate>=20%`, error rate 100% |
| Evidence collection | 120 evidence records for INC-005 (kubernetes 91, jaeger 18, prometheus 10, loki 1) |
| Gemini investigation | **NOT VERIFIED.** `TRACE_GEMINI_API_KEY` is not set, so `/ai/status` says `available:false` and the investigation returns `ai_unavailable`. TRACE still shows the evidence and deterministic summary. Set `TRACE_GEMINI_API_KEY` and `TRACE_GEMINI_MODEL` in `.env`, then restart the API and worker. |
| Auto-recovery lifecycle | off by default; not exercised |

Pre-existing incidents INC-001 to INC-004 (Currency, Payment, Email, Recommendations; all "open") were raised by the detector during the roll-out of tracing environment variables, which restarted 7 services. They are genuine detections of those restarts, not injected faults. They are left in the database for transparency. If you prefer a clean list before the presentation, stop the API and worker, delete `backend/trace.db`, and restart (this deletes TRACE's history).

## 8. Fault injection: what was actually observed

All runs were started through TRACE's Admin API (the same endpoint the Admin Control Center uses), one at a time, with `confirm` and the typed target name. Each ended `status=completed, rollback=done, recovery=verified`.

### A. Pod failure: EXP-001 on productcatalogservice, EXP-004 on frontend
* TRACE deleted the Pod (`deleted_pod: productcatalogservice-78767b6c5f-9j5r7`).
* Kubernetes: ReplicaSet `…78767b6c5f` created `…kmdx4` within 3 s (events `Killing`, `SuccessfulCreate`, `Scheduled`, `Started`).
* For `frontend` the replacement took about 14 s to be Ready (0/1 → 1/1); the storefront URL answered 000 for about 2 s, then 200.
* This is the **only** fault that creates a new Pod, because it is the only one that deletes one.

### B. Application-level failure: EXP-002 config_failure on checkoutservice
* TRACE changed `PAYMENT_SERVICE_ADDR` from `paymentservice:50051` to `paymentservice-unavailable.invalid:50051` (a rolling update, so there is one new Pod from the Deployment's own rollout).
* The new Pod showed **Running 1/1, 0 restarts**; the storefront home page returned 200.
* A real checkout returned **HTTP 500**: `failed to charge card … name resolver error: produced zero addresses`.
* TRACE raised INC-005 (checkoutservice, critical, error rate 100%).
* After rollback: env restored to `paymentservice:50051`, a real checkout returned 200 "Your order is complete!".
* Note: the very first checkout after the rollout failed with an i/o timeout towards checkoutservice:5050. That was the frontend's connection to the replaced Pod, not the payment fault; repeated attempts showed the payment error above.

### C. Latency: EXP-003 network_latency, frontend → productcatalogservice, +500 ms
* TRACE attached an ephemeral container `trace-netem-003` (alpine + tc netem) to the **existing** frontend Pod. No new Pod, no restart.
* Measured with 5 storefront product-page requests each: before 0.011 to 0.014 s; during **3.02 to 3.07 s** (each page makes several sequential catalog calls); after rollback back to normal.
* Rollback deleted the frontend Pod to clear the netem rule (so a replacement appeared at the end of this run, by design of TRACE's rollback).

| Fault | New Pod? | Pod state while faulty | Visible where |
|---|---|---|---|
| Pod failure | yes (controller replaces it) | Terminating then new Pod Running | Headlamp Pods, events |
| Config failure | one, from the rolling update | Running 1/1 while the app returns 500 | Headlamp env, logs; TRACE incident; checkout page |
| Network latency | no | same Pod Running 1/1, ephemeral container attached | Headlamp Pod → containers; storefront latency; Jaeger/Prometheus |

CPU and memory stress scenarios exist in TRACE but were **not** run in this session.

## 9. Resource usage (measured 2026-12-10, after everything was deployed)

| | Value |
|---|---|
| Host RAM | 15.6 GB total; used 8.4 GB, available 7.2 GB (before the cluster: used 5.6 GB, available 9.6 GB) |
| Host disk | 475 GB, 37 GB used (35 GB before) |
| kind node container | 2.7 GiB RAM, about 44% of one core average (`docker stats`) |
| Node (`kubectl top`) | 469m CPU (3%), 2644Mi (16%) |
| Requests / limits on node | CPU 2970m / 2825m, memory 2690Mi / 5538Mi |
| Heaviest pods | kube-apiserver 319Mi, jaeger 187Mi, loki 124Mi, prometheus 116Mi, adservice 90Mi |
| Pod restarts (online-boutique, observability, headlamp) | 0 |
| OOMKilled / CrashLoopBackOff | none now |
| Node pressure (memory, disk, PID) | none |

## 10. Problems found and how they were handled

1. **No `trace` cluster existed** and the repo was not on disk. I created the cluster (single, nothing deleted) and cloned the repo into `/home/suprithshetty/builds/trace`.
2. **cartservice and Jaeger CrashLoopBackOff**: host `fs.inotify.max_user_instances` was 128 ("too many open files"). Raised to 1024 (watches 524288) with sudo, persisted in `/etc/sysctl.d/99-kind-inotify.conf`. After restart both became Ready; no inotify errors remain in their logs.
3. **Storefront port-forward died when the frontend Pod was replaced** (`kubectl port-forward svc/...` pins to one Pod), which would have broken the demo during the pod-failure fault. Fixed with `scripts/pf_loop.sh` (auto-reconnect); verified through EXP-004.
4. First-start image pulls were slow (about 5 min) and produced transient readiness-probe warnings; all cleared.

## 11. Commands

### Start (everything)
```bash
cd /home/suprithshetty/builds/trace
docker start trace-control-plane 2>/dev/null   # only needed after a reboot; then wait about 1 min
kubectl config use-context kind-trace
scripts/demo_up.sh        # waits for pods, starts port-forwards, proxies, API, worker, UI; prints the Headlamp token
```
Then open the three URLs in section 1. The Headlamp sign-in wants the token printed at the end (or run `kubectl -n headlamp create token headlamp-viewer --duration=24h`).

### Stop (local processes only; the cluster and apps keep running)
```bash
scripts/demo_down.sh
# to stop the cluster node without deleting it:  docker stop trace-control-plane
```

### Inspect
```bash
kubectl -n online-boutique get deploy,rs,pods,svc -o wide
kubectl -n online-boutique get pods -w                       # watch while injecting a fault
kubectl -n online-boutique get events --sort-by=.lastTimestamp
kubectl -n online-boutique logs deploy/checkoutservice --tail=50
kubectl -n online-boutique describe pod -l app=frontend
kubectl top pods -n online-boutique
kubectl -n observability get pods
curl -s localhost:8000/api/v1/telemetry/kubernetes/workloads | python3 -m json.tool | head
curl -s localhost:8000/api/v1/telemetry/health | python3 -m json.tool | head -20
```

### Start a fault from the command line (the TRACE Admin Control Center does the same)
```bash
curl -s -X POST localhost:8000/api/v1/admin/experiments -H 'content-type: application/json' -d \
 '{"scenario":"pod_failure","target":"productcatalogservice","duration_s":60,"confirm":true,"confirm_target":"productcatalogservice","triggered_by":"judge-demo"}'
# scenarios: pod_failure | config_failure (frontend, recommendationservice, checkoutservice) | network_latency (+params delay_ms, downstream)
curl -s localhost:8000/api/v1/admin/experiments/EXP-00N        # status, rollback_status, recovery_status
curl -s -X POST localhost:8000/api/v1/admin/experiments/EXP-00N/rollback -H 'content-type: application/json' -d '{}'   # early rollback
```
Run **one fault at a time**. Wait for `status=completed` and `recovery_status=verified` before the next.

### Suggested presentation flow
1. Storefront: browse, add to cart, place an order. Headlamp: Workloads → Pods, namespace `online-boutique`.
2. TRACE Control Center: Pod failure on `productcatalogservice`. Headlamp shows one Pod terminate and a new one start; TRACE shows rollback and recovery verified.
3. TRACE: Configuration failure on `checkoutservice`. Headlamp shows the Pod Running while the storefront checkout returns 500. Open the TRACE incident and its evidence page.
4. TRACE: Network latency on `frontend` → `productcatalogservice`. Headlamp shows the extra container on the same Pod; storefront pages become slow.
5. Confirm all Pods are 1/1 before moving on.

## 12. Files changed or added (nothing committed or pushed)

Cloned repo at `/home/suprithshetty/builds/trace` (HEAD 0f2e779, submodule microservices-demo c7cb6d5 = v0.10.7). Local edits:

| File | Change |
|---|---|
| `backend/app/services/chaos.py` | `NS` reads `TRACE_KUBERNETES_NAMESPACE` instead of the literal `"default"` |
| `backend/app/services/prom.py` | PromQL namespace selectors follow the same setting |
| `backend/app/core/config.py` | the two aggregate PromQL defaults follow the namespace (model validator) |
| `infra/observability/60-otel-logs.yaml` | log path `/var/log/pods/online-boutique_*` |
| `infra/observability/70-otel-k8s-events.yaml` | events Role/RoleBinding/watch namespace `online-boutique` |
| `infra/chaos/rbac.yaml` | Role/RoleBinding in `online-boutique` |
| `infra/observability/90-enable-tracing.sh`, `rollback-tracing.sh`, `diagnose-telemetry.sh` | `-n online-boutique` (override with `APP_NS`) |
| `.env` (git-ignored) | `TRACE_KUBERNETES_NAMESPACE=online-boutique`, `TRACE_CHAOS_ENABLED=true` |
| new `infra/demo/*` | Headlamp values, read-only RBAC, metrics-server manifest |
| new `scripts/demo_up.sh`, `demo_down.sh`, `pf_loop.sh` | start/stop and self-restarting port-forwards |

The fault-injection logic itself (what each scenario does) is unchanged.

## 13. Known limitations

* **Gemini not tested** (no API key). Everything else in the pipeline runs without it.
* Topology: only 6 of 16 declared edges are proven by traces (section 6).
* Jaeger, Prometheus and Loki use `emptyDir`: telemetry is lost if their pods restart; Prometheus keeps 2 h, Loki 6 h.
* Detection takes up to about 30 to 90 s, so a brief fault such as a Pod kill may not create an incident. The config fault did (INC-005). Incident creation for the latency fault was not specifically observed.
* The payment service writes card numbers to stdout. Redaction protects Loki, TRACE and Gemini but not the raw log files on the kind node, and Headlamp's log viewer reads the raw logs. Test card data only.
* Single-node cluster, one replica per service: killing a Pod causes a real brief outage of that service. That is the point of the demo, but it is not high availability.
* Port-forwards, the proxies and the TRACE processes are laptop processes; they stop on logout or reboot (run `scripts/demo_up.sh` again).
* The kubectl proxy on :8002 can write to the cluster as `trace-chaos`; it listens on localhost only. Do not expose it.
* The Headlamp token expires after 24 h by default; re-run `scripts/demo_up.sh` or `kubectl create token`.
* `frontend-external` stays `<pending>` (no LoadBalancer on kind); the storefront is reached by port-forward instead.
* CPU and memory stress scenarios were not run.
