"""API hardening: optional bearer token, mutating-request rate limit, security headers, no open CORS."""
import pytest

from app.core import security
from app.core.config import Settings
from tests.test_api import client, ev  # noqa: F401


@pytest.fixture(autouse=True)
def _clean_db(client):
    from app.db.session import Base, engine
    with engine.begin() as c:
        for t in reversed(Base.metadata.sorted_tables):
            c.execute(t.delete())
    yield


def _settings(monkeypatch, **kw):
    s = Settings(_env_file=None, **kw)
    monkeypatch.setattr(security, "get_settings", lambda: s)


def test_no_token_configured_leaves_the_api_open_for_local_use(client, monkeypatch):
    _settings(monkeypatch, rate_limit_per_min=0)
    assert client.get("/api/v1/incidents").status_code == 200


def test_token_is_required_everywhere_except_health(client, monkeypatch):
    _settings(monkeypatch, api_token="s3cret-token", rate_limit_per_min=0)
    assert client.get("/api/v1/health").status_code == 200
    for method, path in [("get", "/api/v1/incidents"), ("get", "/api/v1/admin/experiments"), ("get", "/api/v1/telemetry/health"),
                         ("post", "/api/v1/incidents/events"), ("post", "/api/v1/admin/experiments")]:
        r = getattr(client, method)(path)
        assert r.status_code == 401, (method, path)
    assert client.get("/api/v1/incidents", headers={"Authorization": "Bearer wrong"}).status_code == 401
    assert client.get("/api/v1/incidents", headers={"Authorization": "Bearer s3cret-token"}).status_code == 200
    assert client.get("/api/v1/incidents", headers={"X-TRACE-Token": "s3cret-token"}).status_code == 200


def test_rejected_requests_never_reach_the_handlers(client, monkeypatch):
    _settings(monkeypatch, api_token="t", rate_limit_per_min=0)
    r = client.post("/api/v1/incidents/events", json=ev("paymentservice"))
    assert r.status_code == 401
    monkeypatch.setattr(security, "get_settings", lambda: Settings(_env_file=None, rate_limit_per_min=0))
    assert client.get("/api/v1/incidents").json()["total"] == 0          # nothing was created by the rejected request


def test_mutating_requests_are_rate_limited_but_reads_are_not(client, monkeypatch):
    _settings(monkeypatch, rate_limit_per_min=3)
    codes = [client.post("/api/v1/incidents/events", json=ev("paymentservice")).status_code for _ in range(5)]
    assert codes[:3] == [200, 200, 200] or all(c in (200, 201) for c in codes[:3])
    assert codes[3:] == [429, 429]
    assert all(client.get("/api/v1/incidents").status_code == 200 for _ in range(10))


def test_security_headers_and_no_cors(client, monkeypatch):
    _settings(monkeypatch, rate_limit_per_min=0)
    r = client.get("/api/v1/health", headers={"Origin": "https://evil.example"})
    assert r.headers["x-content-type-options"] == "nosniff" and r.headers["x-frame-options"] == "DENY"
    assert "access-control-allow-origin" not in r.headers      # cross-origin browser access is not granted
    pre = client.options("/api/v1/admin/experiments", headers={"Origin": "https://evil.example", "Access-Control-Request-Method": "POST"})
    assert "access-control-allow-origin" not in pre.headers


def test_the_token_is_never_logged_or_shown_in_settings_repr():
    assert "s3cret" not in repr(Settings(_env_file=None, api_token="s3cret-token"))


def test_sqlite_is_configured_for_concurrent_writers():
    from sqlalchemy import text

    from app.db.session import engine
    with engine.connect() as c:
        assert c.execute(text("PRAGMA journal_mode")).scalar() == "wal"
        assert int(c.execute(text("PRAGMA busy_timeout")).scalar()) >= 10000
        assert int(c.execute(text("PRAGMA foreign_keys")).scalar()) == 1
