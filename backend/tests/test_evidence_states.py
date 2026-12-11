"""Evidence source states (Member 3, work division: "normalise evidence with timestamps, IDs and source references" and
"handle empty, unavailable and failed data sources"; PPT: "each source is marked OK, empty, error or sampled; gaps are never
read as proof").

Every adapter in services/adapters.py is driven through a fake HTTP layer that answers the way the real Prometheus, Loki,
Jaeger and Kubernetes APIs answer (same JSON shapes), including failures: connection refused, HTTP 5xx/403, broken JSON.
Nothing here contacts a live system."""
from datetime import datetime, timedelta, timezone

import httpx
import pytest

from app.core.config import Settings
from app.schemas.common import SourceState
from app.services import adapters as A
from app.services.prom import CATALOG

END = datetime(2026, 12, 8, 10, 35, tzinfo=timezone.utc)
START = END - timedelta(minutes=10)
S = Settings(_env_file=None, prometheus_url="http://prom", loki_url="http://loki", jaeger_url="http://jaeger",
             kubernetes_url="http://k8s", kubernetes_enabled=True)


class FakeHTTP:
    """Replaces httpx.get. `routes` maps a URL path suffix to a handler(params) returning an httpx.Response or raising."""

    def __init__(self, routes: dict):
        self.routes, self.calls = routes, []

    def __call__(self, url, params=None, timeout=None, **_):
        self.calls.append(url)
        for suffix, handler in self.routes.items():
            if url.endswith(suffix):
                res = handler(params or {})
                res.request = httpx.Request("GET", url)
                return res
        raise AssertionError(f"unexpected GET {url}")


def ok(body):
    return lambda params: httpx.Response(200, json=body)


def status(code):
    return lambda params: httpx.Response(code, text="nope")


def refused(params):
    raise httpx.ConnectError("connection refused")


def broken_json(params):
    return httpx.Response(200, text="<html>not json</html>")


@pytest.fixture()
def http(monkeypatch):
    monkeypatch.setattr(A.time, "sleep", lambda _: None)        # the adapters' one retry waits 0.5 s; not needed here

    def install(routes):
        fake = FakeHTTP(routes)
        monkeypatch.setattr(httpx, "get", fake)
        return fake
    return install


# Automatic log collection also asks Loki how many lines exist in the window (an instant query). These tests say there are none, so no context lines are added.
NOCOUNT = {"/loki/api/v1/query": ok({"status": "success", "data": {"result": []}})}


def ns(t: datetime) -> str:
    return str(int(t.timestamp() * 1e9))


def loki_body(lines: list[tuple[datetime, str]]):
    return {"status": "success", "data": {"result": [
        {"stream": {"service_name": "paymentservice", "k8s_pod_name": "paymentservice-7d9f"},
         "values": [[ns(t), line] for t, line in lines]}]}}


# =============================================================================== Loki (logs)
def test_loki_unreachable_is_error_not_empty(http):
    http({"/loki/api/v1/query_range": refused})
    out = A.fetch_logs(S, "paymentservice", START, END, "local")
    assert out.state == SourceState.ERROR and out.records == []
    assert "not evidence about paymentservice" in out.detail          # a broken source is never read as a healthy service


def test_loki_server_error_is_retried_once_then_error_with_status(http):
    fake = http({"/loki/api/v1/query_range": status(503)})
    out = A.fetch_logs(S, "paymentservice", START, END, "local")
    assert out.state == SourceState.ERROR and "HTTP 503" in out.detail
    assert len(fake.calls) == 2                                        # one retry for a transient 5xx, no more


def test_loki_transient_failure_recovers_on_retry(http):
    answers = iter([httpx.Response(502), httpx.Response(200, json=loki_body([(END, "ERROR timeout")]))])
    http({**NOCOUNT, "/loki/api/v1/query_range": lambda p: next(answers)})
    assert A.fetch_logs(S, "paymentservice", START, END, "local").state == SourceState.OK


def test_loki_broken_json_is_error(http):
    http({"/loki/api/v1/query_range": broken_json})
    assert A.fetch_logs(S, "paymentservice", START, END, "local").state == SourceState.ERROR


def test_loki_no_matching_lines_is_empty_and_says_it_proves_nothing(http):
    http({**NOCOUNT, "/loki/api/v1/query_range": ok({"status": "success", "data": {"result": []}})})
    out = A.fetch_logs(S, "paymentservice", START, END, "local")
    assert out.state == SourceState.EMPTY and out.records == []
    assert "does not mean paymentservice worked correctly" in out.detail


def test_loki_lines_are_normalised_with_id_time_reference_and_query(http):
    t = END - timedelta(minutes=2)
    http({**NOCOUNT, "/loki/api/v1/query_range": ok(loki_body([(t, "ERROR connection pool exhausted (5000 ms)")]))})
    out = A.fetch_logs(S, "paymentservice", START, END, "local")
    assert out.state == SourceState.OK
    r = out.records[0]
    assert (r.source, r.kind, r.service) == ("loki", "log", "paymentservice")
    assert r.source_record_id == f"paymentservice-7d9f@{ns(t)}"         # pod@nanoseconds: points at exactly one line
    assert r.timestamp == t and r.timestamp.tzinfo is not None          # one UTC timeline
    assert r.source_ref.startswith("http://loki/loki/api/v1/query_range?")
    assert 'service_name="paymentservice"' in r.query
    assert r.relevance == 0.75                                           # an error line ranks above a plain line


def test_loki_hitting_the_line_limit_is_sampled(http):
    lines = [(END - timedelta(seconds=i), f"ERROR {i}") for i in range(5)]
    http({**NOCOUNT, "/loki/api/v1/query_range": ok(loki_body(lines))})
    out = A.fetch_logs(S, "paymentservice", START, END, "local", limit=5)
    assert out.state == SourceState.SAMPLED and "more may exist" in out.detail


def test_loki_lines_are_redacted_before_they_become_evidence(http):
    http({**NOCOUNT, "/loki/api/v1/query_range": ok(loki_body([(END, "charge failed for bob@example.com from 10.1.2.3")]))})
    content = A.fetch_logs(S, "paymentservice", START, END, "local").records[0].content
    assert "bob@example.com" not in content and "10.1.2.3" not in content


# =============================================================================== Jaeger (traces)
def trace(tid, t, *, error=False, ms=120):
    us = int(t.timestamp() * 1e6)
    return {"traceID": tid, "processes": {"p1": {"serviceName": "checkoutservice"}, "p2": {"serviceName": "paymentservice"}},
            "spans": [{"processID": "p1", "operationName": "PlaceOrder", "startTime": us, "duration": ms * 1000, "tags": []},
                      {"processID": "p2", "operationName": "Charge", "startTime": us + 1000, "duration": (ms - 10) * 1000,
                       "tags": [{"key": "error", "value": True}] if error else []}]}


def test_jaeger_unreachable_is_error(http):
    http({"/api/traces": refused, "/api/services": refused})
    out = A.fetch_traces(S, "paymentservice", START, END, "local")
    assert out.state == SourceState.ERROR and "not evidence about paymentservice" in out.detail


def test_jaeger_no_traces_is_empty_and_never_proof_of_no_failure(http):
    http({"/api/traces": ok({"data": []}), "/api/services": ok({"data": ["paymentservice", "checkoutservice"]})})
    out = A.fetch_traces(S, "paymentservice", START, END, "local", related=["checkoutservice"])
    assert out.state == SourceState.EMPTY and "does not mean no request failed" in out.detail


def test_jaeger_traces_are_normalised_and_error_traces_rank_first(http):
    t = END - timedelta(minutes=1)
    http({"/api/traces": ok({"data": [trace("aaa", t, ms=300), trace("bbb", t, error=True)]}),
          "/api/services": ok({"data": ["paymentservice", "checkoutservice"]})})
    out = A.fetch_traces(S, "paymentservice", START, END, "local", related=["checkoutservice"])
    assert out.state == SourceState.OK
    first = out.records[0]
    assert first.trace_id == "bbb" and first.relevance == 0.9            # the failing trace comes first
    assert first.source_record_id == "bbb" and first.source_ref == "http://jaeger/api/traces/bbb"
    assert first.timestamp == t and "1 error span" in first.content


def test_jaeger_with_an_uninstrumented_related_service_is_sampled(http):
    # cartservice is in the call path but sends no traces: what we see is only part of the picture.
    http({"/api/traces": ok({"data": [trace("aaa", END)]}), "/api/services": ok({"data": ["paymentservice", "checkoutservice"]})})
    out = A.fetch_traces(S, "paymentservice", START, END, "local", related=["checkoutservice", "cartservice"])
    assert out.state == SourceState.SAMPLED
    assert "cartservice" in out.detail and "not proof of no failure" in out.detail


# =============================================================================== Kubernetes (events, pods, rollouts)
def k8s_routes(events=(), pods=(), replicasets=(), deployment=None):
    return {"/namespaces/default/events": ok({"items": list(events)}),
            "/namespaces/default/pods": ok({"items": list(pods)}),
            "/namespaces/default/replicasets": ok({"items": list(replicasets)}),
            "/namespaces/default/deployments/paymentservice": ok(deployment or {"spec": {"replicas": 1}, "status": {}})}


def test_kubernetes_disabled_is_error_not_empty(http):
    off = Settings(_env_file=None, kubernetes_url="http://k8s", kubernetes_enabled=False)
    out = A.fetch_kubernetes(off, "paymentservice", START, END, "local")
    assert out.state == SourceState.ERROR and "disabled" in out.detail


def test_kubernetes_forbidden_is_error_and_keeps_no_partial_records(http):
    routes = k8s_routes(events=[{"metadata": {"uid": "u1", "name": "e1"}, "involvedObject": {"name": "paymentservice-7d9f", "kind": "Pod"},
                                 "type": "Warning", "reason": "BackOff", "message": "restarting", "lastTimestamp": END.isoformat()}])
    routes["/namespaces/default/pods"] = status(403)                     # events readable, pods forbidden
    http(routes)
    out = A.fetch_kubernetes(S, "paymentservice", START, END, "local")
    assert out.state == SourceState.ERROR and "HTTP 403" in out.detail
    assert out.records == []                                             # half an answer is not presented as the answer


def test_kubernetes_nothing_found_is_empty(http):
    http(k8s_routes())
    out = A.fetch_kubernetes(S, "paymentservice", START, END, "local")
    assert out.state == SourceState.EMPTY and "No Kubernetes events or workload state" in out.detail


def test_kubernetes_oomkilled_pod_becomes_high_relevance_evidence(http):
    died = END - timedelta(minutes=3)
    pod = {"metadata": {"name": "paymentservice-7d9f"},
           "status": {"phase": "Running", "containerStatuses": [{
               "ready": False, "restartCount": 4, "state": {"waiting": {"reason": "CrashLoopBackOff"}},
               "lastState": {"terminated": {"reason": "OOMKilled", "exitCode": 137, "finishedAt": died.isoformat()}}}]}}
    http(k8s_routes(pods=[pod]))
    out = A.fetch_kubernetes(S, "paymentservice", START, END, "local", aspects=("pods",))
    assert out.state == SourceState.OK
    r = out.records[0]
    assert (r.kind, r.source_record_id, r.value) == ("k8s_state", "pod/paymentservice-7d9f", 4.0)
    assert "OOMKilled" in r.content and "CrashLoopBackOff" in r.content and r.relevance == 0.85
    assert r.timestamp == died


# =============================================================================== Prometheus (metrics)
def prom_series(values: list[float], step_s=30):
    t0 = END - timedelta(seconds=step_s * (len(values) - 1))
    return {"status": "success", "data": {"result": [{"metric": {"service_name": "paymentservice"},
            "values": [[(t0 + timedelta(seconds=i * step_s)).timestamp(), str(v)] for i, v in enumerate(values)]}]}}


def test_prometheus_down_is_error(http):
    http({"/api/v1/query_range": refused})
    out = A.fetch_metrics(S, ["paymentservice"], START, END, "local", metrics=["error_rate"])
    assert out.state == SourceState.ERROR and "not evidence about the services" in out.detail


def test_prometheus_no_samples_is_empty(http):
    http({"/api/v1/query_range": ok({"status": "success", "data": {"result": []}})})
    out = A.fetch_metrics(S, ["paymentservice"], START, END, "local", metrics=["error_rate"])
    assert out.state == SourceState.EMPTY and "does not mean the services are healthy" in out.detail


def test_prometheus_spike_is_summarised_against_its_own_baseline(http):
    # 70 quiet samples at ~0.5 %, then the error rate jumps to 15 % inside the window
    http({"/api/v1/query_range": ok(prom_series([0.5, 0.6, 0.4] * 23 + [0.5] + [15.0] * 10))})
    out = A.fetch_metrics(S, ["paymentservice"], START, END, "local", metrics=["error_rate"])
    assert out.state == SourceState.OK
    r = out.records[0]
    assert (r.metric, r.value, r.unit) == ("error_rate", 15.0, "%")
    assert r.source_record_id.startswith("error_rate:paymentservice@")
    assert "baseline median" in r.content and r.relevance == 1.0          # far outside the learned range: top relevance


def test_prometheus_with_some_metric_queries_failing_is_sampled(http):
    def per_query(params):
        if params["query"] == CATALOG["latency_p95"].promql:
            return httpx.Response(500)
        return httpx.Response(200, json=prom_series([1.0] * 40))
    http({"/api/v1/query_range": per_query})
    out = A.fetch_metrics(S, ["paymentservice"], START, END, "local", metrics=["error_rate", "latency_p95"])
    assert out.state == SourceState.SAMPLED and "1 metric queries failed" in out.detail
    assert {r.metric for r in out.records} == {"error_rate"}            # what did arrive is kept and labelled partial


# =============================================================================== the bounds themselves
def test_window_longer_than_an_hour_is_cut_to_an_hour(http):
    seen = {}
    http({**NOCOUNT, "/loki/api/v1/query_range": lambda p: (seen.update(p), httpx.Response(200, json={"data": {"result": []}}))[1]})
    out = A.fetch_logs(S, "paymentservice", END - timedelta(hours=6), END, "local")
    assert out.end - out.start == timedelta(minutes=60)
    assert int(seen["end"]) - int(seen["start"]) == int(60 * 60 * 1e9)


def test_invalid_service_names_never_reach_a_query(http):
    fake = http({})
    for bad in ('pay"ment', "x} or {y", "UPPER", ""):
        with pytest.raises(ValueError):
            A.fetch_logs(S, bad, START, END, "local")
    assert fake.calls == []
