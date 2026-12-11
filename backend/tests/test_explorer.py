"""Live Telemetry Explorer: the data-integrity rules. The upstream payloads below are test fixtures that stand in for
Prometheus, Loki and Jaeger HTTP responses so each rule can be checked in isolation; the real integrations are verified
separately against the running cluster (see docs/verification/LIVE_TELEMETRY_EXPLORER.md)."""
import json
from datetime import datetime, timedelta, timezone

import httpx
import pytest
from fastapi.testclient import TestClient

from app.api.v1 import routes_explorer
from app.core.config import get_settings
from app.main import app
from app.telemetry import explorer as ex
from app.telemetry.config import TelemetryConfig
from app.telemetry.http import ReadOnlyHttp

NOW = datetime(2026, 12, 10, 12, 0, tzinfo=timezone.utc)
CFG = TelemetryConfig(untraced_services={"cartservice": "no OpenTelemetry code in v0.10.7"}, quiet_log_services={"redis-cart": "logs only at start-up"})
S = get_settings()
SERVICES = ["frontend", "cartservice", "checkoutservice"]


def mock(handler) -> ReadOnlyHttp:
    return ReadOnlyHttp(transport=httpx.MockTransport(handler))


def prom_range(values):
    return {"status": "success", "data": {"resultType": "matrix", "result": [{"metric": {}, "values": values}] if values is not None else []}}


# ---------------------------------------------------------------- metrics

def test_metric_panel_zero_is_a_value_and_no_samples_is_missing():
    def h(req):
        q = req.url.params["query"]
        if "replicas_unavailable" in q:
            return httpx.Response(200, json=prom_range([[1796900000, "0"], [1796900015, "0"]]))  # a real zero
        if "restarts" in q:
            return httpx.Response(200, json=prom_range(None))  # the series does not exist
        return httpx.Response(200, json=prom_range([[1796900000, "1.5"], [1796900015, "NaN"], [1796900030, "2.5"]]))
    out = ex.metric_panels(S, CFG, mock(h), "frontend", 15, NOW)
    by = {p["id"]: p for p in out["panels"]}
    assert by["replicas_unavailable"]["state"] == "ok" and by["replicas_unavailable"]["current"] == 0.0
    assert by["restarts"]["state"] == "empty" and by["restarts"]["current"] is None and by["restarts"]["points"] == []
    assert [v for _, v in by["cpu"]["points"]] == [1.5, 2.5], "NaN samples are dropped, not turned into numbers"
    assert by["cpu"]["current"] == 2.5 and by["cpu"]["min"] == 1.5 and by["cpu"]["max"] == 2.5
    assert 'pod=~"frontend-[a-z0-9]+-[a-z0-9]+"' in by["cpu"]["promql"] and f'namespace="{S.kubernetes_namespace}"' in by["cpu"]["promql"]


def test_a_failing_prometheus_is_reported_not_replaced():
    out = ex.metric_panels(S, CFG, mock(lambda r: httpx.Response(500)), "frontend", 15, NOW)
    assert {p["state"] for p in out["panels"]} == {"error"}
    assert all(p["points"] == [] and p["current"] is None for p in out["panels"])
    assert "HTTP 500" in out["panels"][0]["detail"]


def test_untraced_service_has_no_span_panels_and_says_why():
    seen = []

    def h(req):
        seen.append(req.url.params["query"])
        return httpx.Response(200, json=prom_range([[1796900000, "3"]]))
    out = ex.metric_panels(S, CFG, mock(h), "cartservice", 15, NOW)
    by = {p["id"]: p for p in out["panels"]}
    for pid in ("request_rate", "error_rate", "latency_p50", "latency_p95"):
        assert by[pid]["state"] == "not_instrumented" and "no OpenTelemetry code" in by[pid]["detail"]
    assert by["cpu"]["state"] == "ok"
    assert not any("traces_span_metrics" in q for q in seen), "no span-metric query is run for a service that emits no spans"


def test_window_is_clamped_to_prometheus_retention():
    out = ex.metric_panels(S, CFG, mock(lambda r: httpx.Response(200, json=prom_range(None))), "frontend", 500, NOW)
    assert out["window_minutes"] == 120 and out["clamped"] is True


def test_compare_distinguishes_zero_missing_and_uninstrumented():
    def h(req):
        return httpx.Response(200, json={"status": "success", "data": {"result": [
            {"metric": {"service_name": "frontend"}, "value": [1, "0"]}]}})
    out = ex.metric_compare(S, CFG, mock(h), "latency_p95", SERVICES, NOW)
    rows = {r["service"]: r for r in out["rows"]}
    assert rows["frontend"]["value"] == 0.0 and rows["frontend"]["state"] == "ok"
    assert rows["cartservice"]["value"] is None and rows["cartservice"]["state"] == "not_instrumented"
    assert rows["checkoutservice"]["value"] is None and rows["checkoutservice"]["state"] == "no_data"


# ---------------------------------------------------------------- logs

def loki(streams):
    return {"status": "success", "data": {"resultType": "streams", "result": streams}}


def stream(level, line, ts="1796900000000000000", svc="checkoutservice"):
    lab = {"service_name": svc, "k8s_namespace_name": "online-boutique", "k8s_pod_name": f"{svc}-abc-def", "k8s_container_name": "server"}
    if level is not None:
        lab["detected_level"] = level
    return {"stream": lab, "values": [[ts, line]]}


def test_log_levels_come_only_from_loki_and_unknown_is_none():
    body = loki([stream("error", '{"message":"boom","severity":"error"}', "3"), stream("warning", "slow", "2"), stream("unknown", "GetCartAsync called", "1"), stream(None, "raw", "0")])
    out = ex.log_records(S, mock(lambda r: httpx.Response(200, json=body)), None, None, None, NOW - timedelta(minutes=5), NOW, 50)
    by = {r["raw"]: r for r in out["records"]}
    assert by['{"message":"boom","severity":"error"}']["level"] == "error" and by['{"message":"boom","severity":"error"}']["message"] == "boom"
    assert by["slow"]["level"] == "warn"
    assert by["GetCartAsync called"]["level"] is None, "a line with no level must not be given one"
    assert by["raw"]["level"] is None
    assert [r["ts_ns"] for r in out["records"]] == ["3", "2", "1", "0"], "newest first"
    assert out["records"][0]["labels"]["k8s_pod_name"] == "checkoutservice-abc-def" and out["records"][0]["namespace"] == "online-boutique"


def test_log_query_is_built_from_validated_parts():
    seen = []

    def h(req):
        seen.append(req.url.params["query"])
        return httpx.Response(200, json=loki([]))
    out = ex.log_records(S, mock(h), "frontend", "warn", "a.b (x)", NOW - timedelta(minutes=5), NOW, 10)
    assert out["state"] == "empty" and "no log lines" in out["detail"]
    assert 'service_name="frontend"' in seen[0] and "`(?i)a\\.b\\ \\(x\\)`" in seen[0] and 'detected_level=~"warn.*"' in seen[0]
    for bad in ("a`b", "x" * 101, "a\nb"):
        with pytest.raises(ValueError):
            ex.logql_pipeline(None, bad)
    with pytest.raises(ValueError):
        ex.logql_pipeline("fatal;drop", None)
    assert 'service_name!="k8s-events"' in ex.logql_selector("ns", None), "Kubernetes events are not application logs"


def test_a_failing_loki_is_reported_with_no_records():
    out = ex.log_records(S, mock(lambda r: httpx.Response(503)), None, None, None, NOW - timedelta(minutes=5), NOW, 10)
    assert out["state"] == "error" and out["records"] == [] and "HTTP 503" in out["detail"]


# ---------------------------------------------------------------- traces

def span(sid, op, proc, start, dur, parent=None, tags=None):
    return {"spanID": sid, "operationName": op, "processID": proc, "startTime": start, "duration": dur, "logs": [],
            "references": [{"refType": "CHILD_OF", "spanID": parent}] if parent else [],
            "tags": [{"key": k, "value": v} for k, v in (tags or {}).items()]}


RAW = {"traceID": "a" * 32, "processes": {"p1": {"serviceName": "frontend", "tags": []}, "p2": {"serviceName": "checkoutservice", "tags": []},
                                           "p3": {"serviceName": "paymentservice", "tags": []}},
       "spans": [span("s1", "POST /cart/checkout", "p1", 1000, 9000, tags={"span.kind": "server", "http.response.status_code": 200}),
                 span("s2", "PlaceOrder", "p1", 1100, 8000, "s1", {"span.kind": "client"}),
                 span("s3", "PlaceOrder", "p2", 1200, 7000, "s2", {"span.kind": "server", "rpc.grpc.status_code": 0}),
                 span("s4", "Charge", "p3", 1500, 500, None, {"span.kind": "server"}),                       # no parent reference recorded
                 span("s5", "Ship", "p2", 2000, 100, "gone", {"span.kind": "client", "error": True})]}   # parent is not in the trace


def test_trace_tree_uses_only_real_references():
    t = ex.build_trace(RAW)
    by = {s["span_id"]: s for s in t["spans"]}
    assert by["s2"]["parent_id"] == "s1" and by["s3"]["parent_id"] == "s2"
    assert by["s4"]["parent_id"] is None and by["s4"]["missing_parent"] is False, "a span with no reference stays a detached root"
    assert by["s5"]["parent_id"] is None and by["s5"]["missing_parent"] is True, "a dangling parent is flagged and not re-attached"
    assert t["root_count"] == 3 and t["missing_parent_count"] == 1
    assert [by[i]["depth"] for i in ("s1", "s2", "s3")] == [0, 1, 2]
    assert {(e["from"], e["to"]) for e in t["edges"]} == {("frontend", "checkoutservice")}, "no edge to paymentservice: nothing links it"
    assert "paymentservice" in t["services"], "it still took part in the trace"
    assert t["duration_us"] == 9000 and t["span_count"] == 5 and t["status"] == "error" and t["error_count"] == 1
    assert by["s5"]["error_reason"] == "error tag set" and by["s1"]["error"] is False
    assert by["s3"]["offset_us"] == 200 and by["s3"]["duration_us"] == 7000


@pytest.mark.parametrize("tags,expected", [({"http.response.status_code": 503}, "HTTP 503"), ({"http.response.status_code": 404}, None),
                                           ({"rpc.grpc.status_code": 14}, "gRPC status 14"), ({"rpc.grpc.status_code": 0}, None),
                                           ({"rpc.response.status_code": "UNAVAILABLE"}, "gRPC status UNAVAILABLE"), ({"rpc.response.status_code": "OK"}, None),
                                           ({"otel.status_code": "ERROR"}, "otel.status_code = ERROR"), ({}, None)])
def test_span_error_comes_only_from_recorded_tags(tags, expected):
    assert ex.span_error(tags) == expected


def test_trace_list_filters_by_status_and_reports_a_cap():
    ok = {"traceID": "b" * 32, "processes": RAW["processes"], "spans": [span("x", "GET", "p1", 5000, 100, tags={"span.kind": "server"})]}

    def h(req):
        return httpx.Response(200, json={"data": [RAW, ok]})
    both = ex.trace_list(S, mock(h), "frontend", NOW - timedelta(minutes=5), NOW, 2, None, None)
    assert both["searched"] == 2 and both["capped"] is True and [t["status"] for t in both["traces"]] == ["ok", "error"]
    only_err = ex.trace_list(S, mock(h), "frontend", NOW - timedelta(minutes=5), NOW, 10, "error", None)
    assert [t["trace_id"] for t in only_err["traces"]] == ["a" * 32] and only_err["capped"] is False


def test_a_failing_jaeger_is_reported_with_no_traces():
    out = ex.trace_list(S, mock(lambda r: httpx.Response(502)), "frontend", NOW - timedelta(minutes=5), NOW, 10, None, None)
    assert out["state"] == "error" and out["traces"] == []


# ---------------------------------------------------------------- HTTP API

@pytest.fixture
def api(monkeypatch):
    def install(handler):
        monkeypatch.setattr(routes_explorer, "_http", lambda s: mock(handler))
    with TestClient(app) as c:
        yield c, install


def test_routes_validate_input_and_never_echo_source_urls(api):
    client, install = api
    install(lambda r: httpx.Response(200, json=prom_range(None)))
    assert client.get("/api/v1/explorer/metrics?service=nope").status_code == 404
    assert client.get("/api/v1/explorer/metrics/compare?metric=bogus").status_code == 422
    assert client.get("/api/v1/explorer/logs?level=bogus").status_code == 422
    assert client.get("/api/v1/explorer/logs?minutes=9999").status_code == 422
    assert client.get("/api/v1/explorer/traces/xyz").status_code == 422
    body = client.get("/api/v1/explorer/metrics?service=frontend").text
    for url in (S.prometheus_url, S.loki_url, S.jaeger_url):
        assert url not in body


def test_unknown_trace_is_404(api):
    client, install = api
    install(lambda r: httpx.Response(404))
    assert client.get("/api/v1/explorer/traces/" + "c" * 32).status_code == 404
    install(lambda r: httpx.Response(200, json={"data": []}))
    assert client.get("/api/v1/explorer/traces/" + "c" * 32).status_code == 404


def test_trace_route_returns_the_tree(api):
    client, install = api
    install(lambda r: httpx.Response(200, json={"data": [RAW]}))
    d = client.get("/api/v1/explorer/traces/" + "a" * 32).json()
    assert d["span_count"] == 5 and d["edges"][0] == {"from": "frontend", "to": "checkoutservice", "calls": 1}


def test_summary_reports_each_source_on_its_own(api):
    """Prometheus is down, Loki is up and empty, Jaeger answers: three honest, different states."""
    client, install = api
    routes_explorer._summary_cache.clear()

    def h(req):
        p = req.url.path
        if p.startswith("/api/v1/targets") or p.startswith("/api/v1/query"):
            return httpx.Response(500)
        if p.startswith("/loki/api/v1/query"):
            return httpx.Response(200, json={"status": "success", "data": {"resultType": "vector", "result": []}})
        if p == "/api/services":
            return httpx.Response(200, json={"data": ["frontend", "jaeger-all-in-one"]})
        if p == "/api/traces":
            return httpx.Response(200, json={"data": []})
        return httpx.Response(404)
    install(h)
    d = client.get("/api/v1/explorer/summary?minutes=15").json()
    assert d["metrics"]["state"] == "error" and d["metrics"]["count"] is None
    assert d["logs"]["state"] == "empty" and d["logs"]["count"] == 0
    assert d["traces"]["state"] == "empty" and d["traces"]["services"] == []
    assert d["services_with_any"] == 0, "a healthy-looking collector or an answering source is not proof of application telemetry"
    routes_explorer._summary_cache.clear()


def test_status_filter_searches_deeper_then_caps_what_is_shown(api):
    client, install = api
    asked = []

    def h(req):
        asked.append(dict(req.url.params))
        traces = [{**RAW, "traceID": f"{i:032x}", "spans": [dict(RAW["spans"][4], spanID=f"e{i}", startTime=1000 + i)]} for i in range(40)]  # all errors
        return httpx.Response(200, json={"data": traces})
    install(h)
    d = client.get("/api/v1/explorer/traces?service=frontend&status=error&limit=10").json()
    assert asked[0]["limit"] == "100", "Jaeger is asked for more than is shown, because status is computed from the spans"
    assert len(d["traces"]) == 10 and d["searched"] == 40 and d["capped"] is False
