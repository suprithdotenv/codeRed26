"""Hosting configuration: database URL forms, CORS, and the start-up retry. No network and no PostgreSQL server needed."""
import pytest
from sqlalchemy.exc import OperationalError

from app.core.config import Settings


@pytest.fixture(autouse=True)
def _clean_env(monkeypatch):
    for k in ("TRACE_DATABASE_URL", "DATABASE_URL", "TRACE_CORS_ORIGINS"):
        monkeypatch.delenv(k, raising=False)


@pytest.mark.parametrize("given,expected", [
    ("postgres://u:p@h:5432/d", "postgresql+psycopg://u:p@h:5432/d"),
    ("postgresql://u:p@h:5432/d?sslmode=require", "postgresql+psycopg://u:p@h:5432/d?sslmode=require"),
    ("postgresql+psycopg://u:p@h/d", "postgresql+psycopg://u:p@h/d"),
    ("sqlite:////tmp/x.db", "sqlite:////tmp/x.db"),
])
def test_database_url_is_normalised(monkeypatch, given, expected):
    monkeypatch.setenv("DATABASE_URL", given)
    assert Settings().database_url == expected


def test_trace_prefixed_url_wins_over_the_plain_one(monkeypatch):
    monkeypatch.setenv("DATABASE_URL", "postgres://a/a")
    monkeypatch.setenv("TRACE_DATABASE_URL", "sqlite:////tmp/b.db")
    assert Settings().database_url == "sqlite:////tmp/b.db"


def test_default_is_local_sqlite():
    assert Settings().database_url.startswith("sqlite:///")


def test_cors_is_off_by_default_and_never_a_wildcard(monkeypatch):
    assert Settings().cors_origin_list == []
    monkeypatch.setenv("TRACE_CORS_ORIGINS", "https://a.example.com/, https://b.example.com")
    assert Settings().cors_origin_list == ["https://a.example.com", "https://b.example.com"]
    monkeypatch.setenv("TRACE_CORS_ORIGINS", "https://a.example.com,*")
    with pytest.raises(ValueError):
        Settings()


def test_init_db_retries_a_connection_failure_then_succeeds(monkeypatch):
    from app.db import session
    calls = []

    def flaky(_eng):
        calls.append(1)
        if len(calls) < 3:
            raise OperationalError("select 1", {}, Exception("connection refused"))
    monkeypatch.setattr(session, "migrate", flaky)
    session.init_db(attempts=5, delay_s=0)
    assert len(calls) == 3


def test_init_db_gives_up_and_raises_after_the_last_attempt(monkeypatch):
    from app.db import session
    monkeypatch.setattr(session, "migrate", lambda _e: (_ for _ in ()).throw(OperationalError("x", {}, Exception("down"))))
    with pytest.raises(OperationalError):
        session.init_db(attempts=2, delay_s=0)
