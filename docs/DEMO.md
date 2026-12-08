# TRACE demonstration script (about 10 minutes)

Verified result of this exact procedure: `docs/verification/FINAL_DEMO_READINESS_REPORT.md`, section "End-to-end demonstration".

## Before you start (2 minutes)

```bash
kubectl -n default get pods                          # 12 pods, all 1/1
curl -s localhost:8000/api/v1/health                 # {"status":"ok"}
curl -s localhost:8000/api/v1/incidents | python3 -c "import json,sys; print([i['id'] for i in json.load(sys.stdin)['items'] if i['status']!='resolved' and int(i['id'][4:])>=45])"   # [] = nothing still open from earlier runs
```

Open <http://127.0.0.1:3000>. Command Center should show every service Healthy. Wait until it does: a run right after an earlier fault starts from a disturbed baseline.

## Run it

Either click it (Experiments, Pod failure, target `cartservice`, 60 s, type the target to confirm) or run the scripted version, which also checks every step:

```bash
python3 scripts/demo_run.py            # pod_failure -> cartservice, about 6 minutes, exit code 0 when all ten steps pass
```

## What to point at

1. **Healthy**: Command Center, all 12 services Healthy, "Telemetry healthy".
2. **Fault**: the fault deletes the cartservice pod; Kubernetes recreates it. Nothing is simulated.
3. **Detection (about 10 to 25 s)**: the bell count rises and Command Center names the failing service. Open the incident: alerts list `cartservice replicas_available` (critical rule) and `pods_unready`, with the frontend/checkoutservice error rate as downstream symptoms.
4. **Origin**: "Likely origin: cartservice"; affected services are those that call it (structural hypothesis, labelled as such).
5. **Evidence (within about 2 minutes)**: Evidence tab, then the Evidence page: metrics, logs, traces and cluster events from four sources, each with a stable ID (`EV-001` ...), copy button, and the retrieval time.
6. **Rollback and recovery**: Experiments, History: status completed, rollback done, recovery verified.
7. **Service health**: the map returns to Healthy about 2.5 minutes after the last alert; the incident resolves by itself after 5 quiet minutes and 5 healthy checks (Recovery tab shows the timeline).

## If something looks off

* Services not all Healthy before you start: wait; open incidents from earlier faults need their quiet period.
* Experiment refused: another experiment is active (`/admin/status`), or `TRACE_CHAOS_ENABLED` is false.
* AI investigation shows "needs an AI model": expected; Gemini is out of scope for this build.
* Never restart the API while an experiment is running.
