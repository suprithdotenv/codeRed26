"""Simulated-scenario mode: evidence comes from a fixture, is labelled synthetic, and never touches the live telemetry. Gemini is not involved here."""
from datetime import timedelta
from pathlib import Path

import pytest

from app.core.config import Settings
from app.db.models import EvidenceRecord, Incident
from app.db.session import SessionLocal
from app.services import adapters as A
from app.services import evidence as E
from app.services import investigation as I
from app.services.topology import get_topology
from tests.test_api import client  # noqa: F401
from tests.test_investigation import _clean_db, _incident  # noqa: F401

FIXTURE = Path(__file__).resolve().parents[1] / "fixtures" / "insufficient_evidence.json"


def _s():
    return Settings(_env_file=None, evidence_fixture_file=FIXTURE)


def test_fixture_collection_never_queries_live_sources_and_labels_everything_synthetic(client, monkeypatch):
    def boom(*a, **k):
        raise AssertionError("a live adapter was called in simulated-scenario mode")
    for n in ("fetch_metrics", "fetch_logs", "fetch_traces", "fetch_kubernetes"):
        monkeypatch.setattr(A, n, boom)
    iid = _incident(client)
    db = SessionLocal()
    try:
        inc = db.get(Incident, iid)
        _, rows = E.collect_initial(db, _s(), inc, get_topology())
        recs = db.query(EvidenceRecord).filter_by(incident_id=iid).all()
        states = E.quality(db, iid)
    finally:
        db.close()
    assert len(recs) == 2 and all(r.source == "prometheus" and r.meta.get("synthetic") is True for r in recs)
    assert states["loki"] == "ERROR" and states["jaeger"] == "EMPTY" and states["kubernetes"] == "ERROR" and states["prometheus"] == "OK"


def test_follow_up_requests_are_answered_from_the_fixture_or_honestly_refused(client):
    from app.services.evidence import Context
    ctx = E.Context(incident_id="X", origin="checkoutservice", environment="local", incident_time=__import__("datetime").datetime.now(__import__("datetime").timezone.utc),
                    start=__import__("datetime").datetime.now(__import__("datetime").timezone.utc) - timedelta(minutes=15), end=__import__("datetime").datetime.now(__import__("datetime").timezone.utc),
                    services=["checkoutservice"], alerting=["checkoutservice"])
    cpu = I.execute_request(_s(), {"source": "prometheus", "service": "checkoutservice", "metric": "cpu_cores"}, ctx)
    assert cpu.state.value == "OK" and cpu.records[0].meta["synthetic"] is True
    jaeger = I.execute_request(_s(), {"source": "jaeger", "service": "checkoutservice"}, ctx)
    assert jaeger.state.value == "ERROR" and not jaeger.records and "no data in this simulated scenario" in jaeger.detail
