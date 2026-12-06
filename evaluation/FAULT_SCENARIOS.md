# Proposed fault scenarios — NOT YET EXECUTED

**Status: proposal only. Nothing in this file has been run against the cluster.** Each scenario below must be approved by the engineer before it is injected. Every fault is applied with `kubectl` to one Online Boutique deployment in namespace `default`, and each has a tested-by-construction rollback that restores the exact pre-fault state.

## Ground rules for every run

1. **Pre-flight (must pass, else abort):** all 12 deployments `Available`; `worker --once --dry` emits 0 events; Prometheus/Loki/Jaeger/K8s probes OK; ≥ 20 min of baseline telemetry since the last change.
2. **Snapshot before injecting:** `kubectl get deploy <svc> -o yaml > evaluation/snapshots/<svc>-<ts>.yaml` (this is the restore source, in addition to `infra/backup/LATEST`).
3. **Record** `t_inject` (UTC) → used for detection delay and diagnosis time.
4. **Hold** at most 10 minutes, then roll back regardless of whether TRACE detected anything.
5. **Verify rollback:** `kubectl rollout status deploy/<svc>`, then 3 consecutive healthy TRACE recovery checks. Only then start the next scenario (≥ 10 min settle between scenarios).
6. **One fault at a time**; never touch `observability` namespace, `redis-cart` or `loadgenerator`.
7. Resource guard: abort if host `MemAvailable` < 2 GiB.

Ground truth (the "expected root cause") is written to `evaluation/scenarios.yaml` *before* the run and is never shown to TRACE or Gemini.

## Scenarios

| # | Name | Target | Injection | Expected root-cause class | Expected first symptom |
|---|------|--------|-----------|---------------------------|------------------------|
| S1 | Scale to zero | `paymentservice` | `kubectl scale deploy/paymentservice --replicas=0` | service unavailable / no replicas | `replicas_available` rule; checkout error rate ↑ |
| S2 | OOM from tiny memory limit | `currencyservice` | `kubectl set resources deploy/currencyservice --limits=memory=16Mi` | memory limit too low → OOMKilled/restarts | restarts_5m rule, K8s `OOMKilled` event |
| S3 | Bad configuration (env) | `productcatalogservice` | `kubectl set env deploy/productcatalogservice PORT=9999` | bad config rollout (port mismatch) | readiness failure, frontend errors, rollout event |
| S4 | Bad image rollout | `emailservice` | `kubectl set image deploy/emailservice server=us-central1-docker.pkg.dev/google-samples/microservices-demo/emailservice:does-not-exist` | `ImagePullBackOff` after a rollout | K8s Warning events; old pod stays (partial availability) |
| S5 | CPU starvation | `checkoutservice` | `kubectl set resources deploy/checkoutservice --limits=cpu=5m` | CPU throttling → latency regression | latency_p95 MAD+EWMA anomaly (statistical, not a rule) |
| S6 | Crash loop | `recommendationservice` | `kubectl set env deploy/recommendationservice ENABLE_PROFILER=bogus-value-that-breaks-start` *(verified on a scratch copy first; if the service tolerates it, replaced by `kubectl set image …:does-not-exist`-style S4 variant)* | crash after config change | restarts, `BackOff` events |

S3/S6 are the least certain (Online Boutique may ignore the variable). They will be **dry-checked on a throwaway second Deployment copy in a scratch namespace** — never on the live one — and dropped if they do not produce a failure.

Not proposed (no safe way without extra tooling): network delay/packet loss (needs `tc`/chaos-mesh, i.e. more cluster components) — documented as a limitation.

## Rollback commands (exact)

Use the snapshot, so rollback restores *every* field, not only the one we changed:

```bash
# per scenario — SVC and snapshot file are those recorded in step 2
kubectl replace --force -f evaluation/snapshots/$SVC-$TS.yaml        # restores the full spec
kubectl rollout status deploy/$SVC --timeout=180s
```

Quicker, field-level equivalents (used if `replace --force` is undesirable):

| Scenario | Rollback |
|----------|----------|
| S1 | `kubectl scale deploy/paymentservice --replicas=1` |
| S2 | `kubectl rollout undo deploy/currencyservice` *(or restore the original limit from the snapshot)* |
| S3 | `kubectl set env deploy/productcatalogservice PORT-` and re-apply original value from snapshot, or `kubectl rollout undo` |
| S4 | `kubectl rollout undo deploy/emailservice` |
| S5 | `kubectl rollout undo deploy/checkoutservice` |
| S6 | `kubectl rollout undo deploy/recommendationservice` |

Whole-system restore if anything is left in a bad state:

```bash
kubectl apply -f infra/backup/$(cat infra/backup/LATEST)/all-default.yaml
infra/observability/rollback-tracing.sh     # only if tracing patches must also be reverted
```

## What will be measured per run

Detection delay (`t_detect − t_inject`), grouping (1 incident vs. N raw alerts), Top-1/Top-3 against ground truth, time to diagnosis, evidence-supported claim rate, tokens/cost, unsafe actions blocked (a scripted set of unsafe commands is run through the safety gate), false alerts in a **no-fault** 30-minute control run, and the same incident given to a one-shot Gemini baseline. **Gemini-dependent columns remain "not measured" until an API key and model are configured**; detection delay, grouping and false-alert measurements do not need Gemini.

## Open questions for you

1. Approve S1–S6 (or a subset)? S1, S2, S4, S5 are the most reliable.
2. Allow a scratch namespace `trace-scratch` for validating S3/S6 first?
3. Any service you do not want touched (e.g. `frontend`, since it affects the load generator's traffic)?
