# Admin Control Center

`/admin` in the TRACE UI lets an engineer run **predefined, reversible** faults against Online Boutique, watch TRACE detect them from real telemetry, and restore the cluster. It accepts no commands, no YAML and no free-form Kubernetes access.

## Run

```bash
kubectl apply -f infra/chaos/rbac.yaml        # once: least-privilege identity (see infra/chaos/README.md)
echo 'TRACE_CHAOS_ENABLED=true' >> .env       # mutations are refused unless this is set
scripts/run_all.sh                             # read proxy :8001, write proxy :8002, API :8000, worker, UI :3000
# open http://127.0.0.1:3000/admin
scripts/stop_all.sh
```

## What the page shows

The page is called **Control center** in the UI and is split into four tabs so that configuring, running and recovering never share a screen.

* **Run an experiment** – choose a fault, then set the target and bounded parameters. The panel states *what it will do* and *how it is undone*. *Review and inject* opens a confirmation dialog (typed service name plus acknowledgement). Injection is disabled, with the reason shown, while another experiment is active, the target is not healthy, or a value is out of range.
* **Live run** (replaces the first tab while an experiment is active, and a banner links to it from other tabs) – a four-phase track (inject, watch TRACE, roll back, verify recovery), a countdown to the automatic rollback, *Stop and roll back now* or *Retry rollback*, what TRACE has noticed (read from stored alerts) and the controller's step log.
* **History** – one row per experiment; expand for parameters, the step log, Kubernetes events and the alerts TRACE raised, each linked to its incident.
* **Cluster** – node readiness, pods, restarts and per-deployment state. `redis-cart` and `loadgenerator` are shown as *protected*.
* **Audit log** – every start, rejection, rollback and finalization.

## Scenarios

| Scenario | What is changed | Params (range) | Max | Rollback |
|---|---|---|---|---|
| Pod failure | deletes one pod of the target | – | 180 s | none needed; recovery verified |
| CPU stress (limit throttling) | lowers the container CPU limit/request | `cpu_limit_m` 5–100 | 300 s | original requests/limits restored |
| Memory stress (low limit) | lowers the container memory limit/request | `memory_limit_mi` 16–128 | 300 s | original requests/limits restored |
| Network latency | `tc netem` delay on traffic to ONE downstream service, via a short-lived self-cleaning container | `delay_ms` 50–1000, `downstream` (a topology callee) | 300 s | container removes the rule when the duration ends; early stop recreates the pod |
| Configuration failure | points one dependency address at a non-existent host (frontend: `CURRENCY_SERVICE_ADDR`; recommendationservice: `PRODUCT_CATALOG_SERVICE_ADDR`; checkoutservice: `PAYMENT_SERVICE_ADDR`) | – | 300 s | original env entry restored |

Honest notes on the scenarios:

* *CPU stress* throttles the service itself; it does **not** burn node CPU. It cannot raise a limit, only lower it below the current one.
* *Memory stress* can only lower memory. With a rolling update the old pod usually keeps serving while the new one is OOM-killed, so user traffic may be unaffected; the fault is visible as restarts/`OOMKilled`, not as latency. Crash-loop back-off means the restart rule needs a longer window (default 240 s).
* *Network latency* is limited to targets that have a downstream in the topology (frontend, checkoutservice, recommendationservice) and needs outbound internet once to pull `alpine` and install `iproute2-tc` inside the throw-away container.
* *Configuration failure* is only offered for the three services with a verified predefined fault; other services are not offered.

## Safety model

* One active experiment at a time. `rollback_failed` keeps blocking new experiments until it is rolled back.
* Hard deadline per experiment, enforced by a watchdog thread (also after a backend restart): `running` past `deadline_at` → automatic rollback.
* The pre-fault state is snapshotted into the experiment row **before** anything changes (and mirrored as `trace.dev/*` annotations on the deployment), so rollback does not depend on the injection having succeeded. Restore patches are idempotent.
* Only healthy targets are accepted; only the approved services; never TRACE itself, `observability`, `redis-cart`, `loadgenerator`.
* Failed rollbacks are retried (5 automatic attempts); then the UI shows *Roll back* for a manual retry.
* Recovery = deployment `ready == updated == total == desired` and observed generation current, within `TRACE_CHAOS_RECOVERY_TIMEOUT_S` (180 s). If not reached the experiment is `rollback_failed`/`unverified`, never reported as recovered.

## How an experiment relates to detection

TRACE's worker and incident manager are untouched. After rollback the controller reads stored alerts and reports honestly:

* **new** – an alert first raised inside the window, with a measured delay;
* **re-observed** – the detector kept firing an alert that was already open (the incident manager de-duplicates it, so no new row is written). Real detection activity, but no delay can be measured;
* neither – "no alert", shown as measured (the fault may be too mild/short for the detector).

Only alerts on the target or its direct callers count, and only up to 60 s after rollback. The summary stays live for 100 s after rollback and is then frozen. A hand-submitted (manual) incident is never counted as detection. Because incidents group by dependency and time (`TRACE_GROUPING_WINDOW_S`, 600 s), back-to-back experiments often land in an open incident and show *re-observed*.

## API (`/api/v1/admin`)

| Method & path | Purpose |
|---|---|
| `GET /status` | `chaos_enabled`, active experiment |
| `GET /scenarios` | catalog: scenarios, bounds, targets, downstream options, excluded services |
| `GET /cluster` | nodes, pods (failed, restarts), services, active experiment |
| `GET /services` | service + pod status |
| `POST /experiments` | start. Body: `scenario`, `target`, `duration_s`, `params`, `confirm:true`, `confirm_target` (= target), `triggered_by`. Unknown fields → 422 |
| `GET /experiments`, `GET /experiments/{id}` | history / one experiment (steps, events, detection) |
| `POST /experiments/{id}/stop` | stop a running experiment and roll back (202) |
| `POST /experiments/{id}/rollback` | roll back (also retries a failed rollback) (202) |
| `GET /audit` | audit trail |

Errors: `403` injection disabled · `404` unknown experiment · `409` conflict / unhealthy target / already finished · `422` invalid request · `502/503` Kubernetes API error/unreachable.

## Restoring the cluster by hand

If TRACE is down and an experiment is stuck, the snapshot is on the deployment itself:

```bash
kubectl get deploy -n default -o jsonpath='{range .items[?(@.metadata.annotations.trace\.dev/experiment)]}{.metadata.name}{"  "}{.metadata.annotations.trace\.dev/experiment}{"\n"}{end}'
kubectl get deploy <svc> -o jsonpath='{.metadata.annotations.trace\.dev/original}'   # original resources / env entry
kubectl rollout undo deployment/<svc>                                                # simplest: back to the previous revision
kubectl apply -f infra/backup/$(cat infra/backup/LATEST)/<svc>.yaml                  # or reapply the pre-Phase-2 manifest
kubectl delete pod -l app=<svc>                                                      # clears a leftover netem rule
```

Everything at once: `kubectl apply -f infra/backup/$(cat infra/backup/LATEST)/all-default.yaml`.
