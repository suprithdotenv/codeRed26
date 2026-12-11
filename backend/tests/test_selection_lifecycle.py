"""Evidence-source selection, the incident lifecycle and the load-generator reader.

Telemetry systems and the Gemini transport are faked with fixed responses, to prove how TRACE handles what they say. These are
protocol tests: they do not show that a live Gemini produces a good diagnosis (that was checked separately against the real API,
see docs/verification/COMPLETE_FRONTEND_FUNCTIONAL_AUDIT.md)."""
import json
from datetime import datetime, timedelta, timezone

import httpx
import pytest

from app.core.config import Settings, get_settings
from app.db.models import Experiment, Incident, InvestigationRound, RecoveryCheck
from app.db.session import SessionLocal
from app.schemas.common import SourceState
from app.services import adapters as A
from app.services import evidence as E
from app.services import evidence_sources as ES
from app.services import investigation as I
from app.services import lifecycle as LC
from app.services import loadgen as LG
from app.services.topology import get_topology
from app.telemetry.http import ReadOnlyHttp
from tests.test_api import client, ev  # noqa: F401  (fixtures/helpers)

NOW = datetime.now(timezone.utc)
TRACE = "a" * 32


@pytest.fixture(autouse=True)
def _clean_db(client):
    from app.db.session import Base, engine
    with engine.begin() as c:
        for t in reversed(Base.metadata.sorted_tables):
            c.execute(t.delete())
    yield


@pytest.fixture(autouse=True)
def _probes(monkeypatch):
    """Reachability probes are faked: metrics, logs up; traces down; Kubernetes up."""
    monkeypatch.setattr(ES, "live_availability", lambda s, ttl=10.0: {
        "prometheus": {"available": True, "detail": "Reachable", "latency_ms": 3.0}, "loki": {"available": True, "detail": "Reachable", "latency_ms": 4.0},
        "jaeger": {"available": False, "detail": "Unreachable (ConnectError)", "latency_ms": None}, "kubernetes": {"available": True, "detail": "Reachable", "latency_ms": 2.0}})


def _incident(client, service="paymentservice"):
    return client.post("/api/v1/incidents/events", json=ev(service, metric="error_rate", at=NOW - timedelta(minutes=2))).json()["incident_id"]


def _seed(iid, with_traces=True):
    """Real-shaped evidence for three systems: a log and a trace that share a trace id, a metric, and a failed Kubernetes query."""
    db = SessionLocal()
    try:
        inc = db.get(Incident, iid)
        ctx = E.resolve_context(inc, get_topology())
        d = lambda *a, **k: A.EvidenceDraft(*a, source_ref="http://x/y", query="q", **k)   # noqa: E731
        outs = [
            A.SourceOutcome("loki", "logs: paymentservice", SourceState.OK, "1 line", "q", ctx.start, ctx.end,
                            [d("loki", "log", "pod@1", inc.service, NOW - timedelta(seconds=40), "payment failed: upstream timeout", relevance=0.9, trace_id=TRACE)]),
            A.SourceOutcome("prometheus", "metrics", SourceState.OK, "1", "q", ctx.start, ctx.end,
                            [d("prometheus", "metric", "m@1", inc.service, NOW - timedelta(seconds=30), "Error rate 42 %", relevance=0.8, value=42.0, unit="%", metric="error_rate")]),
            A.SourceOutcome("kubernetes", "k8s: paymentservice", SourceState.ERROR, "Kubernetes API unreachable", "q", ctx.start, ctx.end, []),
        ]
        if with_traces:
            outs.append(A.SourceOutcome("jaeger", "traces", SourceState.OK, "1", "q", ctx.start, ctx.end,
                                        [d("jaeger", "trace", f"t@{TRACE}", inc.service, NOW - timedelta(seconds=35), "trace with 1 error span", relevance=0.7, trace_id=TRACE)]))
        E.persist(db, get_settings(), iid, 0, ctx.environment, outs)
    finally:
        db.close()


# ----------------------------------------------------------------------------------- what can be sent
def test_sources_summary_reports_each_system_from_real_stored_state(client):
    iid = _incident(client)
    pre = client.get(f"/api/v1/incidents/{iid}/evidence/sources").json()
    assert [x["source"] for x in pre["sources"]] == ["prometheus", "loki", "jaeger", "kubernetes"]
    assert all(x["state"] == "not_collected" and x["records"] == 0 and not x["usable"] for x in pre["sources"]), "nothing collected means nothing usable"
    _seed(iid)
    d = client.get(f"/api/v1/incidents/{iid}/evidence/sources").json()
    by = {x["source"]: x for x in d["sources"]}
    assert by["loki"]["records"] == 1 and by["loki"]["usable"] and by["loki"]["services"] == ["paymentservice"] and by["loki"]["first_at"]
    assert by["loki"]["title"] == "Logs (Loki)" and by["prometheus"]["title"] == "Metrics (Prometheus)" and by["jaeger"]["title"] == "Traces (Jaeger)"
    assert by["kubernetes"]["state"] == "error" and by["kubernetes"]["records"] == 0 and not by["kubernetes"]["usable"], "a failed source stays failed and unusable"
    assert "unreachable" in by["kubernetes"]["state_detail"].lower()
    assert by["jaeger"]["available"] is False and by["jaeger"]["records"] == 1, "reachability now and records stored earlier are separate facts"
    assert by["loki"]["window_start"] and by["loki"]["window_end"] and by["loki"]["queries"] == 1


def test_gemini_is_reported_blocked_when_no_key_is_configured(client):
    iid = _incident(client)
    g = client.get(f"/api/v1/incidents/{iid}/evidence/sources").json()["gemini"]
    assert g["available"] is False and "TRACE_GEMINI_API_KEY" in g["detail"] and g["model"] is None


def test_summary_never_contains_the_api_key(client, monkeypatch):
    iid = _incident(client)
    monkeypatch.setenv("TRACE_GEMINI_API_KEY", "SECRET-KEY-VALUE-123")
    monkeypatch.setenv("TRACE_GEMINI_MODEL", "m")
    get_settings.cache_clear()
    try:
        r = client.get(f"/api/v1/incidents/{iid}/evidence/sources")
        assert r.json()["gemini"]["available"] is True and "SECRET-KEY-VALUE-123" not in r.text
        assert "SECRET-KEY-VALUE-123" not in client.get(f"/api/v1/incidents/{iid}/evidence/package").text
    finally:
        monkeypatch.undo()
        get_settings.cache_clear()


# ----------------------------------------------------------------------------------- the package Gemini receives
def test_package_contains_only_the_selected_sources_and_says_what_was_left_out(client):
    iid = _incident(client)
    _seed(iid)
    pk = client.get(f"/api/v1/incidents/{iid}/evidence/package?sources=loki").json()
    p = pk["package"]
    assert {e["source"] for e in p["evidence"]} == {"loki"} and pk["records_by_source"] == {"loki": 1}
    assert p["selected_sources"] == ["loki"] and p["not_selected_sources"] == ["prometheus", "jaeger", "kubernetes"]
    assert set(p["evidence_quality"]) == {"loki"}, "quality of unselected sources is not reported as if it had been sent"
    assert all(g["source"] == "loki" for g in p["evidence_gaps"])
    full = client.get(f"/api/v1/incidents/{iid}/evidence/package").json()["package"]
    assert len(full["evidence"]) == 3 and full["not_selected_sources"] == []


def test_package_links_records_that_share_a_trace_id_and_gives_dependencies(client):
    iid = _incident(client)
    _seed(iid)
    p = client.get(f"/api/v1/incidents/{iid}/evidence/package").json()["package"]
    assert len(p["correlations"]) == 1
    c = p["correlations"][0]
    assert c["trace_id"] == TRACE and c["sources"] == ["jaeger", "loki"] and len(c["evidence"]) == 2
    only_logs = client.get(f"/api/v1/incidents/{iid}/evidence/package?sources=loki").json()["package"]
    assert only_logs["correlations"] == [], "one record alone is not a correlation"
    deps = p["dependencies"]
    assert {"from": "checkoutservice", "to": "paymentservice", "from_in_scope": False, "to_in_scope": True} in deps["calls"], \
        "the caller of the failing service is shown even though it has no evidence, and marked as out of scope"
    assert not any(c["from"] == "paymentservice" and c["to"] == "checkoutservice" for c in deps["calls"]), "direction matters"
    assert "not Kubernetes deployments" in deps["meaning"]
    assert p["dependency_hint"]["suspected_origin_is_structural_only"] is True and "root cause" in p["dependency_hint"]["note"]


def test_package_rejects_unknown_or_empty_source_lists(client):
    iid = _incident(client)
    assert client.get(f"/api/v1/incidents/{iid}/evidence/package?sources=loki,shell").status_code == 422
    assert client.get(f"/api/v1/incidents/{iid}/evidence/package?sources=").status_code == 422


def test_size_limit_drops_least_relevant_records_and_counts_them_per_source(client):
    iid = _incident(client)
    _seed(iid)
    db = SessionLocal()
    try:
        inc = db.get(Incident, iid)
        from app.services import evidence_package as EP
        ctx = E.resolve_context(inc, get_topology())
        full = EP.build(db, Settings(_env_file=None), inc, ctx, 1)
        assert full["omitted_evidence"] == 0 and len(full["evidence"]) == 3
        limit = len(json.dumps(full, default=str)) - 50               # just too small for all three records
        small = EP.build(db, Settings(_env_file=None, max_prompt_chars=limit), inc, ctx, 1)
        assert small["omitted_evidence"] == 1 and small["omitted_by_source"] == {"jaeger": 1}, "the least relevant record (the trace, 0.7) goes first, and is counted"
        assert {e["source"] for e in small["evidence"]} == {"loki", "prometheus"} and len(json.dumps(small, default=str)) <= limit
    finally:
        db.close()


# ----------------------------------------------------------------------------------- starting an investigation
def test_start_rejects_bad_selections_and_selections_with_no_stored_evidence(client):
    iid = _incident(client)
    assert client.post(f"/api/v1/incidents/{iid}/investigate", json={"sources": []}).status_code == 422
    assert client.post(f"/api/v1/incidents/{iid}/investigate", json={"sources": ["loki", "shell"]}).status_code == 422
    r = client.post(f"/api/v1/incidents/{iid}/investigate", json={"sources": ["loki"]})
    assert r.status_code == 409 and "nothing real to send" in r.json()["detail"], "no stored evidence: refuse instead of sending an empty package"
    _seed(iid)
    assert client.post(f"/api/v1/incidents/{iid}/investigate", json={"sources": ["kubernetes"]}).status_code == 409, "a source whose collection failed holds no records"
    ok = client.post(f"/api/v1/incidents/{iid}/investigate", json={"sources": ["loki", "prometheus"]})
    assert ok.status_code == 202 and ok.json()["sources"] == ["loki", "prometheus"]


def _gemini_reply(**over):
    h = {"rank": 1, "cause": "Upstream timeout in the payment path", "service": "paymentservice", "confidence": "medium", "supporting_evidence": ["EV-001"],
         "contradicting_evidence": [], "reasoning": "log shows timeout", "status": "supported", "symptoms": ["checkout fails"],
         "affected_services": ["checkoutservice"], "uncertainty": "traces were not sent",
         "claims": [{"type": "fact", "text": "payment failed", "evidence_ids": ["EV-001"], "quote": "payment failed"}]}
    body = {"hypotheses": [h], "evidence_requests": [], "remaining_uncertainties": [], "status": "concluded", "remediation": None, **over}
    return {"candidates": [{"content": {"parts": [{"text": json.dumps(body)}]}}], "usageMetadata": {"promptTokenCount": 500, "candidatesTokenCount": 80}}


def test_only_selected_evidence_is_sent_and_the_round_records_the_selection(client):
    iid = _incident(client)
    _seed(iid)
    sent = {}

    def handler(req):
        sent["body"] = json.loads(req.content)
        return httpx.Response(200, json=_gemini_reply())

    db = SessionLocal()
    try:
        inc = db.get(Incident, iid)
        s = Settings(_env_file=None, gemini_api_key="k", gemini_model="m", gemini_max_retries=0)
        import app.services.evidence as EV
        orig = EV.collect_initial
        EV.collect_initial = lambda *a, **k: (E.resolve_context(inc, get_topology()), [])     # evidence is already stored; no live collection in tests
        try:
            res = I.investigate(db, s, inc, get_topology(), transport=httpx.MockTransport(handler), sleep=lambda _: None, sources={"loki"})
        finally:
            EV.collect_initial = orig
        pkg = json.loads(sent["body"]["contents"][0]["parts"][0]["text"])
        assert {e["source"] for e in pkg["evidence"]} == {"loki"} and pkg["selected_sources"] == ["loki"]
        assert "kubernetes" in pkg["not_selected_sources"]
        row = db.query(InvestigationRound).filter_by(incident_id=iid).one()
        assert row.sources == ["loki"] and row.evidence_sent == 1 and res["status"] == "concluded"
        h = row.hypotheses[0]
        assert h["symptoms"] == ["checkout fails"] and h["affected_services"] == ["checkoutservice"] and h["uncertainty"]
    finally:
        db.close()
    inv = client.get(f"/api/v1/incidents/{iid}/investigation").json()
    assert inv["rounds"][0]["sources"] == ["loki"] and inv["rounds"][0]["evidence_sent"] == 1


def test_a_followup_query_to_a_source_the_engineer_did_not_select_is_refused(client):
    iid = _incident(client)
    db = SessionLocal()
    try:
        ctx = E.resolve_context(db.get(Incident, iid), get_topology())
        req = {"source": "jaeger", "service": ctx.services[0], "errors_only": True, "reason": "look at failing traces for this service"}
        ok, why, _ = I.validate_request(req, ctx, get_topology(), set(), NOW, sources={"loki"})
        assert not ok and "not selected" in why
        assert I.validate_request(req, ctx, get_topology(), set(), NOW, sources={"loki", "jaeger"})[0]
        assert I.validate_request(req, ctx, get_topology(), set(), NOW)[0], "no selection means all sources, as before"
    finally:
        db.close()


def test_prompt_separates_root_cause_from_symptoms_and_forbids_assuming_the_first_alert():
    p = I.SYSTEM_PROMPT
    assert "ROOT CAUSE vs SYMPTOMS" in p and '"symptoms"' in p and '"affected_services"' in p and '"uncertainty"' in p
    assert "Do NOT assume the first service that alerted" in p and "not_selected_sources" in p
    req = I.REPLY_SCHEMA["properties"]["hypotheses"]["items"]["required"]
    assert {"symptoms", "affected_services", "uncertainty"} <= set(req)


# ----------------------------------------------------------------------------------- lifecycle
def _flat_then(spike_at: datetime, before=60, spike=3.0, base=0.0, n_after=12, step=15):
    pts = [(spike_at - timedelta(seconds=step * (before - i)), base) for i in range(before)]
    pts += [(spike_at + timedelta(seconds=step * i), spike) for i in range(n_after)]
    return pts


def _fake_series(monkeypatch, pts, state=SourceState.OK):
    from app.services.prom import RangeResult
    monkeypatch.setattr(LC, "service_series", lambda s, metric, svc, a, b, step: RangeResult(state, "d", "q", {svc: pts} if pts else {}))


def test_first_abnormal_is_the_first_sample_outside_the_learned_normal_range(monkeypatch):
    fault = NOW - timedelta(minutes=5)
    _fake_series(monkeypatch, _flat_then(fault + timedelta(seconds=30), base=0.1, spike=45.0))
    r = LC.first_abnormal(Settings(_env_file=None), "error_rate", "checkoutservice", fault, NOW, NOW)
    assert r["state"] == "computed" and r["value"] == 45.0
    assert abs((r["at"] - (fault + timedelta(seconds=30))).total_seconds()) < 1, "the spike's own sample, not the alert time"


def test_first_abnormal_for_a_count_metric_is_any_move_from_the_normal_value(monkeypatch):
    fault = NOW - timedelta(minutes=5)
    _fake_series(monkeypatch, _flat_then(fault + timedelta(seconds=45), base=1.0, spike=0.0))
    r = LC.first_abnormal(Settings(_env_file=None), "replicas_available", "cartservice", fault, NOW, NOW)
    assert r["state"] == "computed" and r["value"] == 0.0


@pytest.mark.parametrize("pts,state", [([(NOW - timedelta(minutes=6, seconds=15 * i), 0.1) for i in range(5)], "not_determinable"),   # too little history
                                       ([(NOW - timedelta(seconds=15 * i), 0.1) for i in range(19, 0, -1)], "not_determinable"),        # every sample is after the fault
                                       ([], "unavailable")])
def test_first_abnormal_says_why_it_cannot_answer_instead_of_guessing(monkeypatch, pts, state):
    _fake_series(monkeypatch, pts, SourceState.OK if pts else SourceState.EMPTY)
    r = LC.first_abnormal(Settings(_env_file=None), "error_rate", "checkoutservice", NOW - timedelta(minutes=5), NOW, NOW)
    assert r["state"] == state and "at" not in r


def test_first_abnormal_is_unavailable_beyond_prometheus_retention():
    r = LC.first_abnormal(Settings(_env_file=None), "error_rate", "checkoutservice", NOW - timedelta(hours=3), NOW - timedelta(hours=3) + timedelta(minutes=2), NOW)
    assert r["state"] == "unavailable" and "retention" in r["detail"]


def test_lifecycle_reports_recorded_times_and_marks_everything_else_honestly(client, monkeypatch):
    monkeypatch.setattr(LC, "first_abnormal", lambda *a, **k: {"state": "computed", "at": NOW - timedelta(minutes=2, seconds=50), "value": 30.0, "detail": "Error rate 30 % vs a normal ~0"})
    monkeypatch.setattr(LC, "prometheus_intervals", lambda s: {"scrape_interval_s": 15, "evaluation_interval_s": 15})
    iid = _incident(client)
    db = SessionLocal()
    try:
        inc = db.get(Incident, iid)
        fault = NOW - timedelta(minutes=3)
        db.add(Experiment(id="EXP-900", scenario="config_failure", target="paymentservice", duration_s=120, triggered_by="t", started_at=fault,
                          ended_at=NOW - timedelta(minutes=1), rollback_status="done", incident_ids=[iid]))
        inc.alerts[0].prom_alert, inc.alerts[0].prom_active_at = "TraceErrorRateHigh", NOW - timedelta(minutes=2, seconds=10)
        db.commit()
        lc = LC.build(db, get_settings(), inc, NOW)
    finally:
        db.close()
    st = {x["id"]: x for x in lc["stages"]}
    assert st["fault_injected"]["state"] == "recorded" and st["fault_injected"]["since_start_s"] == 0
    assert st["first_abnormal"]["state"] == "computed" and st["first_abnormal"]["since_start_s"] == 10
    assert st["alert_fired"]["state"] == "recorded" and "TraceErrorRateHigh" in st["alert_fired"]["source"] and st["alert_fired"]["since_start_s"] == 50
    assert st["alert_received"]["state"] == "recorded" and st["incident_created"]["state"] == "recorded"
    assert st["evidence_started"]["at"] is None and st["evidence_started"]["state"] == "not_recorded"
    assert st["gemini_started"]["state"] == "not_started" and st["recovery_verified"]["state"] == "not_started" and st["recovery_verified"]["at"] is None
    assert st["fault_removed"]["state"] == "recorded"
    assert lc["intervals"]["scrape_interval_s"] == 15 and lc["anchor"] == "fault_injected"
    assert all(x["since_previous_s"] is None or x["since_previous_s"] >= 0 for x in lc["stages"])


def test_lifecycle_for_an_incident_with_no_experiment_does_not_invent_an_injection(client, monkeypatch):
    monkeypatch.setattr(LC, "first_abnormal", lambda *a, **k: {"state": "unavailable", "detail": "older than Prometheus retention (2 h), so the samples no longer exist"})
    monkeypatch.setattr(LC, "prometheus_intervals", lambda s: None)
    iid = _incident(client)
    db = SessionLocal()
    try:
        lc = LC.build(db, get_settings(), db.get(Incident, iid), NOW)
    finally:
        db.close()
    st = {x["id"]: x for x in lc["stages"]}
    assert st["fault_injected"]["state"] == "not_applicable" and st["fault_injected"]["at"] is None and "detected, not injected" in st["fault_injected"]["note"]
    assert st["first_abnormal"]["at"] is None and "retention" in st["first_abnormal"]["note"]
    assert st["alert_fired"]["state"] == "not_applicable", "TRACE's own detector raised it: no Prometheus alert time is invented"
    assert lc["anchor"] is None or lc["anchor"] == "first_abnormal"


def test_gemini_blocked_is_a_stage_state_not_a_success(client, monkeypatch):
    monkeypatch.setattr(LC, "first_abnormal", lambda *a, **k: {"state": "unavailable", "detail": "x"})
    monkeypatch.setattr(LC, "prometheus_intervals", lambda s: None)
    iid = _incident(client)
    assert client.post(f"/api/v1/incidents/{iid}/investigate").status_code == 202        # no key in tests -> ai_unavailable round
    lc = client.get(f"/api/v1/incidents/{iid}/lifecycle").json()
    g = {x["id"]: x for x in lc["stages"]}
    assert g["gemini_started"]["state"] == "blocked" and "BLOCKED" in g["gemini_started"]["note"] and g["gemini_started"]["at"] is None
    assert g["gemini_completed"]["state"] == "blocked"


def test_recovery_stages_come_from_recovery_checks(client, monkeypatch):
    monkeypatch.setattr(LC, "first_abnormal", lambda *a, **k: {"state": "unavailable", "detail": "x"})
    monkeypatch.setattr(LC, "prometheus_intervals", lambda s: None)
    iid = _incident(client)
    db = SessionLocal()
    try:
        inc = db.get(Incident, iid)
        for i, t in enumerate([NOW - timedelta(minutes=2), NOW - timedelta(minutes=1)]):
            db.add(RecoveryCheck(incident_id=iid, checked_at=t, healthy=1, signals=[], consecutive_healthy=i + 1))
        inc.recovery_status = "recovered"
        db.commit()
        st = {x["id"]: x for x in LC.build(db, get_settings(), inc, NOW)["stages"]}
    finally:
        db.close()
    assert st["recovery_started"]["state"] == "recorded" and st["recovery_verified"]["state"] == "recorded"
    assert st["recovery_verified"]["at"] > st["recovery_started"]["at"]


def test_lifecycle_route_404_for_unknown_incident(client):
    assert client.get("/api/v1/incidents/INC-999/lifecycle").status_code == 404


# ----------------------------------------------------------------------------------- load generator
LOCUST_LOG = """Type     Name                                  # reqs      # fails |    Avg     Min     Max    Med |   req/s  failures/s
--------|------------------------------------|-------|-------------|-------|-------|-------|-------|--------|-----------
GET      /                                         900     3(0.33%) |     40       3     900     16 |    0.50        0.00
POST     /cart/checkout                            300     9(3.00%) |     64       1   17480     25 |    0.20        0.10
--------|------------------------------------|-------|-------------|-------|-------|-------|-------|--------|-----------
         Aggregated                               1200    12(1.00%) |     46       1   17480     18 |    0.70        0.10
"""


def test_locust_table_is_parsed_exactly_and_the_latest_table_wins():
    older = LOCUST_LOG.replace("900", "500").replace("1200", "800")
    p = LG.parse_locust(older + LOCUST_LOG)
    assert p["requests_total"] == 1200 and p["failures_total"] == 12 and p["failure_pct"] == 1.0 and p["current_rps"] == 0.7
    assert [(e["method"], e["name"], e["requests"]) for e in p["endpoints"]] == [("GET", "/", 900), ("POST", "/cart/checkout", 300)]
    assert LG.parse_locust("nothing here yet") is None, "no table means no numbers, not zeros"


def _k8s(pod_ready=True, log=LOCUST_LOG, prom=None, fail_log=False):
    def h(req: httpx.Request) -> httpx.Response:
        u = str(req.url)
        if "/deployments/loadgenerator" in u:
            return httpx.Response(200, json={"spec": {"replicas": 1, "template": {"spec": {"containers": [{"name": "main", "image": "lg:v1", "env": [
                {"name": "FRONTEND_ADDR", "value": "frontend:80"}, {"name": "USERS", "value": "10"}, {"name": "RATE", "value": "1"}], "resources": {}}]}}}})
        if u.endswith("/log") or "/log?" in u:
            return httpx.Response(500) if fail_log else httpx.Response(200, text=log)
        if "/pods" in u:
            return httpx.Response(200, json={"items": [{"metadata": {"name": "loadgenerator-x"}, "status": {"phase": "Running", "startTime": "2026-12-10T00:00:00Z",
                                                                                                          "containerStatuses": [{"name": "main", "ready": pod_ready, "restartCount": 0}]}}]})
        if "/api/v1/query" in u:
            return httpx.Response(200, json=prom or {"status": "success", "data": {"result": [{"value": [0, "0.66"]}]}})
        return httpx.Response(404)
    return h


def _lg(handler, **kw):
    return LG.status(Settings(_env_file=None, kubernetes_enabled=True, kubernetes_url="http://k8s", prometheus_url="http://prom"),
                     http=ReadOnlyHttp(transport=httpx.MockTransport(handler)), now=NOW)


def test_loadgen_status_combines_configuration_activity_and_independent_confirmation():
    d = _lg(_k8s())
    assert d["state"] == "running" and d["config"]["target"] == "frontend:80" and d["config"]["users"] == 10 and d["config"]["spawn_rate_per_s"] == 1.0
    assert d["locust"]["requests_total"] == 1200 and d["observed_by_prometheus"]["rps"] == 0.66 and "not real people" in d["note"]
    assert d["errors"] == []


def test_loadgen_reports_a_pod_that_is_not_ready_and_never_invents_traffic():
    d = _lg(_k8s(pod_ready=False))
    assert d["state"] == "not_running" and "locust" not in d


def test_loadgen_shows_unreadable_log_and_prometheus_gap_as_errors_not_zeros():
    d = _lg(_k8s(fail_log=True, prom={"status": "success", "data": {"result": []}}))
    assert d["state"] == "running" and d.get("locust") is None and any("log" in e.lower() for e in d["errors"])
    assert d["observed_by_prometheus"]["state"] == "empty" and d["observed_by_prometheus"]["rps"] is None


def test_loadgen_with_kubernetes_disabled_is_unavailable_with_the_reason():
    d = LG.status(Settings(_env_file=None, kubernetes_enabled=False))
    assert d["state"] == "unavailable" and "disabled" in d["errors"][0].lower()
