"""Member 2 telemetry checks. HTTP is served by httpx.MockTransport (no network, no live telemetry);
the shapes mirror real Prometheus / Loki / Jaeger / Kubernetes API responses."""
from datetime import datetime, timedelta, timezone

import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api.v1.routes_telemetry import router as telemetry_router
from app.core.config import Settings
from app.schemas.common import SourceState
from app.services.adapters import EvidenceDraft, SourceOutcome
from app.services.prom import RangeResult
from app.services.topology import get_topology
from app.telemetry import faults, health, kubernetes
from app.telemetry.config import get_telemetry_config
from app.telemetry.http import ReadOnlyHttp
from app.telemetry.verify import main as cli_main

PROM, LOKI, JAEGER, K8S = "http://prom", "http://loki", "http://jaeger", "http://k8s"
NOW = datetime.now(timezone.utc)
TOPO = get_topology()
CFG = get_telemetry_config()
SERVICES = list(TOPO.services)


def settings(**kw) -> Settings:
    base = dict(prometheus_url=PROM, loki_url=LOKI, jaeger_url=JAEGER, kubernetes_url=K8S, kubernetes_enabled=True)
    return Settings(**{**base, **kw})


def vec(services=(), value="1"):
    return {"status": "success", "data": {"resultType": "vector",
                                          "result": [{"metric": {"service_name": s}, "value": [NOW.timestamp(), value]} for s in services]}}


def scalar(value):
    return {"status": "success", "data": {"resultType": "vector", "result": [] if value is None else
                                          [{"metric": {}, "value": [NOW.timestamp(), str(value)]}]}}


def pod(name, app, ready=True, restarts=0, waiting=None, last=None):
    cs = {"name": "server", "ready": ready, "restartCount": restarts, "state": {"waiting": {"reason": waiting}} if waiting else {"running": {}},
          "lastState": {"terminated": last} if last else {}}
    return {"metadata": {"name": name, "labels": {"app": app}}, "spec": {"nodeName": "trace-control-plane"},
            "status": {"phase": "Running", "startTime": "2026-12-06T10:00:00Z", "containerStatuses": [cs]}}


class Backend:
    """A healthy cluster; tests flip individual attributes to break one thing at a time."""

    def __init__(self):
        self.down: set[str] = set()
        self.container = set(SERVICES)
        self.pods = set(SERVICES)
        self.spans = set(CFG.traced_services)
        self.logs = set(SERVICES)
        self.traces = set(CFG.traced_services)
        self.leaks = 0
        self.accepted = 33.0
        self.export_failed = 0.0
        self.targets = [{"labels": {"job": j}, "health": "up"} for j in CFG.prometheus_jobs]
        self.pipeline_pods = [pod(f"{c}-7d9f8c6b5-abcde", c) for c in
                              ("jaeger", "prometheus", "loki", "otel-collector", "kube-state-metrics", "otel-k8s-events")]
        self.collector_counters = {"accepted": 12, "sent": 12, "failed": 0}
        self.collector_started = NOW - timedelta(minutes=20)
        self.app_events = [{"type": "Normal", "lastTimestamp": (NOW - timedelta(minutes=30)).strftime("%Y-%m-%dT%H:%M:%SZ")}]
        self.logs_long = set(CFG.quiet_log_services)   # quiet services did log within the 6 h window
        self.pod_start = NOW - timedelta(hours=10)
        self.collector_status = 200

    def handler(self, req: httpx.Request) -> httpx.Response:
        host, path = f"http://{req.url.host}", req.url.path
        q = req.url.params.get("query", "")
        if host in self.down:
            raise httpx.ConnectError("refused", request=req)
        if host == PROM:
            if path == "/-/ready":
                return httpx.Response(200, text="ready")
            if path == "/api/v1/targets":
                return httpx.Response(200, json={"status": "success", "data": {"activeTargets": self.targets}})
            if "container_memory_working_set_bytes" in q:
                return httpx.Response(200, json=vec(self.container))
            if "kube_pod_status_phase" in q:
                return httpx.Response(200, json=vec(self.pods))
            if "traces_span_metrics_calls_total" in q:
                return httpx.Response(200, json=vec(self.spans))
            if "otelcol_receiver_accepted_spans" in q:
                return httpx.Response(200, json=scalar(self.accepted))
            if "otelcol_receiver_refused_spans" in q:
                return httpx.Response(200, json=scalar(0))
            if "otelcol_exporter_send_failed_spans" in q:
                return httpx.Response(200, json=scalar(self.export_failed))
        if host == LOKI:
            if path == "/ready":
                return httpx.Response(200, text="ready")
            if 'service_name="k8s-events"' in q:
                return httpx.Response(200, json=scalar(4))
            if "[0-9]{15,19}" in q:
                return httpx.Response(200, json=scalar(self.leaks))
            if "count_over_time" in q and "[6h]" in q:
                return httpx.Response(200, json=vec(self.logs_long, "2"))
            if "count_over_time" in q:
                return httpx.Response(200, json=vec(self.logs, "12"))
        if host == JAEGER:
            if path == "/api/services":
                return httpx.Response(200, json={"data": sorted(self.traces | {"jaeger-all-in-one"})})
            if path == "/api/traces":
                svc = req.url.params["service"]
                return httpx.Response(200, json={"data": [{"traceID": "abc"}] if svc in self.traces else []})
        if host == K8S:
            if path == "/api/v1/namespaces/default":
                return httpx.Response(200, json={"metadata": {"name": "default"}})
            if path == "/api/v1/namespaces/default/pods":
                items = [pod(f"{s}-7d9f8c6b5-abcde", s) for s in sorted(self.pods)]
                for it in items:
                    it["status"]["startTime"] = self.pod_start.strftime("%Y-%m-%dT%H:%M:%SZ")
                return httpx.Response(200, json={"items": items})
            if path == "/api/v1/namespaces/default/events":
                return httpx.Response(200, json={"items": self.app_events})
            if path == "/api/v1/namespaces/observability/pods":
                pods = self.pipeline_pods
                if req.url.params.get("labelSelector") == "app=otel-k8s-events":
                    pods = [dict(p, status={**p["status"], "containerStatuses": [{**p["status"]["containerStatuses"][0],
                            "state": {"running": {"startedAt": self.collector_started.strftime("%Y-%m-%dT%H:%M:%SZ")}}}]})
                            for p in pods if p["metadata"]["labels"]["app"] == "otel-k8s-events"]
                return httpx.Response(200, json={"items": pods})
            if path.endswith("otel-k8s-events:8888/proxy/metrics"):
                c = self.collector_counters
                return httpx.Response(200, text=(
                    "# HELP otelcol_receiver_accepted_log_records x\n"
                    f'otelcol_receiver_accepted_log_records{{receiver="k8sobjects",transport="http"}} {c["accepted"]}\n'
                    f'otelcol_exporter_sent_log_records{{exporter="otlphttp/loki"}} {c["sent"]}\n'
                    f'otelcol_exporter_send_failed_log_records{{exporter="otlphttp/loki"}} {c["failed"]}\n'))
            if path.startswith("/api/v1/namespaces/observability/services/otel-k8s-events"):
                return httpx.Response(self.collector_status, json={"status": "Server available"})
        return httpx.Response(404)

    def http(self) -> ReadOnlyHttp:
        return ReadOnlyHttp(transport=httpx.MockTransport(self.handler))


def report(b: Backend, **kw):
    with b.http() as http:
        return health.check_telemetry(settings(**kw), CFG, SERVICES, http)


def row(rep, svc):
    return next(r for r in rep.services if r.service == svc)


# ------------------------------------------------------------------ config
def test_telemetry_config_matches_topology():
    assert set(CFG.traced_services) <= set(SERVICES)
    assert set(CFG.untraced_services) <= set(SERVICES)
    assert not set(CFG.traced_services) & set(CFG.untraced_services)
    assert set(CFG.traced_services) | set(CFG.untraced_services) == set(SERVICES)  # every service is classified


# ------------------------------------------------------------------ health
def test_healthy_pipeline_is_ok_and_known_gaps_are_expected_not_missing():
    rep = report(Backend())
    assert rep.overall == SourceState.OK, rep.problems
    assert rep.problems == []
    cart = row(rep, "cartservice")
    assert (cart.span_metrics, cart.traces, cart.logs, cart.container_metrics) == ("expected_missing", "expected_missing", "ok", "ok")
    assert cart.notes and "no spans" in cart.notes[0]
    pay = row(rep, "paymentservice")
    assert {pay.container_metrics, pay.pod_state, pay.span_metrics, pay.traces, pay.logs} == {"ok"}


def test_quiet_service_without_recent_logs_is_expected_but_others_are_missing():
    b = Backend()
    b.logs -= {"productcatalogservice", "redis-cart", "emailservice"}
    rep = report(b)
    assert row(rep, "productcatalogservice").logs == "expected_missing"
    assert any("did log within the last 6h" in n for n in row(rep, "productcatalogservice").notes)
    assert row(rep, "emailservice").logs == "missing"
    assert rep.overall == SourceState.SAMPLED
    assert not any(p.startswith(("productcatalogservice", "redis-cart")) for p in rep.problems)


def test_quiet_service_that_never_logged_since_a_recent_start_is_missing():
    b = Backend()
    b.logs.discard("productcatalogservice")
    b.logs_long.discard("productcatalogservice")
    b.pod_start = NOW - timedelta(hours=1)   # its start-up lines must be in Loki
    rep = report(b)
    r = row(rep, "productcatalogservice")
    assert r.logs == "missing"
    assert any("start-up lines" in p for p in rep.problems)


def test_quiet_service_started_before_retention_is_not_flagged():
    b = Backend()
    b.logs.discard("productcatalogservice")
    b.logs_long.discard("productcatalogservice")   # pod started 10 h ago: start-up lines expired
    assert row(report(b), "productcatalogservice").logs == "expected_missing"


def test_missing_signal_alone_makes_overall_sampled_not_ok():
    b = Backend()
    b.container.discard("adservice")
    rep = report(b)
    assert row(rep, "adservice").container_metrics == "missing"
    assert rep.overall != SourceState.OK


def test_traced_service_without_spans_is_reported_missing():
    b = Backend()
    b.spans.discard("paymentservice")
    b.traces.discard("paymentservice")
    rep = report(b)
    assert rep.overall == SourceState.SAMPLED
    assert row(rep, "paymentservice").span_metrics == "missing"
    assert row(rep, "paymentservice").traces == "missing"
    assert any("paymentservice" in p and "span metrics" in p for p in rep.problems)


def test_prometheus_down_means_unknown_not_missing_and_one_collector_error():
    b = Backend()
    b.down.add(PROM)
    rep = report(b)
    assert rep.overall == SourceState.ERROR
    r = row(rep, "frontend")
    assert r.container_metrics == "unknown" and r.span_metrics == "unknown"
    assert r.pod_state == "ok"  # still known from the Kubernetes API
    collector = next(s for s in rep.sources if s.source == "otel-collector")
    assert len(collector.checks) == 1 and collector.checks[0].state == SourceState.ERROR


def test_everything_down_never_reports_ok():
    b = Backend()
    b.down |= {PROM, LOKI, JAEGER, K8S}
    rep = report(b)
    assert rep.overall == SourceState.ERROR
    assert all(s.state == SourceState.ERROR for s in rep.sources)
    assert {getattr(row(rep, "frontend"), c) for c in health.SIGNALS} == {"unknown"}


def test_redaction_leak_is_an_error():
    b = Backend()
    b.leaks = 3
    rep = report(b)
    loki = next(s for s in rep.sources if s.source == "loki")
    assert loki.state == SourceState.ERROR
    assert any("redaction" in p for p in rep.problems)


def test_collector_receiving_nothing_is_empty_and_export_failures_flagged():
    b = Backend()
    b.accepted = 0.0
    rep = report(b)
    assert next(s for s in rep.sources if s.source == "otel-collector").state == SourceState.EMPTY
    b = Backend()
    b.export_failed = 30.0
    col = next(s for s in report(b).sources if s.source == "otel-collector")
    assert col.state == SourceState.ERROR and any(c.name == "export_failures" for c in col.checks)


def test_missing_scrape_job_is_an_error():
    b = Backend()
    b.targets = [t for t in b.targets if t["labels"]["job"] != "kube-state-metrics"]
    prom = next(s for s in report(b).sources if s.source == "prometheus")
    assert prom.state == SourceState.ERROR
    assert "kube-state-metrics" in next(c for c in prom.checks if c.name == "scrape_targets").detail


def test_kubernetes_disabled_is_reported():
    rep = report(Backend(), kubernetes_enabled=False)
    k8s = next(s for s in rep.sources if s.source == "kubernetes")
    assert k8s.state == SourceState.ERROR and "Disabled" in k8s.checks[0].detail
    assert row(rep, "frontend").pod_state == "ok"  # kube-state-metrics still provides it


def source(rep, name):
    return next(s for s in rep.sources if s.source == name)


def test_jaeger_oom_restart_is_reported_with_what_was_lost():
    b = Backend()
    jaeger = pod("jaeger-6d8f7c9b5-zzzzz", "jaeger", restarts=3,
                 last={"reason": "OOMKilled", "exitCode": 137, "finishedAt": (NOW - timedelta(minutes=4)).strftime("%Y-%m-%dT%H:%M:%SZ")})
    jaeger["spec"]["containers"] = [{"name": "server", "resources": {"limits": {"memory": "384Mi"}}}]
    b.pipeline_pods[0] = jaeger
    rep = report(b)
    pipe = source(rep, "pipeline")
    assert pipe.state == SourceState.SAMPLED
    c = next(c for c in pipe.checks if c.name == "jaeger")
    assert "OOMKilled" in c.detail and "384Mi" in c.detail and "all stored traces" in c.detail
    assert any(p.startswith("pipeline jaeger") for p in rep.problems)
    j = source(rep, "jaeger")   # the Jaeger section itself must not say OK while its store is being wiped
    assert j.state == SourceState.SAMPLED and any(c.name == "pipeline:jaeger" for c in j.checks)
    assert sum("jaeger" in p and "OOMKilled" in p for p in rep.problems) == 1   # listed once, not twice


def test_events_collector_not_deployed_says_so():
    b = Backend()
    b.collector_status = 404
    c = next(c for c in source(report(b), "k8s-events").checks if c.name == "collector")
    assert c.state == SourceState.ERROR and "not deployed" in c.detail


def test_jaeger_on_badger_restart_reports_no_trace_loss():
    b = Backend()
    jaeger = pod("jaeger-6d8f7c9b5-zzzzz", "jaeger", restarts=1,
                 last={"reason": "Error", "exitCode": 1, "finishedAt": (NOW - timedelta(minutes=4)).strftime("%Y-%m-%dT%H:%M:%SZ")})
    jaeger["spec"]["containers"] = [{"name": "server", "env": [{"name": "SPAN_STORAGE_TYPE", "value": "badger"}]}]
    b.pipeline_pods[0] = jaeger
    c = next(c for c in source(report(b), "pipeline").checks if c.name == "jaeger")
    assert "Badger" in c.detail and "all stored traces" not in c.detail


def test_crashlooping_pipeline_pod_is_an_error():
    b = Backend()
    b.pipeline_pods[5] = pod("otel-k8s-events-5f6d7c8b9-yyyyy", "otel-k8s-events", ready=False, restarts=6, waiting="CrashLoopBackOff")
    assert source(report(b), "pipeline").state == SourceState.ERROR


def test_old_pipeline_restarts_are_ok_but_mentioned():
    b = Backend()
    b.pipeline_pods[1] = pod("prometheus-7d9f8c6b5-abcde", "prometheus", restarts=1,
                             last={"reason": "Error", "exitCode": 1, "finishedAt": (NOW - timedelta(hours=3)).strftime("%Y-%m-%dT%H:%M:%SZ")})
    pipe = source(report(b), "pipeline")
    assert pipe.state == SourceState.OK and "older restarts: prometheus" in pipe.checks[-1].detail


def test_events_watch_failing_is_detected_from_api_events_newer_than_collector():
    b = Backend()
    b.collector_counters = {"accepted": 0, "sent": 0, "failed": 0}
    b.app_events = [{"type": "Normal", "lastTimestamp": (NOW - timedelta(minutes=2)).strftime("%Y-%m-%dT%H:%M:%SZ")}]
    ev = source(report(b), "k8s-events")
    c = next(c for c in ev.checks if c.name == "collector_counters")
    assert ev.state == SourceState.ERROR and c.state == SourceState.ERROR and "watch is failing" in c.detail


def test_events_quiet_cluster_is_informational_not_a_failure():
    b = Backend()
    b.collector_counters = {"accepted": 0, "sent": 0, "failed": 0}  # last app event is older than the collector
    rep = report(b)
    c = next(c for c in source(rep, "k8s-events").checks if c.name == "collector_counters")
    assert c.informational and "only sees new events" in c.detail
    assert rep.overall == SourceState.OK


def test_events_export_failures_are_an_error():
    b = Backend()
    b.collector_counters = {"accepted": 9, "sent": 2, "failed": 7}
    assert source(report(b), "k8s-events").state == SourceState.ERROR


def test_parse_counters_handles_total_suffix_and_labels():
    text = ("# TYPE x counter\notelcol_receiver_accepted_log_records_total{a=\"1\"} 3\n"
            "otelcol_receiver_accepted_log_records_total{a=\"2\"} 4\notelcol_exporter_sent_log_records 7\n")
    c = health.parse_counters(text)
    assert c["otelcol_receiver_accepted_log_records"] == 7 and c["otelcol_exporter_sent_log_records"] == 7
    with pytest.raises(health.SourceError):
        health.parse_counters("# nothing here\nfoo 1\n")


# ------------------------------------------------------------------ Kubernetes workloads + event history
def k8s_handler(req: httpx.Request) -> httpx.Response:
    recent = (NOW - timedelta(minutes=2)).strftime("%Y-%m-%dT%H:%M:%SZ")
    old = (NOW - timedelta(hours=2)).strftime("%Y-%m-%dT%H:%M:%SZ")
    p = req.url.path
    if p == "/api/v1/nodes":
        return httpx.Response(200, json={"items": [{"metadata": {"name": "trace-control-plane"},
                                                    "status": {"conditions": [{"type": "Ready", "status": "True"}],
                                                               "nodeInfo": {"kubeletVersion": "v1.31.0"}}}]})
    if p == "/apis/apps/v1/namespaces/default/deployments":
        def dep(name, desired, avail):
            return {"metadata": {"name": name, "annotations": {"deployment.kubernetes.io/revision": "3"}},
                    "spec": {"replicas": desired, "template": {"spec": {"containers": [{"image": f"img/{name}:v0.10.7"}]}}},
                    "status": {"readyReplicas": avail, "availableReplicas": avail, "updatedReplicas": desired,
                               "conditions": [{"type": "Available", "status": "True" if avail else "False", "reason": "MinimumReplicasAvailable"}]}}
        return httpx.Response(200, json={"items": [dep("frontend", 1, 1), dep("paymentservice", 1, 0)]})
    if p == "/api/v1/namespaces/default/pods":
        return httpx.Response(200, json={"items": [
            pod("frontend-7d9f8c6b5-abcde", "frontend"),
            pod("paymentservice-6c8d9f7b44-qwert", "paymentservice", ready=False, restarts=4, waiting="CrashLoopBackOff",
                last={"reason": "OOMKilled", "exitCode": 137, "finishedAt": recent})]})
    if p == "/api/v1/namespaces/default/events":
        return httpx.Response(200, json={"items": [
            {"type": "Warning", "reason": "BackOff", "count": 4, "lastTimestamp": recent,
             "message": "Back-off restarting failed container; probe to 10.244.0.7 failed",
             "involvedObject": {"kind": "Pod", "name": "paymentservice-6c8d9f7b44-qwert"}},
            {"type": "Warning", "reason": "Unhealthy", "lastTimestamp": old, "message": "old",
             "involvedObject": {"kind": "Pod", "name": "frontend-7d9f8c6b5-abcde"}},
            {"type": "Normal", "reason": "Pulled", "lastTimestamp": recent, "message": "pulled",
             "involvedObject": {"kind": "Pod", "name": "frontend-7d9f8c6b5-abcde"}}]})
    return httpx.Response(404)


def test_workloads_summarises_cluster_and_redacts():
    with ReadOnlyHttp(transport=httpx.MockTransport(k8s_handler)) as http:
        r = kubernetes.workloads(settings(), http)
    assert r.state == SourceState.OK
    assert [d.name for d in r.deployments if not d.healthy] == ["paymentservice"]
    pay = next(p for p in r.pods if p.service == "paymentservice")
    assert (pay.ready, pay.restarts, pay.waiting_reason, pay.last_termination_reason) == (False, 4, "CrashLoopBackOff", "OOMKilled")
    assert len(r.warning_events) == 1  # the 2-hour-old warning and the Normal event are excluded
    ev = r.warning_events[0]
    assert ev.service == "paymentservice" and ev.reason == "BackOff" and "10.244.0.7" not in ev.message
    assert r.nodes[0].ready


def test_workloads_reports_failure_and_disabled():
    def boom(req):
        raise httpx.ConnectError("refused", request=req)
    with ReadOnlyHttp(transport=httpx.MockTransport(boom)) as http:
        assert kubernetes.workloads(settings(), http).state == SourceState.ERROR
        r = kubernetes.workloads(settings(kubernetes_enabled=False), http)
    assert r.state == SourceState.ERROR and r.deployments == []


@pytest.mark.parametrize("kind,name,expected", [
    ("Pod", "paymentservice-7d9f8c6b5-abcde", "paymentservice"),
    ("Pod", "redis-cart-5b6f9b4c8-qwert", "redis-cart"),
    ("ReplicaSet", "checkoutservice-6c8d9f7b44", "checkoutservice"),
    ("Deployment", "frontend", "frontend"),
])
def test_object_service(kind, name, expected):
    assert kubernetes.object_service(kind, name) == expected


def loki_events_handler(req: httpx.Request) -> httpx.Response:
    t1, t2 = int((NOW - timedelta(minutes=5)).timestamp() * 1e9), int((NOW - timedelta(minutes=1)).timestamp() * 1e9)
    labels = {"service_name": "k8s-events", "k8s_deployment_name": "paymentservice", "k8s_event_uid": "u1",
              "k8s_event_reason": "BackOff", "k8s_event_type": "Warning"}
    return httpx.Response(200, json={"status": "success", "data": {"resultType": "streams", "result": [
        {"stream": {**labels, "k8s_event_count": "2"}, "values": [[str(t1), "Warning BackOff Pod/paymentservice-x-y: Back-off (count 2)"]]},
        {"stream": {**labels, "k8s_event_count": "5"}, "values": [[str(t2), "Warning BackOff Pod/paymentservice-x-y: Back-off (count 5)"]]},
    ]}})


def test_event_history_keeps_newest_line_per_event_and_matches_live_ids():
    with ReadOnlyHttp(transport=httpx.MockTransport(loki_events_handler)) as http:
        out = kubernetes.event_history(settings(), CFG, http, "paymentservice", NOW - timedelta(hours=1), NOW)
    assert out.state == SourceState.OK
    assert len(out.records) == 1
    rec = out.records[0]
    assert rec.source_record_id == "event/u1"  # same id as the live adapter -> evidence engine de-duplicates
    assert "count 5" in rec.content and rec.meta["reason"] == "BackOff" and rec.relevance == 0.8
    assert 'k8s_deployment_name="paymentservice"' in out.query


def test_event_history_validates_and_reports_errors():
    with ReadOnlyHttp(transport=httpx.MockTransport(lambda r: httpx.Response(503))) as http:
        with pytest.raises(ValueError):
            kubernetes.event_history(settings(), CFG, http, 'x"} or {a="b', NOW - timedelta(hours=1), NOW)
        out = kubernetes.event_history(settings(), CFG, http, "paymentservice", NOW - timedelta(hours=1), NOW)
    assert out.state == SourceState.ERROR and "503" in out.detail


# ------------------------------------------------------------------ fault verification
def metric_outcome(services, value, z, base=1.0, state=SourceState.OK, metric="cpu"):
    out = SourceOutcome("prometheus", "m", state, "detail", "q", NOW, NOW)
    for s in services:
        out.records.append(EvidenceDraft("prometheus", "metric", f"{metric}:{s}", s, NOW, "c", "ref", "q", value=value,
                                         metric=metric, meta={"z": z, "baseline_median": base}))
    return out


@pytest.fixture()
def quiet(monkeypatch):
    """All adapters return 'checked, nothing abnormal' unless a test overrides one."""
    monkeypatch.setattr(faults.A, "fetch_metrics", lambda s, svcs, start, end, env, metrics, label: metric_outcome(svcs, 1.0, 0.2, metric=metrics[0]))
    monkeypatch.setattr(faults.A, "fetch_kubernetes", lambda *a, **k: SourceOutcome("kubernetes", "k", SourceState.EMPTY, "", "", NOW, NOW))
    monkeypatch.setattr(faults.A, "fetch_logs", lambda *a, **k: SourceOutcome("loki", "l", SourceState.EMPTY, "", "", NOW, NOW))
    monkeypatch.setattr(faults, "query_range", lambda *a, **k: throttle_series(3.0, 3.0))
    return monkeypatch


def throttle_series(before: float, during: float, service: str = "checkoutservice") -> RangeResult:
    pts = [(NOW - timedelta(minutes=m), before) for m in range(40, 11, -1)] + [(NOW - timedelta(minutes=m), during) for m in range(9, 0, -1)]
    return RangeResult(SourceState.OK, "1 series", "q", {service: pts})


def verify(scenario, service="checkoutservice", minutes=10, http=None):
    http = http or ReadOnlyHttp(transport=httpx.MockTransport(lambda r: httpx.Response(200, json={"items": []})))
    return faults.verify_fault(settings(), CFG, TOPO, http, scenario, service, NOW - timedelta(minutes=minutes), NOW)


def test_cpu_stress_observed_from_throttling_and_latency(quiet):
    quiet.setattr(faults, "query_range", lambda *a, **k: throttle_series(2.0, 85.0))
    quiet.setattr(faults.A, "fetch_metrics", lambda s, svcs, start, end, env, metrics, label:
                  metric_outcome(svcs, 900.0, 14.0, base=80.0, metric=metrics[0]))
    r = verify("cpu_stress")
    assert r.verdict == "observed"
    thr = next(c for c in r.checks if c.signal == "cpu_throttling")
    assert thr.observed and thr.value == 85.0 and thr.baseline == 2.0
    assert not any(c.signal == "cpu" for c in r.checks)   # usage is capped by the lowered limit; not a valid signal


def test_scenario_ids_accept_member1_and_hyphen_forms(quiet):
    assert verify("cpu-stress").scenario == verify("cpu_stress").scenario == "cpu_stress"


def test_config_failure_checks_the_service_own_error_rate(quiet):
    r = verify("config_failure", "checkoutservice")
    assert {c.service for c in r.checks if c.signal == "error_rate"} >= {"checkoutservice", "frontend"}


def test_nothing_abnormal_is_not_observed(quiet):
    r = verify("cpu_stress")
    assert r.verdict == "not_observed"
    assert all(c.observed is False for c in r.checks)


def test_source_errors_make_it_inconclusive_never_not_observed(quiet):
    quiet.setattr(faults.A, "fetch_metrics", lambda *a, **k: SourceOutcome("prometheus", "m", SourceState.ERROR, "Prometheus down", "", NOW, NOW))
    quiet.setattr(faults, "query_range", lambda *a, **k: RangeResult(SourceState.ERROR, "Prometheus down", "q", {}))
    r = verify("cpu_stress")
    assert r.verdict == "inconclusive"
    assert "Prometheus down" in r.summary


def test_pod_failure_observed_from_events(quiet):
    def events(s, svc, start, end, env, aspects):
        out = SourceOutcome("kubernetes", "k", SourceState.OK, "", "", NOW, NOW)
        out.records.append(EvidenceDraft("kubernetes", "k8s_event", "event/1", svc, NOW, "c", "r", "q", meta={"reason": "Killing"}))
        return out
    quiet.setattr(faults.A, "fetch_kubernetes", events)
    r = verify("pod_failure", "paymentservice")
    ev = next(c for c in r.checks if c.signal == "k8s_events")
    assert r.verdict == "observed" and ev.observed and "Killing" in ev.detail
    assert {c.service for c in r.checks if c.signal == "error_rate"} == {"checkoutservice"}  # caller of payment


def test_memory_stress_observed_from_oomkilled_termination(quiet):
    finished = (NOW - timedelta(minutes=3)).strftime("%Y-%m-%dT%H:%M:%SZ")
    pods = {"items": [pod("currencyservice-7d9f8c6b5-abcde", "currencyservice", restarts=1,
                          last={"reason": "OOMKilled", "exitCode": 137, "finishedAt": finished})]}
    http = ReadOnlyHttp(transport=httpx.MockTransport(lambda r: httpx.Response(200, json=pods)))
    r = verify("memory_stress", "currencyservice", http=http)
    term = next(c for c in r.checks if c.signal == "termination")
    assert r.verdict == "observed" and term.observed and "OOMKilled" in term.detail


def test_events_fall_back_to_loki_history_when_api_fails(quiet):
    quiet.setattr(faults.A, "fetch_kubernetes", lambda *a, **k: SourceOutcome("kubernetes", "k", SourceState.ERROR, "down", "", NOW, NOW))
    http = ReadOnlyHttp(transport=httpx.MockTransport(loki_events_handler))
    r = verify("pod_failure", "paymentservice", http=http)
    ev = next(c for c in r.checks if c.signal == "k8s_events")
    assert ev.observed and ev.source == "loki (k8s events)"


def test_config_failure_uses_error_logs_against_before_window(quiet):
    def logs(s, svc, start, end, env, limit=25, **k):
        during = end > NOW - timedelta(minutes=1)
        out = SourceOutcome("loki", "l", SourceState.OK if during else SourceState.EMPTY, "", "", start, end)
        if during:
            out.records = [EvidenceDraft("loki", "log", f"l{i}", svc, NOW, "error", "r", "q") for i in range(7)]
        return out
    quiet.setattr(faults.A, "fetch_logs", logs)
    r = verify("config_failure", "productcatalogservice")
    log_checks = [c for c in r.checks if c.signal == "error_logs"]
    assert r.verdict == "observed"
    assert log_checks[0].observed and log_checks[0].value == 7 and log_checks[0].baseline == 0


@pytest.mark.parametrize("metric,value,z,base,expected", [
    ("restarts_5m", 2, None, 0, True),
    ("restarts_5m", 0, None, 0, False),
    ("replicas_available", 0, None, 1, True),
    ("replicas_available", 1, None, 1, False),
    ("error_rate", 35.0, 1.0, 0.1, True),      # critical rule even without a large z
    ("memory_pct", 97.0, None, None, True),
    ("latency_p95", 120.0, 2.0, 80.0, False),
    ("latency_p95", 900.0, 9.0, 80.0, True),
    ("cpu", 0.5, None, None, None),            # no baseline -> cannot decide
])
def test_metric_observed_rules(metric, value, z, base, expected):
    assert faults._metric_observed(metric, value, z, base)[0] is expected


def test_verify_fault_validation():
    with pytest.raises(ValueError, match="unknown scenario"):
        verify("disk-full")
    with pytest.raises(ValueError, match="unknown service"):
        verify("cpu_stress", "nope")
    with pytest.raises(ValueError, match="60 minutes"):
        verify("cpu_stress", minutes=90)


def test_verify_by_experiment_id(api, monkeypatch):
    from app.db.models import Experiment
    from app.db.session import SessionLocal, init_db
    init_db()
    with SessionLocal() as db:
        db.add(Experiment(id="EXP-901", scenario="cpu_stress", target="checkoutservice", duration_s=120, triggered_by="test",
                          started_at=NOW - timedelta(minutes=6), ended_at=NOW - timedelta(minutes=2)))
        db.add(Experiment(id="EXP-902", scenario="pod_failure", target="paymentservice", duration_s=60, triggered_by="test"))
        db.commit()
    body = api.get("/api/v1/telemetry/verify-fault", params={"experiment_id": "EXP-901"}).json()
    assert body["scenario"] == "cpu_stress" and body["service"] == "checkoutservice"
    assert datetime.fromisoformat(body["window_end"]) < NOW - timedelta(minutes=1)   # the experiment's own end, not "now"
    r = api.get("/api/v1/telemetry/verify-fault", params={"experiment_id": "EXP-902"})
    assert r.status_code == 422 and "never applied" in r.json()["detail"]
    assert api.get("/api/v1/telemetry/verify-fault", params={"experiment_id": "EXP-999"}).status_code == 422
    assert api.get("/api/v1/telemetry/verify-fault").status_code == 422


def test_every_scenario_describes_its_signals():
    ids = {s["id"] for s in faults.describe_scenarios()}
    assert ids == {"pod_failure", "cpu_stress", "memory_stress", "network_latency", "config_failure"}


# ------------------------------------------------------------------ API + CLI (conftest makes every source unreachable)
@pytest.fixture()
def api():
    app = FastAPI()
    app.include_router(telemetry_router)
    return TestClient(app)


def test_api_health_reports_unreachable_sources_as_errors(api):
    r = api.get("/api/v1/telemetry/health", params={"fresh": "true"})
    assert r.status_code == 200
    body = r.json()
    assert body["overall"] == "ERROR"
    assert {row["traces"] for row in body["services"]} == {"unknown"}


def test_api_scenarios_and_validation(api):
    assert len(api.get("/api/v1/telemetry/scenarios").json()) == 5
    assert api.get("/api/v1/telemetry/verify-fault", params={"scenario": "disk-full", "service": "frontend"}).status_code == 422
    assert api.get("/api/v1/telemetry/kubernetes/events/history", params={"service": "nope"}).status_code == 404
    r = api.get("/api/v1/telemetry/verify-fault", params={"scenario": "cpu_stress", "service": "checkoutservice", "minutes": 5})
    assert r.status_code == 200 and r.json()["verdict"] == "inconclusive"  # sources down: never "not observed"


def test_cli_exit_codes(capsys):
    assert cli_main(["health"]) == 1
    assert "overall: ERROR" in capsys.readouterr().out
    assert cli_main(["fault", "--scenario", "cpu_stress", "--service", "nope"]) == 2
