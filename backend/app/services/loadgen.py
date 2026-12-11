"""Load generator status: what the Online Boutique `loadgenerator` is configured to do and what it is actually doing.

The load generator is Locust running scripted "shopper" tasks (browse, set currency, add to cart, view cart, check out) against the
storefront from inside the cluster. It is SIMULATED traffic, not real people. Everything below is read, never assumed:

    configuration   the Deployment's environment (FRONTEND_ADDR, USERS, RATE) through the read-only Kubernetes API
    activity        the pod's phase and Locust's own statistics table, read from the pod log
    confirmation    what Prometheus independently measures at the frontend (request rate from span metrics)

Nothing here changes the workload."""
from __future__ import annotations

import re
from datetime import datetime, timezone
from urllib.parse import quote

from app.core.config import Settings
from app.telemetry.http import ReadOnlyHttp, SourceError, describe, join

ROW = re.compile(r"^\s*(?P<method>GET|POST|PUT|DELETE|PATCH)\s+(?P<name>\S+)\s+(?P<reqs>\d+)\s+(?P<fails>\d+)\((?P<pct>[\d.]+)%\)\s*\|\s*"
                 r"(?P<avg>\d+)\s+(?P<min>\d+)\s+(?P<max>\d+)\s+(?P<med>\d+)\s*\|\s*(?P<rps>[\d.]+)\s+(?P<fps>[\d.]+)")
AGG = re.compile(r"^\s*Aggregated\s+(?P<reqs>\d+)\s+(?P<fails>\d+)\((?P<pct>[\d.]+)%\)\s*\|\s*(?P<avg>\d+)\s+(?P<min>\d+)\s+(?P<max>\d+)\s+(?P<med>\d+)\s*\|\s*(?P<rps>[\d.]+)\s+(?P<fps>[\d.]+)")
NOTE = ("Simulated traffic: Locust runs scripted shoppers. These are not real people, and the request counts are not customer numbers.")


def parse_locust(log: str) -> dict | None:
    """The most recent Locust statistics table in a log tail: per-endpoint rows and the Aggregated row. None if no table is present."""
    rows: dict[str, dict] = {}
    agg = None
    for line in log.splitlines():
        m = AGG.match(line)
        if m:
            agg = m.groupdict()
            continue
        m = ROW.match(line)
        if m:
            rows[f"{m['method']} {m['name']}"] = m.groupdict()          # a later table overwrites an earlier one
    if agg is None:
        return None
    n = lambda d, k: float(d[k])    # noqa: E731
    return {
        "requests_total": int(agg["reqs"]), "failures_total": int(agg["fails"]), "failure_pct": n(agg, "pct"),
        "avg_ms": n(agg, "avg"), "median_ms": n(agg, "med"), "max_ms": n(agg, "max"), "current_rps": n(agg, "rps"),
        "endpoints": sorted(({"method": r["method"], "name": r["name"], "requests": int(r["reqs"]), "failures": int(r["fails"]),
                              "avg_ms": n(r, "avg"), "rps": n(r, "rps")} for r in rows.values()), key=lambda e: -e["requests"]),
        "source": "Locust's own statistics table, read from the pod log",
    }


def _frontend_rate(s: Settings, http: ReadOnlyHttp) -> dict:
    q = 'sum(rate(traces_span_metrics_calls_total{service_name="frontend",span_kind="SPAN_KIND_SERVER",span_name!~".*[Hh]ealth.*"}[1m]))'
    try:
        body = http.get_json(join(s.prometheus_url, "/api/v1/query"), {"query": q})
        res = body.get("data", {}).get("result", [])
        if not res:
            return {"state": "empty", "rps": None, "query": q, "detail": "Prometheus has no frontend request samples"}
        return {"state": "ok", "rps": float(res[0]["value"][1]), "query": q, "source": "Prometheus span metrics (frontend, health checks excluded)"}
    except (SourceError, Exception) as e:   # noqa: BLE001 - any failure is reported, never turned into 0
        return {"state": "error", "rps": None, "query": q, "detail": f"Prometheus did not answer ({describe(e)})"}


def status(s: Settings, *, http: ReadOnlyHttp | None = None, now: datetime | None = None) -> dict:
    now = now or datetime.now(timezone.utc)
    out: dict = {"checked_at": now, "note": NOTE, "state": "unavailable", "errors": []}
    if not s.kubernetes_enabled:
        out["errors"].append("Kubernetes access is disabled (TRACE_KUBERNETES_ENABLED=false), so the load generator cannot be inspected.")
        return out
    own = http is None
    http = http or ReadOnlyHttp(timeout=6.0)
    ns, base = s.kubernetes_namespace, s.kubernetes_url
    try:
        try:
            dep = http.get_json(join(base, f"/apis/apps/v1/namespaces/{ns}/deployments/loadgenerator"))
        except Exception as e:  # noqa: BLE001
            out["errors"].append(f"Deployment `loadgenerator` could not be read ({describe(e)}).")
            return out
        ctr = next((c for c in dep["spec"]["template"]["spec"]["containers"] if c["name"] == "main"), dep["spec"]["template"]["spec"]["containers"][0])
        env = {e["name"]: e.get("value") for e in ctr.get("env", []) if "value" in e}
        out["config"] = {"target": env.get("FRONTEND_ADDR"), "users": int(env["USERS"]) if str(env.get("USERS", "")).isdigit() else None,
                         "spawn_rate_per_s": float(env["RATE"]) if env.get("RATE") not in (None, "") else None, "image": ctr.get("image"),
                         "replicas": dep["spec"].get("replicas"), "resources": ctr.get("resources", {}), "source": "Deployment environment (read-only Kubernetes API)"}
        try:
            pods = http.get_json(join(base, f"/api/v1/namespaces/{ns}/pods"), {"labelSelector": "app=loadgenerator"}).get("items", [])
        except Exception as e:  # noqa: BLE001
            pods = []
            out["errors"].append(f"Pods could not be listed ({describe(e)}).")
        pod = next((p for p in pods if p["status"].get("phase") == "Running"), pods[0] if pods else None)
        if pod is None:
            out["state"] = "not_running"
            out["errors"].append("No load generator pod exists.")
            return out
        cs = next((c for c in pod["status"].get("containerStatuses", []) if c["name"] == "main"), {})
        out["pod"] = {"name": pod["metadata"]["name"], "phase": pod["status"].get("phase"), "ready": bool(cs.get("ready")),
                      "restarts": cs.get("restartCount", 0), "started_at": pod["status"].get("startTime")}
        running = pod["status"].get("phase") == "Running" and bool(cs.get("ready"))
        out["state"] = "running" if running else "not_running"
        if running:
            try:
                r, _ = http.get(join(base, f"/api/v1/namespaces/{ns}/pods/{quote(pod['metadata']['name'])}/log"), {"container": "main", "tailLines": 80})
                out["locust"] = parse_locust(r.text)
                if out["locust"] is None:
                    out["errors"].append("The pod log holds no Locust statistics table yet (it prints one every few seconds once users have spawned).")
            except Exception as e:  # noqa: BLE001
                out["errors"].append(f"Pod log could not be read ({describe(e)}).")
        out["observed_by_prometheus"] = _frontend_rate(s, http)
        return out
    finally:
        if own:
            http.close()
