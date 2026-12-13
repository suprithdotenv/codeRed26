"""The list views must cost a CONSTANT number of SQL statements, however many incidents exist. A hosted database turns every statement into a
network round trip, so a per-incident query (an N+1) once made the incident list take ~20 s. These tests count statements, not time."""
from datetime import datetime, timedelta, timezone

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import event

from app.db.session import engine
from app.main import app


@pytest.fixture()
def client():
    with TestClient(app) as c:
        yield c


def _ev(service, metric, at):
    return {"service": service, "metric": metric, "trigger": "critical_rule", "severity": "critical", "detected_at": at.isoformat()}


def _count(client, path):
    n = {"n": 0}

    def bump(*_a):
        n["n"] += 1
    event.listen(engine, "before_cursor_execute", bump)
    try:
        r = client.get(path)
    finally:
        event.remove(engine, "before_cursor_execute", bump)
    assert r.status_code == 200
    return n["n"]


SERVICES = ["frontend", "checkoutservice", "paymentservice", "cartservice", "shippingservice", "emailservice", "currencyservice", "adservice"]


PATHS = ["/api/v1/incidents", "/api/v1/topology", "/api/v1/overview", "/api/v1/live/state"]


def test_list_views_do_not_query_per_incident(client):
    base = datetime.now(timezone.utc) - timedelta(hours=3)
    for i, svc in enumerate(SERVICES[:2]):                       # a couple of incidents, each with an alert
        client.post("/api/v1/incidents/events", json=_ev(svc, "error_rate", base + timedelta(minutes=i)))
    few = {p: _count(client, p) for p in PATHS}
    total_few = client.get("/api/v1/incidents").json()["total"]
    for svc in SERVICES[2:]:                                     # six more services: six more incidents
        client.post("/api/v1/incidents/events", json=_ev(svc, "error_rate", base))
    total_many = client.get("/api/v1/incidents").json()["total"]
    assert total_many >= total_few + 4, "the test must add several new incidents to mean anything"
    for p in PATHS:
        many = _count(client, p)
        assert many <= few[p] + 2, f"{p}: {few[p]} statements with {total_few} incidents, {many} with {total_many}: it queries per incident again"
        assert many <= 14, f"{p} uses {many} statements"
