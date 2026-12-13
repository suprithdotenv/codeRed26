"""Incident grouping (R7), evidence collection (R8), investigation retry (R9) and the recovery lifecycle (R10).
Every test starts from empty tables; the telemetry sources are unreachable by design (see conftest.py)."""
from datetime import datetime, timedelta, timezone

import pytest

from tests.test_api import client, ev  # noqa: F401  (fixtures/helpers)

NOW = datetime.now(timezone.utc)


@pytest.fixture(autouse=True)
def _clean_db(client):
    from app.db.session import Base, engine
    with engine.begin() as c:
        for t in reversed(Base.metadata.sorted_tables):
            c.execute(t.delete())
    yield


def post(client, service, metric="error_rate", at=None, **kw):
    return client.post("/api/v1/incidents/events", json=ev(service, metric=metric, at=at or NOW, **kw)).json()


# ----------------------------------------------------------------------------- R7 grouping
def test_cascade_inside_the_window_joins_one_incident(client):
    a = post(client, "productcatalogservice", "replicas_available")
    b = post(client, "frontend", "latency_p95", at=NOW + timedelta(seconds=60))          # direct caller: a symptom
    c = post(client, "recommendationservice", "latency_p95", at=NOW + timedelta(seconds=75))  # direct caller too
    assert a["action"] == "created" and b["action"] == "joined" and c["action"] == "joined"
    assert b["incident_id"] == a["incident_id"] == c["incident_id"]


def test_a_later_unrelated_fault_does_not_join_a_cleared_incident(client):
    a = post(client, "productcatalogservice", "replicas_available")
    # 4 minutes later nothing in incident A has fired again; frontend is a neighbour, but the incident is quiet
    b = post(client, "frontend", "latency_p95", at=NOW + timedelta(minutes=4))
    assert b["action"] == "created" and b["incident_id"] != a["incident_id"]


def test_two_hops_is_not_related(client):
    # frontend -> checkoutservice -> paymentservice: frontend is a caller of payment only transitively
    a = post(client, "paymentservice")
    b = post(client, "frontend", "latency_p95", at=NOW + timedelta(seconds=30))
    assert b["action"] == "created" and b["incident_id"] != a["incident_id"]


def test_services_that_do_not_touch_stay_separate(client):
    a = post(client, "paymentservice")
    b = post(client, "adservice", "latency_p95", at=NOW + timedelta(seconds=20))
    assert b["incident_id"] != a["incident_id"]


def test_same_service_new_metric_joins(client):
    a = post(client, "currencyservice", "restarts_5m")
    b = post(client, "currencyservice", "memory_pct", at=NOW + timedelta(seconds=40))
    assert b["action"] == "joined" and b["incident_id"] == a["incident_id"]


def test_old_incident_refreshes_its_own_alert_but_absorbs_nothing_new(client):
    old = post(client, "paymentservice", at=NOW - timedelta(minutes=45))          # incident is 45 minutes old
    again = post(client, "paymentservice", at=NOW)                                   # same alert still firing
    assert again["action"] == "deduplicated" and again["incident_id"] == old["incident_id"]
    other = post(client, "checkoutservice", "latency_p95", at=NOW + timedelta(seconds=10))  # a NEW alert: too old to join
    assert other["action"] == "created" and other["incident_id"] != old["incident_id"]


def _no_alert_since(iid, when):
    """The incident has had no alert since `when` (neither an update nor an alert after it)."""
    from app.db.models import Incident
    from app.db.session import SessionLocal
    db = SessionLocal()
    try:
        inc = db.get(Incident, iid)
        inc.last_updated_at = when
        inc.last_alert_at = when
        for a in inc.alerts:
            a.last_seen_at = when          # per-service health follows each alert's own last-seen time
        db.commit()
    finally:
        db.close()


def _touch(iid, when):
    from app.db.models import Incident
    from app.db.session import SessionLocal
    db = SessionLocal()
    try:
        db.get(Incident, iid).last_updated_at = when
        db.commit()
    finally:
        db.close()


def test_a_lingering_alert_does_not_keep_an_incident_open_to_new_neighbouring_faults(client):
    """The measured failure: cpu_stress on frontend left a latency alert that kept being re-observed, so a memory fault on its
    direct neighbour currencyservice ~5 minutes later was absorbed into the same incident."""
    first = post(client, "frontend", "latency_p95", at=NOW)
    for k in range(1, 12):                                                          # re-observed every 30 s for 5.5 minutes
        _touch(first["incident_id"], NOW + timedelta(seconds=30 * (k - 1)))         # the clock that real polling would have advanced
        assert post(client, "frontend", "latency_p95", at=NOW + timedelta(seconds=30 * k))["action"] == "deduplicated"
    _touch(first["incident_id"], NOW + timedelta(seconds=330))
    later = post(client, "currencyservice", "restarts_5m", at=NOW + timedelta(seconds=340))   # direct callee, but a new fault
    assert later["action"] == "created" and later["incident_id"] != first["incident_id"]


def test_a_real_cascade_still_joins_while_the_origin_alert_is_fresh(client):
    first = post(client, "currencyservice", "restarts_5m", at=NOW)
    for k in range(1, 4):
        _touch(first["incident_id"], NOW + timedelta(seconds=30 * (k - 1)))
        post(client, "currencyservice", "restarts_5m", at=NOW + timedelta(seconds=30 * k))
    _touch(first["incident_id"], NOW + timedelta(seconds=90))
    sym = post(client, "frontend", "error_rate", at=NOW + timedelta(seconds=100))   # inside 180 s of the newest NEW alert
    assert sym["action"] == "joined" and sym["incident_id"] == first["incident_id"]


def test_a_continuing_alert_never_opens_a_duplicate_incident(client):
    first = post(client, "paymentservice")
    for k in range(1, 6):
        r = post(client, "paymentservice", at=NOW + timedelta(seconds=30 * k))
        assert r["action"] == "deduplicated" and r["incident_id"] == first["incident_id"]
    assert client.get("/api/v1/incidents").json()["total"] == 1


def test_replaying_five_fault_runs_gives_separate_incidents(client):
    """The shape of the audit's EXP-020..024: faults on different services a few minutes apart must not merge."""
    runs = [("productcatalogservice", "replicas_available"), ("frontend", "latency_p95"), ("currencyservice", "restarts_5m"),
            ("recommendationservice", "latency_p95")]
    ids = [post(client, svc, m, at=NOW + timedelta(minutes=5 * i))["incident_id"] for i, (svc, m) in enumerate(runs)]
    assert len(set(ids)) == 4


# ----------------------------------------------------------------------------- R8 evidence: incremental, stable IDs, all services
from app.core.config import Settings  # noqa: E402
from app.db.models import EvidenceRecord, Incident, InvestigationRound, SourceResultRow  # noqa: E402
from app.db.session import SessionLocal  # noqa: E402
from app.schemas.common import SourceState  # noqa: E402
from app.services import adapters as A  # noqa: E402
from app.services import evidence as E  # noqa: E402
from app.services.topology import get_topology  # noqa: E402


class World:
    """A controllable stand-in for the four read-only sources: whatever is in `data` is what the 'sources' return."""

    def __init__(self):
        self.data: dict[tuple[str, str], list[A.EvidenceDraft]] = {}

    def draft(self, source, service, rec_id, text, at=None):
        d = A.EvidenceDraft(source, {"loki": "log", "jaeger": "trace", "prometheus": "metric", "kubernetes": "k8s_event"}[source], rec_id,
                            service, at or NOW, text, "http://src/x", "q", relevance=0.8)
        self.data.setdefault((source, service), []).append(d)
        return d

    def outcome(self, source, service, start, end):
        recs = [d for d in self.data.get((source, service), [])]
        return A.SourceOutcome(source, f"{source}: {service}", SourceState.OK if recs else SourceState.EMPTY, f"{len(recs)}", "q", start, end, recs)


@pytest.fixture()
def world(monkeypatch):
    w = World()
    monkeypatch.setattr(A, "fetch_metrics", lambda s, services, start, end, env, *a, **k: A.SourceOutcome(
        "prometheus", "metrics", SourceState.OK, "0", "q", start, end,
        [d for sv in services for d in w.data.get(("prometheus", sv), [])]))
    monkeypatch.setattr(A, "fetch_logs", lambda s, svc, start, end, env, *a, **k: w.outcome("loki", svc, start, end))
    monkeypatch.setattr(A, "fetch_traces", lambda s, svc, start, end, env, *a, **k: w.outcome("jaeger", svc, start, end))
    monkeypatch.setattr(A, "fetch_kubernetes", lambda s, svc, start, end, env, *a, **k: w.outcome("kubernetes", svc, start, end))
    return w


def _evidence(client, iid):
    return client.get(f"/api/v1/incidents/{iid}/evidence").json()


def test_refresh_is_incremental_ids_stay_stable_and_duplicates_add_nothing(client, world):
    iid = post(client, "paymentservice")["incident_id"]
    world.draft("loki", "paymentservice", "pod@1", "card declined for order 1")
    r1 = client.post(f"/api/v1/incidents/{iid}/evidence/refresh")
    assert r1.status_code == 200 and r1.json()["added"] == 1 and r1.json()["new_ids"] == ["EV-001"]
    first = {e["evidence_id"]: e["content"] for e in _evidence(client, iid)["evidence"]}

    r2 = client.post(f"/api/v1/incidents/{iid}/evidence/refresh")            # nothing new at the sources
    assert r2.status_code == 200 and r2.json()["added"] == 0 and r2.json()["total"] == 1

    world.draft("loki", "paymentservice", "pod@2", "card declined for order 2")   # one genuinely new record
    r3 = client.post(f"/api/v1/incidents/{iid}/evidence/refresh").json()
    assert r3["added"] == 1 and r3["new_ids"] == ["EV-002"]

    now = {e["evidence_id"]: e["content"] for e in _evidence(client, iid)["evidence"]}
    assert now["EV-001"] == first["EV-001"]                                   # the first record kept its ID and content
    assert list(now) == ["EV-001", "EV-002"] and len(set(now)) == 2           # no duplicate IDs
    rounds = [r["round"] for r in _evidence(client, iid)["retrievals"]]
    assert rounds == sorted(rounds) and len(set(rounds)) >= 3                  # every refresh is its own, logged round


def test_the_same_source_record_seen_twice_is_stored_once(client, world):
    iid = post(client, "paymentservice")["incident_id"]
    world.draft("jaeger", "paymentservice", "trace-abc", "slow checkout trace")
    world.draft("jaeger", "paymentservice", "trace-abc", "slow checkout trace")   # same record returned twice by the source
    client.post(f"/api/v1/incidents/{iid}/evidence/refresh")
    client.post(f"/api/v1/incidents/{iid}/evidence/refresh")
    assert len(_evidence(client, iid)["evidence"]) == 1


def test_next_evidence_id_follows_the_highest_issued_not_the_row_count(client):
    iid = post(client, "paymentservice")["incident_id"]
    db = SessionLocal()
    try:
        for n in (1, 3):  # a gap: EV-002 does not exist
            db.add(EvidenceRecord(incident_id=iid, evidence_id=f"EV-{n:03d}", round=0, source="loki", kind="log", source_record_id=f"r{n}",
                                  service="paymentservice", environment="e", timestamp=NOW, content="x", source_ref="u", query="q", relevance=0.5, meta={}))
        db.commit()
        assert E._next_ev(db, iid) == 3          # next issued is EV-004, never a re-used EV-003
    finally:
        db.close()


def test_refresh_covers_every_affected_service_and_reaches_the_newest_alert(client, world):
    t0 = NOW - timedelta(minutes=20)
    iid = post(client, "paymentservice", at=t0)["incident_id"]
    _touch(iid, t0)
    assert post(client, "checkoutservice", "latency_p95", at=t0 + timedelta(seconds=150))["incident_id"] == iid   # caller of payment
    _touch(iid, t0 + timedelta(seconds=150))
    assert post(client, "frontend", "latency_p95", at=t0 + timedelta(seconds=300))["incident_id"] == iid          # caller of checkout
    for svc in ("paymentservice", "checkoutservice", "frontend"):
        world.draft("loki", svc, f"{svc}@1", f"{svc} error line")
        world.draft("kubernetes", svc, f"{svc}-k8s", f"{svc} pod event")
    client.post(f"/api/v1/incidents/{iid}/evidence/refresh")
    ev = _evidence(client, iid)["evidence"]
    assert {e["service"] for e in ev} == {"paymentservice", "checkoutservice", "frontend"}
    db = SessionLocal()
    try:
        inc = db.get(Incident, iid)
        ctx = E.resolve_context(inc, get_topology())
        assert ctx.end >= max(a.detected_at for a in inc.alerts)             # the window is not stuck at first-alert + 5 min
    finally:
        db.close()


def test_a_collection_already_running_is_refused_not_duplicated(client, world):
    iid = post(client, "paymentservice")["incident_id"]
    lock = E._lock_for(iid)
    assert lock.acquire(blocking=False)
    try:
        assert client.post(f"/api/v1/incidents/{iid}/evidence/refresh").status_code == 409
    finally:
        lock.release()
    assert client.post(f"/api/v1/incidents/{iid}/evidence/refresh").status_code == 200


def test_evidence_reports_when_it_was_collected_and_whether_it_is_stale(client, world):
    iid = post(client, "paymentservice")["incident_id"]
    before = _evidence(client, iid)
    assert before["stale"] is True and before["collected_at"] is None          # never collected
    client.post(f"/api/v1/incidents/{iid}/evidence/refresh")
    after = _evidence(client, iid)
    assert after["stale"] is False and after["collected_at"] is not None


def test_auto_collect_gathers_evidence_for_new_and_grown_incidents(client, world, monkeypatch):
    monkeypatch.setattr("app.core.config.get_settings", lambda: Settings(_env_file=None, auto_collect_evidence=True, evidence_min_interval_s=0))
    world.draft("loki", "paymentservice", "p@1", "payment line")
    iid = post(client, "paymentservice")["incident_id"]                         # background task runs inside TestClient
    ev = _evidence(client, iid)
    assert [e["service"] for e in ev["evidence"]] == ["paymentservice"] and ev["stale"] is False

    world.draft("loki", "checkoutservice", "c@1", "checkout line")
    real_now = lambda: datetime.now(timezone.utc)  # noqa: E731  (alerts are stamped at poll time, before collection)
    assert post(client, "checkoutservice", "latency_p95", at=real_now())["incident_id"] == iid
    ev = _evidence(client, iid)
    assert {e["service"] for e in ev["evidence"]} == {"paymentservice", "checkoutservice"}

    n = len(_evidence(client, iid)["retrievals"])
    post(client, "paymentservice", at=real_now())                               # same alert again: nothing changed, nothing to gather
    assert len(_evidence(client, iid)["retrievals"]) == n


def test_auto_collect_is_throttled_and_can_be_switched_off(client, world, monkeypatch):
    monkeypatch.setattr("app.core.config.get_settings", lambda: Settings(_env_file=None, auto_collect_evidence=False))
    iid = post(client, "paymentservice")["incident_id"]
    assert _evidence(client, iid)["evidence"] == [] and _evidence(client, iid)["retrievals"] == []
    monkeypatch.setattr("app.core.config.get_settings", lambda: Settings(_env_file=None, auto_collect_evidence=True, evidence_min_interval_s=3600))
    world.draft("loki", "paymentservice", "p@1", "payment line")
    E.auto_collect(iid)                                                          # first collection happens (never collected)
    n = len(_evidence(client, iid)["retrievals"])
    assert n > 0
    post(client, "checkoutservice", "latency_p95", at=datetime.now(timezone.utc))   # stale again, but collected moments ago
    assert len(_evidence(client, iid)["retrievals"]) == n


# ----------------------------------------------------------------------------- R9 retry after ai_unavailable
def test_ai_unavailable_never_locks_the_incident_and_history_is_kept(client, world):
    iid = post(client, "paymentservice")["incident_id"]
    for expected in (1, 2, 3):
        assert client.post(f"/api/v1/incidents/{iid}/investigate").status_code == 202
        rounds = client.get(f"/api/v1/incidents/{iid}/investigation").json()["rounds"]
        assert [r["round"] for r in rounds] == list(range(1, expected + 1))
        assert all(r["status"] == "ai_unavailable" for r in rounds)


def test_a_real_investigation_still_blocks_a_second_one(client, world):
    iid = post(client, "paymentservice")["incident_id"]
    db = SessionLocal()
    try:
        db.add(InvestigationRound(incident_id=iid, round=1, status="completed", model="m"))
        db.commit()
    finally:
        db.close()
    assert client.post(f"/api/v1/incidents/{iid}/investigate").status_code == 409


def test_retry_after_unavailable_numbers_the_new_rounds_after_the_old_ones(client, world, monkeypatch):
    """With the AI reachable again, the retry runs a real round and does not overwrite or renumber the failed one."""
    from app.services import gemini as G
    from tests.test_investigation import _reply, _settings

    iid = post(client, "paymentservice")["incident_id"]
    assert client.post(f"/api/v1/incidents/{iid}/investigate").status_code == 202       # recorded as ai_unavailable (round 1)
    import json as _json

    import httpx

    def handler(request):
        return httpx.Response(200, json=_reply(status="concluded"))
    db = SessionLocal()
    try:
        from app.services import investigation as I
        inc = db.get(Incident, iid)
        res = I.investigate(db, _settings(), inc, get_topology(), transport=httpx.MockTransport(handler))
        rows = list(db.query(InvestigationRound).filter_by(incident_id=iid).order_by(InvestigationRound.round))
        assert [(r.round, r.status) for r in rows][0] == (1, "ai_unavailable")          # history untouched
        assert rows[1].round == 2 and rows[1].status == "completed"                       # the retry continues the numbering
        assert res["status"] == "concluded"
    finally:
        db.close()


# ----------------------------------------------------------------------------- R10 recovery lifecycle
from app.services import recovery as rec  # noqa: E402


def auto_settings(**kw):
    return Settings(_env_file=None, auto_recovery_enabled=True, auto_recovery_quiet_s=300, recovery_required_checks=5, **kw)


def healthy(n=1):
    return [{"service": "paymentservice", "metric": "error_rate", "state": "healthy"}]


def unhealthy():
    return [{"service": "paymentservice", "metric": "error_rate", "state": "unhealthy"}]


def unverifiable():
    return [{"service": "paymentservice", "metric": "error_rate", "state": "unverifiable"}]


@pytest.fixture()
def fast(monkeypatch):
    """No waiting between checks, and the telemetry verdict is whatever the test feeds in."""
    monkeypatch.setattr(rec, "MIN_SPACING_S", 0)
    monkeypatch.setattr(rec, "UNHEALTHY_SPACING_S", 0)
    feed: list = []
    monkeypatch.setattr(rec, "_signals", lambda s, inc: feed.pop(0) if feed else healthy())
    return feed


def _quiet_incident(client, minutes=10, status="open"):
    iid = post(client, "paymentservice")["incident_id"]
    db = SessionLocal()
    try:
        inc = db.get(Incident, iid)
        inc.last_updated_at = datetime.now(timezone.utc) - timedelta(minutes=minutes)
        inc.status = status
        db.commit()
    finally:
        db.close()
    return iid


def _sweep(s=None):
    db = SessionLocal()
    try:
        return rec.auto_sweep(db, s or auto_settings())
    finally:
        db.close()


def _state(client, iid):
    d = client.get(f"/api/v1/incidents/{iid}").json()
    return d["status"], d["recovery_status"]


def test_automatic_recovery_is_off_by_default():
    assert Settings(_env_file=None).auto_recovery_enabled is False
    assert Settings(_env_file=None).recovery_required_checks >= 5


def test_a_fresh_incident_is_not_touched(client, fast):
    iid = post(client, "paymentservice")["incident_id"]
    assert _sweep()["started"] == [] and _state(client, iid) == ("open", "not_started")


def test_nothing_starts_while_the_switch_is_off(client, fast):
    iid = _quiet_incident(client)
    db = SessionLocal()
    try:
        res = rec.auto_sweep(db, Settings(_env_file=None))
    finally:
        db.close()
    assert res["started"] == [] and _state(client, iid) == ("open", "not_started")


def test_quiet_incident_starts_monitoring_and_resolves_only_after_five_healthy_checks(client, fast):
    iid = _quiet_incident(client)
    assert _sweep()["started"] == [iid]                       # sweep 1: starts + first healthy check
    for k in range(2, 5):
        _sweep()
        assert _state(client, iid) == ("open", "monitoring"), f"resolved too early after check {k}"
    last = _sweep()                                             # the fifth consecutive healthy check
    assert last["resolved"] == [iid] and _state(client, iid) == ("open", "recovered")
    v = client.get(f"/api/v1/incidents/{iid}/recovery").json()
    assert v["started_automatically"] is True and v["required"] == 5
    assert [e["event"] for e in v["events"]] == ["auto_started"]
    assert len(v["history"]) == 5 and all(h["healthy"] for h in v["history"])      # marker rows are not shown as checks


def test_an_unhealthy_check_resets_the_streak(client, fast):
    iid = _quiet_incident(client)
    fast.extend([healthy(), healthy(), healthy(), unhealthy()])
    for _ in range(4):
        _sweep()
    assert _state(client, iid) == ("open", "monitoring")
    for _ in range(4):                                          # four healthy in a row is still not five
        _sweep()
        assert _state(client, iid)[0] == "open"
    _sweep()
    assert _state(client, iid) == ("open", "recovered")


def test_signals_that_cannot_be_verified_never_resolve(client, fast):
    iid = _quiet_incident(client)
    fast.extend([unverifiable()] * 12)
    for _ in range(12):
        _sweep()
    assert _state(client, iid) == ("open", "monitoring")


def test_investigating_and_awaiting_review_are_never_started_or_resolved(client, fast):
    a = _quiet_incident(client, status="investigating")
    r = _sweep()
    assert r["started"] == [] and _state(client, a) == ("investigating", "not_started")
    db = SessionLocal()
    try:                                                         # verification already running, then someone starts reviewing
        b_id = post(client, "adservice", "latency_p95")["incident_id"]
        b = db.get(Incident, b_id)
        b.last_updated_at = datetime.now(timezone.utc) - timedelta(minutes=10)
        db.commit()
    finally:
        db.close()
    assert b_id in _sweep()["started"]
    db = SessionLocal()
    try:
        db.get(Incident, b_id).status = "awaiting_review"
        db.commit()
    finally:
        db.close()
    for _ in range(8):
        res = _sweep()
        assert b_id in res["paused"] and b_id not in res["resolved"]
    assert _state(client, b_id) == ("awaiting_review", "monitoring")


def test_an_alert_firing_again_cancels_automatic_verification(client, fast):
    iid = _quiet_incident(client)
    _sweep(); _sweep()
    assert _state(client, iid) == ("open", "monitoring")
    assert post(client, "paymentservice", at=datetime.now(timezone.utc))["action"] == "deduplicated"   # the alert is firing again
    assert _state(client, iid) == ("open", "not_started")
    v = client.get(f"/api/v1/incidents/{iid}/recovery").json()
    assert [e["event"] for e in v["events"]] == ["auto_started", "auto_reopened"] and v["started_automatically"] is False
    assert _sweep()["started"] == []                            # it was just updated, so it is not quiet again yet


def test_refire_on_the_last_check_discards_the_streak_and_needs_five_new_healthy_checks(client, fast):
    """Observed live on INC-053 (4 of 5 healthy checks, then a new fault): the incident must stay open and the next
    verification must count five fresh checks, not one."""
    iid = _quiet_incident(client)
    while len(client.get(f"/api/v1/incidents/{iid}/recovery").json()["history"]) < 4:
        _sweep()
    assert _state(client, iid) == ("open", "monitoring")
    assert post(client, "paymentservice", at=datetime.now(timezone.utc))["action"] == "deduplicated"
    assert _state(client, iid) == ("open", "not_started")                       # cancelled one check before resolving
    for _ in range(6):
        _sweep()
    assert _state(client, iid) == ("open", "not_started")                       # quiet period has not elapsed again
    db = SessionLocal()
    try:
        db.get(Incident, iid).last_updated_at = datetime.now(timezone.utc) - timedelta(minutes=10)
        db.commit()
    finally:
        db.close()
    before = len(client.get(f"/api/v1/incidents/{iid}/recovery").json()["history"])
    for n in range(1, 8):
        _sweep()
        state = _state(client, iid)
        if state[0] == "resolved":
            break
    v = client.get(f"/api/v1/incidents/{iid}/recovery").json()
    assert state == ("open", "recovered")
    assert len(v["history"]) - before == 5 and v["history"][-1]["consecutive_healthy"] == 5   # five NEW checks, none reused
    assert [e["event"] for e in v["events"]] == ["auto_started", "auto_reopened", "auto_started"]


def test_engineer_started_verification_keeps_its_own_rules(client, fast):
    iid = post(client, "paymentservice")["incident_id"]
    assert client.post(f"/api/v1/incidents/{iid}/recovery/start").status_code == 200
    for _ in range(3):
        _sweep(Settings(_env_file=None))                        # switch off: manual verification is still checked
    assert _state(client, iid) == ("open", "recovered")     # 3 checks, as before
    assert client.get(f"/api/v1/incidents/{iid}/recovery").json()["required"] == 3


def test_preview_changes_nothing_and_explains_each_incident(client, fast):
    quiet = _quiet_incident(client)
    fresh = post(client, "adservice", "latency_p95")["incident_id"]
    review = _quiet_incident(client, status="awaiting_review")
    before = [_state(client, i) for i in (quiet, fresh, review)]
    body = client.get("/api/v1/incidents/lifecycle/preview").json()
    rows = {r["incident_id"]: r for r in body["incidents"]}
    assert rows[quiet]["action"] == "would_start_and_could_resolve"
    assert rows[fresh]["action"] == "wait"
    assert rows[review]["action"] == "never_auto_resolved"
    assert body["settings"]["enabled"] is False
    assert [_state(client, i) for i in (quiet, fresh, review)] == before          # nothing was written
    db = SessionLocal()
    try:
        assert db.query(rec.RecoveryCheck).count() == 0
    finally:
        db.close()


def test_sweep_endpoint_is_what_the_worker_calls(client, fast):
    iid = post(client, "paymentservice")["incident_id"]
    res = client.post("/api/v1/incidents/lifecycle/sweep")
    assert res.status_code == 200 and set(res.json()) == {"started", "checked", "resolved", "paused"}
    assert _state(client, iid) == ("open", "not_started")


def test_incidents_before_the_cutoff_are_never_handled_automatically(client, fast):
    old = _quiet_incident(client, minutes=60)
    new = post(client, "adservice", "latency_p95")["incident_id"]
    db = SessionLocal()
    try:
        inc = db.get(Incident, new)
        inc.last_updated_at = datetime.now(timezone.utc) - timedelta(minutes=10)
        db.get(Incident, old).first_detected_at = datetime.now(timezone.utc) - timedelta(hours=2)
        db.commit()
        s = auto_settings(auto_recovery_since=datetime.now(timezone.utc) - timedelta(minutes=30))
        prev = {r["incident_id"]: r["action"] for r in rec.lifecycle_preview(db, s)}
        assert prev[old] == "out_of_scope" and prev[new] == "would_start_and_could_resolve"
        res = rec.auto_sweep(db, s)
    finally:
        db.close()
    assert res["started"] == [new] and _state(client, old) == ("open", "not_started")


# ----------------------------------------------------------------------------- service health reflects current signals
def _health(client, sid):
    n = next(x for x in client.get("/api/v1/topology").json()["nodes"] if x["id"] == sid)
    return n["health"], n["health_reason"], n["active_incident_ids"]


def test_a_service_with_a_fresh_incident_shows_failing_and_a_quiet_one_does_not(client):
    from app.db.models import WorkerHeartbeat
    iid = post(client, "paymentservice", "replicas_available", current_value=0)["incident_id"]   # telemetry: no replicas available
    db = SessionLocal()
    try:
        db.add(WorkerHeartbeat(worker_id="w", last_poll_at=datetime.now(timezone.utc), last_success_at=datetime.now(timezone.utc), interval_seconds=30))
        db.commit()
    finally:
        db.close()
    assert _health(client, "paymentservice")[0] == "failing"
    _no_alert_since(iid, datetime.now(timezone.utc) - timedelta(minutes=20))             # no alert for 20 minutes
    health, reason, ids = _health(client, "paymentservice")
    assert health == "healthy" and iid in reason and ids == [iid]                       # honest reason; still linked to the incident
    assert _health(client, "checkoutservice")[0] == "healthy"                           # callers are no longer 'degraded' by it either


def test_health_comes_from_telemetry_not_from_incident_severity_or_dependencies(client):
    """A critical alert whose value shows degradation is Degraded, not Failing; its callers keep their own health; it is not called the root cause."""
    from app.db.models import WorkerHeartbeat
    post(client, "paymentservice", "error_rate", current_value=12)       # critical rule fired, but only 12 % of requests fail
    db = SessionLocal()
    try:
        db.add(WorkerHeartbeat(worker_id="w", last_poll_at=datetime.now(timezone.utc), last_success_at=datetime.now(timezone.utc), interval_seconds=30))
        db.commit()
    finally:
        db.close()
    assert _health(client, "paymentservice")[0] == "degraded"
    assert _health(client, "checkoutservice")[0] == "healthy"            # depends on it, shows no anomaly of its own
    assert _health(client, "frontend")[0] == "healthy"


def test_a_services_own_incident_wins_over_a_neighbour_match(client):
    """Measured: adservice and cartservice failed one minute apart. frontend (caller of both) joined the adservice incident, which made
    cartservice 'related' to it, so the next cartservice alert joined it instead of its own incident."""
    ad = post(client, "adservice", "replicas_available", at=NOW)["incident_id"]
    cart = post(client, "cartservice", "replicas_available", at=NOW + timedelta(seconds=30))
    assert cart["action"] == "created" and cart["incident_id"] != ad          # not a neighbour of adservice: independent fault
    fe = post(client, "frontend", "error_rate", at=NOW + timedelta(seconds=60))   # ambiguous symptom: caller of both
    assert fe["action"] == "joined" and fe["incident_id"] == cart["incident_id"]  # most recently alerting incident
    again = post(client, "cartservice", "pods_unready", at=NOW + timedelta(seconds=90))
    assert again["incident_id"] == cart["incident_id"]                        # its own incident, never the adservice one
    incs = {i["id"]: i for i in client.get("/api/v1/incidents").json()["items"]}
    assert ad in incs and "cartservice" not in client.get(f"/api/v1/incidents/{ad}").json()["related_services"]


def test_independent_faults_do_not_chain_together_through_a_shared_caller(client):
    """Measured live (EXP-050..052): recommendationservice, adservice and cartservice failed minutes apart. frontend, a caller of all
    three, joined the first incident as a symptom; the later faults then matched it as 'neighbours of a member' and all merged."""
    rec_ = post(client, "recommendationservice", "latency_p95", at=NOW)
    sym = post(client, "frontend", "latency_p95", at=NOW + timedelta(seconds=5))
    assert sym["action"] == "joined" and sym["incident_id"] == rec_["incident_id"]        # a real symptom: frontend calls it
    _touch(rec_["incident_id"], NOW + timedelta(seconds=5))
    ad = post(client, "adservice", "replicas_available", at=NOW + timedelta(seconds=60))
    _touch(ad["incident_id"], NOW + timedelta(seconds=60))
    cart = post(client, "cartservice", "replicas_available", at=NOW + timedelta(seconds=120))
    assert ad["action"] == "created" and cart["action"] == "created"
    assert len({rec_["incident_id"], ad["incident_id"], cart["incident_id"]}) == 3
    first = client.get(f"/api/v1/incidents/{rec_['incident_id']}").json()
    assert first["service"] == "recommendationservice" and set(first["related_services"]) == {"frontend"}


def test_a_root_cause_detected_after_its_symptom_still_joins(client):
    """frontend alerts first (a symptom); currencyservice, which it calls, is detected a minute later: same problem."""
    fe = post(client, "frontend", "latency_p95", at=NOW)
    _touch(fe["incident_id"], NOW)
    cur = post(client, "currencyservice", "restarts_5m", at=NOW + timedelta(seconds=60))
    assert cur["action"] == "joined" and cur["incident_id"] == fe["incident_id"]
    inc = client.get(f"/api/v1/incidents/{fe['incident_id']}").json()
    assert inc["service"] == "currencyservice"                                             # origin moves to the deepest alerting service


def test_a_symptom_two_hops_above_a_cascade_still_joins_through_its_direct_callee(client):
    pay = post(client, "paymentservice", "error_rate", at=NOW)
    _touch(pay["incident_id"], NOW)
    chk = post(client, "checkoutservice", "error_rate", at=NOW + timedelta(seconds=30))     # calls payment
    _touch(chk["incident_id"], NOW + timedelta(seconds=30))
    fe = post(client, "frontend", "error_rate", at=NOW + timedelta(seconds=60))             # calls checkout
    assert chk["incident_id"] == pay["incident_id"] == fe["incident_id"]


def test_recovery_ignores_a_memory_level_shift_the_detector_would_not_alert_on(client, monkeypatch):
    """INC-050/051 (live): a replaced pod settled at 51% instead of 41% memory; the old band called that unhealthy for ever."""
    from types import SimpleNamespace
    from app.services.prom import SourceState
    iid = post(client, "currencyservice", "memory_pct")["incident_id"]
    db = SessionLocal()
    try:
        inc = db.get(Incident, iid)
        t0 = inc.first_detected_at if inc.first_detected_at.tzinfo else inc.first_detected_at.replace(tzinfo=timezone.utc)
        quiet = [(t0 - timedelta(minutes=45 - i), 41.0 + (i % 3) * 0.3) for i in range(40)]

        def feed(last):
            pts = quiet + [(t0 + timedelta(minutes=i), last) for i in range(1, 5)]
            return SimpleNamespace(state=SourceState.OK, detail="", series={"currencyservice": pts})
        monkeypatch.setattr(rec, "service_series", lambda *a, **k: feed(51.0))
        sigs = {x["metric"]: x for x in rec._signals(auto_settings(), inc)}
        assert sigs["memory_pct"]["state"] == "healthy"
        monkeypatch.setattr(rec, "service_series", lambda *a, **k: feed(85.0))      # a genuine rise toward the limit is still unhealthy
        sigs = {x["metric"]: x for x in rec._signals(auto_settings(), inc)}
        assert sigs["memory_pct"]["state"] == "unhealthy"
    finally:
        db.close()


def test_verified_recovery_does_not_close_the_incident_only_the_engineer_does(client):
    """Recovery verified (healthy telemetry) is a fact about the service. Closing the incident is a human decision, with a written reason."""
    from app.db.models import Incident
    iid = post(client, "paymentservice", "error_rate")["incident_id"]
    db = SessionLocal()
    try:
        inc = db.get(Incident, iid); inc.recovery_status = "recovered"; db.commit()
    finally:
        db.close()
    assert client.get(f"/api/v1/incidents/{iid}").json()["status"] != "resolved"
    assert client.post(f"/api/v1/incidents/{iid}/resolve", json={"note": "ok"}).status_code == 422          # a real note is required
    r = client.post(f"/api/v1/incidents/{iid}/resolve", json={"note": "Verified healthy for 5 checks; closing."})
    assert r.status_code == 200
    d = client.get(f"/api/v1/incidents/{iid}").json()
    assert d["status"] == "resolved" and d["recovery_status"] == "recovered"


def _topo(client):
    return {n["id"]: n for n in client.get("/api/v1/topology").json()["nodes"]}


def _wake_worker():
    from app.db.models import WorkerHeartbeat
    db = SessionLocal()
    try:
        db.add(WorkerHeartbeat(worker_id="w", last_poll_at=datetime.now(timezone.utc), last_success_at=datetime.now(timezone.utc), interval_seconds=30)); db.commit()
    finally:
        db.close()


def test_every_alerting_service_is_observed_degraded_but_only_one_is_the_structural_origin(client):
    """INC-074 in the field: productcatalogservice raised pods_unready, then its callers frontend and recommendationservice raised their own latency alerts.
    Each of the three has telemetry of its own, so each is Degraded; only the deepest one is the *structural* suspected origin. An unrelated service stays healthy."""
    iid = post(client, "productcatalogservice", "pods_unready", current_value=1, trigger="critical_rule", at=NOW)["incident_id"]
    post(client, "frontend", "latency_p95", current_value=667, unit="ms", trigger="statistical", at=NOW + timedelta(seconds=50))
    post(client, "recommendationservice", "latency_p95", current_value=98, unit="ms", trigger="statistical", at=NOW + timedelta(seconds=80))
    _wake_worker()
    t = _topo(client)
    for svc in ("productcatalogservice", "frontend", "recommendationservice"):
        assert t[svc]["health"] == "degraded" and t[svc]["is_alerting"] is True, svc
        assert t[svc]["alert_signals"][0]["incident_id"] == iid
    assert t["productcatalogservice"]["is_suspected_origin"] and not t["frontend"]["is_suspected_origin"]
    assert "structural hypothesis" in t["productcatalogservice"]["origin_basis"] and "direct signal" in t["productcatalogservice"]["origin_basis"]
    assert t["checkoutservice"]["health"] == "healthy" and t["checkoutservice"]["is_alerting"] is False      # a caller with no alert of its own
    inc = client.get(f"/api/v1/incidents/{iid}").json()
    assert inc["alerting_services"][0] == "productcatalogservice" and set(inc["alerting_services"]) == {"productcatalogservice", "frontend", "recommendationservice"}
    assert "statistical" not in inc["origin_basis"] and "direct signal" in inc["origin_basis"]


def test_origin_basis_says_when_the_origin_rests_on_a_statistical_anomaly_only(client):
    iid = post(client, "paymentservice", "latency_p95", trigger="statistical", current_value=300, unit="ms")["incident_id"]
    assert "statistical anomaly only" in client.get(f"/api/v1/incidents/{iid}").json()["origin_basis"]


def test_needs_investigation_is_one_server_side_definition(client):
    from app.db.models import InvestigationRound
    iid = post(client, "paymentservice", "error_rate", at=datetime.now(timezone.utc))["incident_id"]
    assert client.get(f"/api/v1/incidents/{iid}").json()["needs_investigation"] is True
    db = SessionLocal()
    try:
        db.add(InvestigationRound(incident_id=iid, round=1, status="completed", model="m", duration_ms=1, context_chars=1, started_at=datetime.now(timezone.utc))); db.commit()
    finally:
        db.close()
    assert client.get(f"/api/v1/incidents/{iid}").json()["needs_investigation"] is False                    # an investigation exists
    old = post(client, "adservice", "error_rate", at=datetime.now(timezone.utc) - timedelta(hours=3))["incident_id"]
    _no_alert_since(old, datetime.now(timezone.utc) - timedelta(hours=3))
    assert client.get(f"/api/v1/incidents/{old}").json()["needs_investigation"] is False                    # old and quiet: backlog, not an alarm


def test_dismiss_removes_the_card_only_and_changes_no_other_lifecycle_fact(client):
    iid = post(client, "paymentservice", "error_rate", at=datetime.now(timezone.utc))["incident_id"]
    r = client.post(f"/api/v1/incidents/{iid}/dismiss", json={"actor": "eng"})
    assert r.status_code == 200
    d = client.get(f"/api/v1/incidents/{iid}").json()
    assert d["dismissed_at"] and d["acknowledged_at"]                         # acknowledged and dismissed from the overview
    assert d["status"] in ("open", "investigating", "awaiting_review") and d["recovery_status"] != "recovered"   # not resolved, not recovered
    assert iid in {i["id"] for i in client.get("/api/v1/incidents").json()["items"]}   # history intact
    assert _topo(client)["paymentservice"]["health"] == "degraded" or _topo(client)["paymentservice"]["health"] == "unknown"  # the service state is untouched


def test_impact_steps_follow_callers_breadth_first_and_leave_unrelated_services_out():
    from app.services.live import impact_steps
    from app.services.topology import get_topology
    topo = get_topology()
    steps = impact_steps(topo, "productcatalogservice")
    got = {s["service"]: s["depth"] for s in steps}
    assert set(got) == topo.transitive_callers("productcatalogservice")      # exactly the callers, transitively
    assert got["frontend"] == 1 and got["checkoutservice"] == 1 and got["loadgenerator"] == 2
    assert "redis-cart" not in got and "paymentservice" not in got            # callees and unrelated services are never impacted
    assert all(a["depth"] <= b["depth"] for a, b in zip(steps, steps[1:]))    # outward, in order


def test_event_bus_orders_replays_and_reports_gaps():
    from app.services.events import EventBus
    b = EventBus()
    a, c = b.publish("x"), b.publish("y")
    assert c["seq"] == a["seq"] + 1
    ev, gap = b.since(a["seq"])
    assert [e["event_type"] for e in ev] == ["y"] and not gap
    for _ in range(600):
        b.publish("z")
    assert b.since(0)[1] is True                                              # asked for more than is kept: resync from REST


def _experiment(db, **kw):
    from app.db.models import Experiment
    now = datetime.now(timezone.utc)
    e = Experiment(id=kw.pop("id", "EXP-T1"), scenario="cpu_stress", target="paymentservice", params={}, duration_s=120, status="running", triggered_by="t",
                   original={}, steps=[], created_at=now - timedelta(seconds=40), started_at=now - timedelta(seconds=30), **kw)
    db.add(e); db.commit()
    return e


def test_injection_progress_is_driven_by_facts_not_timers(client):
    from app.db.models import Experiment
    from app.services import events, live
    db = SessionLocal()
    try:
        _experiment(db)
        p = live.injection_progress(db)
        st = {s["id"]: s["state"] for s in p["stages"]}
        assert st["prepare"] == "done" and st["inject"] == "done"
        assert st["telemetry"] == "current" and st["alert"] == "pending" and st["incident"] == "pending"      # nothing detected yet, however long it has been
        assert p["outcome"] == "running" and p["incident"] is None and p["can_stop"] is True
        # a real alert on the target, inside the window, creates the incident
        iid = post(client, "paymentservice", "error_rate", at=datetime.now(timezone.utc))["incident_id"]
        events.publish("incident.created", incident_id=iid, service_id="paymentservice")
        p = live.injection_progress(db)
        st = {s["id"]: s["state"] for s in p["stages"]}
        assert st["alert"] == "done" and st["incident"] == "done" and st["publish"] == "done"
        assert p["outcome"] == "detected" and p["incident"]["id"] == iid and p["incident"]["alert"]["metric"] == "error_rate"
    finally:
        db.close()


def test_a_finished_run_that_never_alerted_says_so_and_a_failed_injection_reports_its_error(client):
    from app.services import live
    db = SessionLocal()
    try:
        e = _experiment(db, id="EXP-T2")
        e.status, e.ended_at, e.rollback_status = "completed", datetime.now(timezone.utc), "done"; db.commit()
        p = live.injection_progress(db)
        st = {s["id"]: s["state"] for s in p["stages"]}
        assert p["outcome"] == "no_detection" and st["telemetry"] == "failed" and st["publish"] == "pending" and p["reason"]
        e2 = _experiment(db, id="EXP-T3")
        e2.status, e2.started_at, e2.error = "failed", None, "injection failed: boom"; db.commit()
        db.refresh(e2)
        p = live.injection_progress(db)
        assert p["outcome"] == "failed" and p["error"] == "injection failed: boom" and {s["id"]: s["state"] for s in p["stages"]}["inject"] == "failed" and p["can_rollback"]
    finally:
        db.close()


def test_a_recommendation_without_a_command_is_advice_not_blocked_and_a_fallback_is_offered_once(client):
    from app.db.models import Incident, Remediation
    from app.core.config import get_settings
    from app.services import investigation as inv
    from app.services.topology import get_topology
    iid = post(client, "paymentservice", "pods_unready", current_value=1, trigger="critical_rule")["incident_id"]
    db = SessionLocal()
    try:
        inc = db.get(Incident, iid)
        # Gemini answered with prose and no command: advice, approvable, nothing "blocked"
        adv = inv.propose_remediation(db, get_settings(), inc, get_topology(), action="Review the probe settings", rationale="r", command=None, risks=[], expected_outcome="e", source="gemini", evidence=[])
        assert adv.status == "proposed" and adv.safety_verdict == "advisory" and adv.command is None
        assert inv.ensure_recommendation(db, get_settings(), inc, get_topology()) is None          # a usable one exists: no duplicate
        db.delete(adv); db.commit()
        r = inv.ensure_recommendation(db, get_settings(), inc, get_topology())                       # nothing usable: a rule-based one from the incident's own alert
        assert r.source == "rules" and r.status == "proposed" and r.safety_verdict == "allowed"
        assert r.command == f"kubectl rollout restart deployment/paymentservice -n {get_settings().kubernetes_namespace}" and "pods_unready" in r.rationale
        assert inv.ensure_recommendation(db, get_settings(), inc, get_topology()) is None          # idempotent
    finally:
        db.close()
    assert client.post(f"/api/v1/incidents/{iid}/remediations/suggest").status_code == 200


def test_guidance_can_be_approved_but_a_command_that_failed_the_gate_cannot(client):
    from app.db.models import Incident
    from app.core.config import get_settings
    from app.services import investigation as inv
    from app.services.topology import get_topology
    iid = post(client, "paymentservice", "pods_unready", current_value=1, trigger="critical_rule")["incident_id"]
    client.post(f"/api/v1/incidents/{iid}/decision", json={"decision": "confirm"})
    db = SessionLocal()
    try:
        inc = db.get(Incident, iid)
        adv = inv.propose_remediation(db, get_settings(), inc, get_topology(), action="Review the probe settings", rationale="r", command=None, risks=[], expected_outcome="e", source="gemini", evidence=[])
        bad = inv.propose_remediation(db, get_settings(), inc, get_topology(), action="Delete it", rationale="r", command="kubectl delete deployment/paymentservice", risks=[], expected_outcome="e", source="gemini", evidence=[])
        adv_id, bad_id = adv.id, bad.id
        assert bad.status == "blocked"
    finally:
        db.close()
    assert client.post(f"/api/v1/incidents/{iid}/remediations/{adv_id}/decision", json={"decision": "approve"}).status_code == 200
    r = client.post(f"/api/v1/incidents/{iid}/remediations/{bad_id}/decision", json={"decision": "approve"})
    assert r.status_code in (409, 422)                                  # blocked recommendations are never approvable
