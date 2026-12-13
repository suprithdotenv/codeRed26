"""The read cache must be fast AND never wrong: never served to an unauthenticated caller, never kept across a change, never older than its TTL."""
from types import SimpleNamespace

import pytest
from starlette.applications import Starlette
from starlette.responses import JSONResponse, PlainTextResponse
from starlette.routing import Route
from starlette.testclient import TestClient

from app.core import readcache
from app.core.readcache import REFRESH_HEADER, ReadCache


def make(ttl=60.0, cache_ref=None):
    calls = {"n": 0, "fail": False}

    async def overview(request):
        calls["n"] += 1
        return JSONResponse({"n": calls["n"]})

    async def topology(request):
        calls["n"] += 1
        return PlainTextResponse("boom", status_code=500) if calls["fail"] else JSONResponse({"ok": calls["n"]})

    async def other(request):
        calls["n"] += 1
        return JSONResponse({"n": calls["n"]})

    async def write(request):
        return JSONResponse({"done": True}, status_code=201)

    async def racing(request):                  # a write lands while this read is being computed
        calls["n"] += 1
        ReadCache.instance.clear()
        return JSONResponse({"n": calls["n"]})

    app = Starlette(routes=[Route("/api/v1/overview", overview), Route("/api/v1/topology", topology), Route("/api/v1/health", other),
                            Route("/api/v1/incidents/events", write, methods=["POST"]), Route("/api/v1/incidents/INC-1/timeline", racing)])
    app.add_middleware(ReadCache, ttl=ttl)
    return app, calls


def test_second_read_is_served_from_memory():
    app, calls = make()
    with TestClient(app) as c:
        a, b = c.get("/api/v1/overview"), c.get("/api/v1/overview")
    assert a.json() == b.json() == {"n": 1} and calls["n"] == 1


def test_query_string_is_part_of_the_key():
    app, calls = make()
    with TestClient(app) as c:
        c.get("/api/v1/overview?x=1"), c.get("/api/v1/overview?x=2"), c.get("/api/v1/overview?x=1")
    assert calls["n"] == 2


def test_only_allow_listed_paths_are_cached():
    app, calls = make()
    with TestClient(app) as c:
        c.get("/api/v1/health"), c.get("/api/v1/health")
    assert calls["n"] == 2


def test_a_write_clears_everything():
    app, calls = make()
    with TestClient(app) as c:
        c.get("/api/v1/overview")
        assert c.post("/api/v1/incidents/events", json={}).status_code == 201
        assert c.get("/api/v1/overview").json() == {"n": 2}


def test_errors_are_never_cached():
    app, calls = make()
    calls["fail"] = True
    with TestClient(app) as c:
        assert c.get("/api/v1/topology").status_code == 500
        calls["fail"] = False
        assert c.get("/api/v1/topology").status_code == 200
        assert c.get("/api/v1/topology").status_code == 200
    assert calls["n"] == 2


def test_an_entry_is_not_served_after_its_ttl(monkeypatch):
    now = {"t": 1000.0}
    monkeypatch.setattr(readcache.time, "monotonic", lambda: now["t"])
    app, calls = make(ttl=20)
    with TestClient(app) as c:
        c.get("/api/v1/overview"); now["t"] += 19; c.get("/api/v1/overview")
        assert calls["n"] == 1
        now["t"] += 2; c.get("/api/v1/overview")
    assert calls["n"] == 2


def test_refresh_header_recomputes_and_replaces_the_entry():
    app, calls = make()
    with TestClient(app) as c:
        c.get("/api/v1/overview")
        assert c.get("/api/v1/overview", headers={REFRESH_HEADER.decode(): "1"}).json() == {"n": 2}
        assert c.get("/api/v1/overview").json() == {"n": 2}          # later readers get the refreshed one
    assert calls["n"] == 2


def test_a_read_that_overlapped_a_write_is_not_stored():
    app, calls = make()
    with TestClient(app) as c:
        c.get("/api/v1/incidents/INC-1/timeline"); c.get("/api/v1/incidents/INC-1/timeline")
    assert calls["n"] == 2                                              # the first result predated the clear, so it was not kept


def test_keep_hot_lists_only_recently_used_entries(monkeypatch):
    now = {"t": 0.0}
    monkeypatch.setattr(readcache.time, "monotonic", lambda: now["t"])
    app, _ = make()
    with TestClient(app) as c:
        c.get("/api/v1/overview"); c.get("/api/v1/topology")
        cache = ReadCache.instance
        assert sorted(cache.hot_keys()) == ["/api/v1/overview?", "/api/v1/topology?"]
        now["t"] += 700
        c.get("/api/v1/overview")                                       # one is used again, one is not
        assert cache.hot_keys() == ["/api/v1/overview?"]


def test_it_sits_behind_authentication(monkeypatch):
    from app.core import security
    monkeypatch.setattr(security, "get_settings", lambda: SimpleNamespace(api_token="secret-token", rate_limit_per_min=0))
    app, calls = make()
    app.add_middleware(security.SecurityMiddleware)                      # outermost, exactly as in app.main
    with TestClient(app) as c:
        assert c.get("/api/v1/overview").status_code == 401
        assert c.get("/api/v1/overview", headers={"Authorization": "Bearer secret-token"}).status_code == 200
        assert c.get("/api/v1/overview", headers={"Authorization": "Bearer secret-token"}).status_code == 200   # now cached
        assert c.get("/api/v1/overview").status_code == 401              # a cached entry is not reachable without the token
        assert c.get("/api/v1/overview", headers={"Authorization": "Bearer wrong"}).status_code == 401
    assert calls["n"] == 1


def test_live_events_drop_the_cache():
    from app.services import events
    app, calls = make()
    with TestClient(app) as c:
        c.get("/api/v1/overview")
        events.bus.listeners.append(ReadCache.instance.clear)
        try:
            events.publish("incident.updated", incident_id="INC-X")
        finally:
            events.bus.listeners.remove(ReadCache.instance.clear)
        assert c.get("/api/v1/overview").json() == {"n": 2}


def test_cached_responses_survive_the_gzip_and_security_layers_above_it(monkeypatch):
    """Regression: the outer layers edit the response headers in place; the stored copy must stay a plain, uncompressed body."""
    import gzip
    from starlette.middleware.gzip import GZipMiddleware
    from app.core import security
    monkeypatch.setattr(security, "get_settings", lambda: SimpleNamespace(api_token=None, rate_limit_per_min=0))

    async def big(request):
        return JSONResponse({"rows": ["x" * 40] * 200})

    app = Starlette(routes=[Route("/api/v1/overview", big)])
    app.add_middleware(ReadCache, ttl=60)
    app.add_middleware(security.SecurityMiddleware)
    app.add_middleware(GZipMiddleware, minimum_size=1024)
    with TestClient(app) as c:
        first = c.get("/api/v1/overview")
        second = c.get("/api/v1/overview")           # served from the cache, then compressed by the layer above
        third = c.get("/api/v1/overview", headers={"Accept-Encoding": "identity"})
        assert first.headers.get("content-encoding") == second.headers.get("content-encoding") == "gzip"
        assert first.json() == second.json() == third.json()
        assert "content-encoding" not in third.headers
        assert ReadCache.instance.hits == 2
        raw = ReadCache.instance._d["/api/v1/overview?"]
        assert b"content-encoding" not in {k for k, _ in raw.headers} and raw.body.startswith(b"{")
