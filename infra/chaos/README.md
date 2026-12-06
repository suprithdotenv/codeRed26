# Fault-injection permissions (RBAC)

The Admin Control Center never receives cluster-admin credentials, and the browser never talks to Kubernetes.

```
browser ──▶ TRACE API (validates, audits)  ──▶  kubectl proxy :8002  ──impersonates──▶  ServiceAccount trace-system/trace-chaos
                                                                                        │  (Role in infra/chaos/rbac.yaml)
                                                                                        ▼
                                                                                  Kubernetes API server (enforces RBAC)
```

The read-only path (`infra/run-proxy.sh`, :8001, rejects POST/PUT/PATCH/DELETE) is unchanged and is still used for all reads.
The write path (`infra/run-chaos-proxy.sh`, :8002) listens on localhost only and can do **only what the Role allows**:

| Resource | Verbs | Scope |
|---|---|---|
| `deployments`, `replicasets` | get, list | namespace `default` |
| `pods`, `services`, `events` | get, list | namespace `default` |
| `deployments` | **patch** | **only** the 10 named deployments: adservice, cartservice, checkoutservice, currencyservice, emailservice, frontend, paymentservice, productcatalogservice, recommendationservice, shippingservice |
| `pods` | delete | namespace `default` (pod names are generated, so this cannot be restricted by name; the controller only deletes pods of an approved target) |
| `pods/ephemeralcontainers` | patch, update | namespace `default` (network-latency fault) |

Not granted (verified with `kubectl auth can-i --as=system:serviceaccount:trace-system:trace-chaos`): `redis-cart` / `loadgenerator`
patches, any `observability` or `trace-system` access, `exec`, secrets, nodes, creating or deleting deployments, namespaces, RBAC.

## Install / verify / remove

```bash
kubectl apply -f infra/chaos/rbac.yaml
S=--as=system:serviceaccount:trace-system:trace-chaos
kubectl auth can-i patch deployments/frontend $S            # yes
kubectl auth can-i patch deployments/redis-cart $S          # no
kubectl auth can-i delete deployments/frontend $S           # no
kubectl auth can-i create pods --subresource=exec $S        # no
kubectl delete -f infra/chaos/rbac.yaml                     # remove the identity entirely
```

## Defence in depth

1. **TRACE API** accepts only predefined scenarios, approved services, range-checked parameters, `confirm=true` and the typed service name; unknown JSON fields are rejected; mutations return 403 unless `TRACE_CHAOS_ENABLED=true`.
2. **Controller** never builds a command from caller text. The only shell script (latency) interpolates integers and a validated IP.
3. **RBAC** independently stops writes to anything outside the Role even if the controller were wrong.
4. **Proxy** is localhost-only. Do not expose port 8002.
