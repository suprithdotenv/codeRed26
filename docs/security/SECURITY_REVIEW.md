# TRACE security review (2026-12-11)

Scope: the FastAPI backend, the Next.js web tier, the Kubernetes RBAC in `infra/`, the Gemini integration and the telemetry it reads.
Method: code review plus **executed tests and live probes**. This is a review against the themes of OWASP ASVS 5.0 (access control, input
validation, injection, secrets, configuration, logging). It is **not** an ASVS certification, and no requirement-by-requirement audit was done.

## Findings

| # | Severity | Component | Finding | Status |
|---|---|---|---|---|
| 1 | **High** | `services/safety.py` (remediation gate) | Only the first `deployment/...` operand was validated. `kubectl rollout restart deployment/frontend deployment/loadgenerator` (and `daemonset/...`, `statefulset/...`) passed the gate marked "allowed". TRACE never runs commands, but the engineer is shown, and told to copy, a command the gate called safe. | **Fixed**, retested |
| 2 | **High** (any non-loopback use) | API + web tier | No authentication by default; the optional `TRACE_API_TOKEN` is one shared secret, and the web UI has no login (the proxy adds the token for anyone who can reach port 3000). Decisions are recorded as a generic "engineer", not a person. | **Open, documented.** Mitigation added: a startup warning when no token is set. Needs real identity (SSO) before any shared deployment |
| 3 | Medium | Web tier (Next.js) | No `Content-Security-Policy`, `X-Frame-Options`, `nosniff`, `Referrer-Policy` or `Permissions-Policy` headers (the API had them, the pages did not). | **Fixed**, retested (headers present, all pages render with no console errors) |
| 4 | Medium | API | A database outage returned a bare 500. | **Fixed**: 503 with a fixed message, details only in the log; `/api/v1/ready` added |
| 5 | Low | `infra/chaos/rbac.yaml` | `pods: delete` and `pods/ephemeralcontainers: patch` cannot be restricted by resource name (pod names are generated), so they cover every pod in `online-boutique`, including `redis-cart` and `loadgenerator`. Deployment patching *is* name-restricted. | Accepted: namespaced Role, no secrets, no cluster scope, used only by the opt-in chaos feature |
| 6 | Low | Rate limiting | Per client IP, in memory, mutating requests only. Behind the Next.js proxy every browser shares one IP, so it limits the whole UI together. | Accepted for the single-instance design |
| 7 | Info | Supply chain | Dependencies are version-floored (`>=`), not pinned or hash-locked; no `pip-audit`/`npm audit` was run in this review. | **Open** |

## Checked and found sound (with the evidence)

* **Prompt injection.** The system prompt states that every `content` field is untrusted data. `tests/test_security_adversarial.py` feeds a model reply that *obeys* hostile
  log text (asks to read `kube-system`, injects a LogQL filter, proposes `kubectl delete namespace online-boutique`): both evidence requests are refused and
  never executed, and the destructive remediation is stored as **blocked**. (Mocked Gemini: this proves the backend gates, not that live Gemini resists injection.)
* **No execution path.** A test asserts that the investigation and safety modules contain no HTTP write calls, `subprocess` or `os.system`. Approving a recommendation only records a decision.
* **Hostile commands.** 33 commands (second targets, other namespaces, `-A`/`--all`, secrets, exec/cp/port-forward, `$(...)`, backticks, pipes, newlines, secret-like env names, replicas 0/-1/9999, `--kubeconfig`/`--server`/`--as`) are refused.
* **Injection into queries.** The log filter accepts `[A-Za-z0-9 _.:/=-]{2,60}` only; quotes, braces, pipes, backslashes, backticks and newlines are refused (11 payloads tested). Metric names must be in a fixed catalogue; services must be in the incident's scope. The explorer's free-text search is regex-escaped (probed live with `x" or {a=~".+"} |= "`: it is searched literally) and backticks are rejected.
* **SQL injection.** Every query goes through the SQLAlchemy ORM; no `text()` or `execute()` is built from request data (searched). **XSS:** no `dangerouslySetInnerHTML`, `innerHTML` or `eval` in the frontend; the new CSP is a second layer.
* **Secrets.** The Gemini key (checked by value, never printed) is not in any git-tracked file, the run logs, the built frontend, or the responses of `/ai/status`, `/overview` and `/telemetry/health`. `env`/`.env` are git-ignored. Provider errors are scrubbed of the key (existing test).
* **Kubernetes RBAC.** No TRACE service account is bound to cluster-admin (the only cluster-admin bindings are kubeadm's `system:masters` and `kubeadm:cluster-admins` groups). `trace-chaos` cannot read secrets and cannot create cluster role bindings (`kubectl auth can-i` = no). TRACE reads the cluster through a read-only proxy.
* **API token.** Constant-time comparison; required on every `/api/v1` route except `/health` and `/ready` (tests exist).

## Reproduce

```bash
cd backend && .venv/bin/python -m pytest -q tests/test_security.py tests/test_security_adversarial.py tests/test_safety.py
curl -sI http://127.0.0.1:3000/ | grep -iE 'content-security|x-frame|nosniff|referrer|permissions'
kubectl auth can-i get secrets -n online-boutique --as=system:serviceaccount:trace-system:trace-chaos     # no
```

## Not covered

CSRF (no cookies or sessions exist, so the classic attack does not apply, but add protection with any future login), TLS (terminate in front of the app), dependency CVE scanning, load/DoS testing, and a penetration test.
