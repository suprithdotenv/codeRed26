"""Run ONE fault experiment through the Admin API and record real telemetry around it.

    python evaluation/live_experiment.py <scenario> <target> <duration_s> ['{"param": 1}']

Prints a compact timeline (Prometheus latency / error rate / restarts for the target, Kubernetes pod state) and the
final experiment record. Nothing is simulated: every number comes from the live Prometheus and Kubernetes APIs.
Requires the stack from scripts/run_all.sh and TRACE_CHAOS_ENABLED=true.
"""
import json
import sys
import time
from urllib.parse import quote

import httpx

API = "http://127.0.0.1:8000/api/v1/admin"
PROM = "http://127.0.0.1:8001/api/v1/namespaces/observability/services/prometheus:9090/proxy/api/v1/query"
SM = 'service_name="{s}",span_kind="SPAN_KIND_SERVER",span_name!~".*[Hh]ealth.*"'
Q = {
    "p95_ms": 'histogram_quantile(0.95, sum by (le)(rate(traces_span_metrics_duration_milliseconds_bucket{%s}[1m])))' % SM,
    "err_pct": '100 * (sum(rate(traces_span_metrics_calls_total{%s,status_code="STATUS_CODE_ERROR"}[1m])) or vector(0))'
               ' / sum(rate(traces_span_metrics_calls_total{%s}[1m]))' % (SM, SM),
    "rps": 'sum(rate(traces_span_metrics_calls_total{%s}[1m]))' % SM,
    "restarts": 'sum(kube_pod_container_status_restarts_total{namespace="default",pod=~"{s}-.*"})',
}


def prom(q: str, svc: str):
    q = q.replace("{s}", svc)
    try:
        r = httpx.get(PROM, params={"query": q}, timeout=10).json()["data"]["result"]
        return round(float(r[0]["value"][1]), 2) if r and r[0]["value"][1] not in ("NaN",) else None
    except Exception:
        return None


def prom_sample(svc: str) -> dict:
    out = {}
    for k, v in Q.items():
        out[k] = prom(v.replace('service_name="{s}"', f'service_name="{svc}"'), svc)
    return out


def main():
    scenario, target, duration = sys.argv[1], sys.argv[2], int(sys.argv[3])
    params = json.loads(sys.argv[4]) if len(sys.argv) > 4 else {}
    print(f"baseline  {target}: {prom_sample(target)}")
    r = httpx.post(f"{API}/experiments", json={"scenario": scenario, "target": target, "duration_s": duration, "params": params,
                                              "confirm": True, "confirm_target": target, "triggered_by": "verification-suite"}, timeout=30)
    print("start ->", r.status_code)
    if r.status_code != 201:
        print(r.text)
        sys.exit(1)
    exp = r.json()
    eid = exp["id"]
    print("applied:", exp["applied"])
    t0 = time.time()
    last = {}
    while True:
        time.sleep(10)
        last = httpx.get(f"{API}/experiments/{eid}", timeout=15).json()
        pods = httpx.get(f"{API}/services", timeout=15).json()["services"]
        pod = next(s for s in pods if s["service"] == target)
        print(f"t+{int(time.time()-t0):>3}s {last['status']:<12} rb={last['rollback_status']:<11} rec={last['recovery_status']:<8} "
              f"| {prom_sample(target)} | pods={[(p['phase'], 'R' if p['ready'] else 'NR', p['restarts'], p['reason']) for p in pod['pods']]}")
        if last["status"] in ("completed", "stopped", "failed", "rollback_failed"):
            break
        if time.time() - t0 > duration + 400:
            print("TIMEOUT waiting for experiment to finish")
            break
    print("\nFINAL", json.dumps({k: last[k] for k in ("id", "scenario", "target", "status", "rollback_status", "recovery_status", "planned_duration_s",
                                                      "actual_duration_s", "incident_ids", "result", "error")}, indent=1))
    print("detection:", json.dumps(last["detection"], indent=1)[:1200])
    print("k8s events:", len(last["k8s_events"]))
    for e in last["k8s_events"][:14]:
        print("  ", e["at"][11:19], e["type"], e["reason"], e["object"], "-", e["message"][:90])
    print("steps:")
    for s in last["steps"]:
        print("  ", s["t"][11:19], s["msg"][:160])


if __name__ == "__main__":
    main()
