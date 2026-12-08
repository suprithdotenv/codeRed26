#!/usr/bin/env python3
"""Reproducible fault-to-recovery demonstration against a running TRACE stack. Standard library only.

    python3 scripts/demo_run.py [--scenario pod_failure] [--target cartservice] [--duration 60]

It uses the same Admin API as the UI (so every guard applies: confirmation, allow-listed target, one experiment at a time), then
reports what TRACE actually detected. Nothing is simulated or injected into the database. Exit code 0 = every step passed.
"""
import argparse, json, subprocess, sys, time, urllib.error, urllib.request

ap = argparse.ArgumentParser()
ap.add_argument("--api", default="http://127.0.0.1:8000/api/v1")
ap.add_argument("--scenario", default="pod_failure")
ap.add_argument("--target", default="cartservice")
ap.add_argument("--duration", type=int, default=60)
ap.add_argument("--token", default="")
a = ap.parse_args()
steps: list[tuple[str, bool, str]] = []


def call(path, method="GET", body=None):
    h = {"content-type": "application/json", **({"authorization": f"Bearer {a.token}"} if a.token else {})}
    req = urllib.request.Request(a.api + path, method=method, data=json.dumps(body).encode() if body is not None else None, headers=h)
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            return json.load(r)
    except urllib.error.HTTPError as e:
        return {"_http": e.code, "_body": e.read().decode()[:300]}


def step(name, ok, detail=""):
    steps.append((name, bool(ok), detail))
    print(f"[{'PASS' if ok else 'FAIL'}] {name}" + (f": {detail}" if detail else ""), flush=True)
    return ok


def not_ready():
    out = subprocess.run(["kubectl", "-n", "default", "get", "pods", "--no-headers"], capture_output=True, text=True).stdout.splitlines()
    return [l.split()[0] for l in out if l.split() and l.split()[1].split("/")[0] != l.split()[1].split("/")[1]]


def health():
    return {n["id"]: n["health"] for n in call("/topology")["nodes"]}


# 1. healthy system
h0 = health(); bad = {k: v for k, v in h0.items() if v != "healthy"}
if not (step("1 services healthy before the fault", not bad and not not_ready(), f"{len(h0)} services" if not bad else f"not healthy: {bad} {not_ready()}")
        and step("   no experiment active, fault injection enabled", call("/admin/status")["active_experiment"] is None and call("/admin/status")["chaos_enabled"])):
    sys.exit("pre-flight failed: fix the stack first (docs/DEPLOYMENT.md section 2)")
known = {i["id"] for i in call("/incidents")["items"]}
# 2. inject
e = call("/admin/experiments", "POST", {"scenario": a.scenario, "target": a.target, "duration_s": a.duration, "params": {}, "confirm": True,
                                         "confirm_target": a.target, "triggered_by": "demo-run"})
if not step("2 fault injected", "id" in e, f"{e.get('id')} {a.scenario} -> {a.target}" if "id" in e else str(e)):
    sys.exit(1)
eid = e["id"]; t0 = time.time()
# 3-8. wait for the experiment to finish and recovery to be judged
while True:
    time.sleep(10); e = call(f"/admin/experiments/{eid}")
    if e["status"] not in ("pending", "running", "stopping", "rolling_back") and (e["recovery_status"] != "pending" or time.time() - t0 > a.duration + 480):
        break
d = e.get("detection") or {}
step("3 telemetry + anomaly detection", d.get("detected"), f"first alert {d.get('first_alert_delay_s')} s after injection; alerts: " + ", ".join(sorted({f"{x['service']}.{x['metric']}" for x in d.get("alerts", [])})))
ids = [i for i in (e.get("incident_ids") or [])]
inc = call(f"/incidents/{ids[0]}") if ids else {}
step("4 incident created", bool(ids), f"{ids} ({'new' if ids and ids[0] not in known else 'existing incident extended'})")
step("5 correct origin identified", inc.get("service") == a.target, f"origin {inc.get('service')} (expected {a.target}); related {inc.get('related_services')}; severity {inc.get('severity')}")
# evidence is collected incrementally as the incident grows (metrics and cluster events first, logs and traces as they are indexed)
for _ in range(16):
    ev = call(f"/incidents/{ids[0]}/evidence") if ids else {"evidence": []}
    if len({r["source"] for r in ev["evidence"]}) >= 4:
        break
    time.sleep(10)
by: dict[str, int] = {}
for r in ev["evidence"]:
    by[r["source"]] = by.get(r["source"], 0) + 1
evids = [r["evidence_id"] for r in ev["evidence"]]
step("6 evidence collected automatically", len(by) >= 3 and a.target in {r.get("service") for r in ev["evidence"]}, f"{len(evids)} records {by}")
step("7 stable evidence IDs", bool(evids) and len(set(evids)) == len(evids) and all(x.startswith("EV-") for x in evids), f"{evids[:3]}... e.g. open /evidence?incident={ids[0] if ids else ''}")
step("8 rollback", e["rollback_status"] == "done", e["rollback_status"])
step("9 recovery verified", e["status"] in ("completed", "stopped") and e["recovery_status"] == "verified", f"{e['status']} / {e['recovery_status']}")
for _ in range(30):                      # the map follows incidents that are still receiving alerts, so it clears a couple of minutes after the fault
    time.sleep(10); h1 = health()
    if h1.get(a.target) == "healthy" and all(v == "healthy" for v in h1.values()):
        break
step("10 service health updated", h1.get(a.target) == "healthy" and not not_ready(), f"{a.target}: {h0.get(a.target)} -> {h1.get(a.target)}; not-ready pods now: {not_ready()}")
print(f"\nOpen the UI: /incidents/{ids[0] if ids else ''} and /evidence?incident={ids[0] if ids else ''}")
print(f"Automatic recovery then resolves the incident after its quiet period (default 300 s) plus 5 healthy checks; watch /incidents/{ids[0] if ids else ''}.")
sys.exit(0 if all(ok for _, ok, _ in steps) else 1)
