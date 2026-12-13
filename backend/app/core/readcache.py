"""Short-lived cache for the read-only pages (Overview, incident views). OFF unless TRACE_READ_CACHE_S > 0.

Why: against a hosted database every SQL statement is a network round trip, so even a handful of statements per request made the first screen
take seconds. These pages show the same data to every viewer between changes, so a response computed once can be reused.

Rules that keep it honest:
  * only GET responses with status 200 for an allow-listed set of paths are stored; nothing else is ever served from here;
  * it sits INSIDE the authentication middleware, so a request without a valid token never reaches it;
  * any non-GET request (a decision, a resolve, a new alert, an investigation start) clears everything before and after it runs, and so does
    every live event the API publishes;
  * an entry is never served older than the TTL, so a change made outside this process (a background Gemini round finishing) appears within TTL seconds;
  * a refresher re-computes the entries someone asked for recently, so a viewer within a few minutes of another one is served instantly
    and the data is at most about TTL seconds old. With nobody browsing it does nothing and costs nothing."""
from __future__ import annotations

import asyncio
import logging
import re
import threading
import time

from starlette.types import ASGIApp, Message, Receive, Scope, Send

log = logging.getLogger("trace.readcache")

_FIXED = {"/api/v1/overview", "/api/v1/topology", "/api/v1/topology/edges", "/api/v1/incidents", "/api/v1/live/state"}
_INCIDENT = re.compile(r"^/api/v1/incidents/[A-Za-z0-9_-]+(/investigation|/evidence/sources|/evidence|/timeline)?$")
REFRESH_HEADER = b"x-trace-cache-refresh"
MAX_ENTRIES = 200
MAX_BYTES = 24 * 1024 * 1024


def cacheable(path: str) -> bool:
    return path in _FIXED or bool(_INCIDENT.match(path))


class _Entry:
    __slots__ = ("status", "headers", "body", "stored", "touched")

    def __init__(self, status: int, headers: list, body: bytes):
        self.status, self.headers, self.body = status, headers, body
        self.stored = self.touched = time.monotonic()


class ReadCache:
    """ASGI middleware. `ttl` seconds; `keep_hot` seconds an entry stays on the refresher's list after its last use."""

    instance: "ReadCache | None" = None     # the one running instance (Starlette builds the middleware itself), for the refresher and the event hook

    def __init__(self, app: ASGIApp, ttl: float, keep_hot: float = 600.0) -> None:
        self.app, self.ttl, self.keep_hot = app, ttl, keep_hot
        ReadCache.instance = self
        self._d: dict[str, _Entry] = {}
        self._lock = threading.Lock()
        self.hits = self.misses = 0
        self._gen = 0        # bumped by every clear(); a response computed before a clear is never stored after it

    # ------------------------------------------------------------------ cache state
    def clear(self) -> None:
        with self._lock:
            self._d.clear()
            self._gen += 1

    def _get(self, key: str) -> _Entry | None:
        with self._lock:
            e = self._d.get(key)
            if e is None:
                return None
            e.touched = time.monotonic()
            return e if time.monotonic() - e.stored < self.ttl else None

    def _put(self, key: str, e: _Entry) -> None:
        with self._lock:
            if len(self._d) >= MAX_ENTRIES or sum(len(x.body) for x in self._d.values()) + len(e.body) > MAX_BYTES:
                oldest = min(self._d, key=lambda k: self._d[k].touched, default=None)
                if oldest is not None:
                    del self._d[oldest]
            self._d[key] = e

    def hot_keys(self) -> list[str]:
        now = time.monotonic()
        with self._lock:
            return [k for k, e in self._d.items() if now - e.touched < self.keep_hot]

    def drop(self, key: str) -> None:
        with self._lock:
            self._d.pop(key, None)

    # ------------------------------------------------------------------ ASGI
    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            return await self.app(scope, receive, send)
        method, path = scope["method"], scope["path"]
        if method == "GET" and cacheable(path):
            qs = scope.get("query_string", b"").decode()
            key = f"{path}?{qs}"
            refresh = any(k == REFRESH_HEADER for k, _ in scope["headers"])
            if not refresh:
                e = self._get(key)
                if e is not None:
                    self.hits += 1
                    await send({"type": "http.response.start", "status": e.status, "headers": e.headers})
                    await send({"type": "http.response.body", "body": e.body})
                    return
            self.misses += 1
            return await self._fill(scope, receive, send, key)
        if method not in ("GET", "HEAD", "OPTIONS") and path.startswith("/api/v1"):
            self.clear()                                   # before: nothing served while this change is in flight is older than it
            try:
                await self.app(scope, receive, send)
            finally:
                self.clear()                               # after: and nothing computed meanwhile survives it
            return
        await self.app(scope, receive, send)

    async def _fill(self, scope: Scope, receive: Receive, send: Send, key: str) -> None:
        start: Message | None = None
        chunks: list[bytes] = []

        async def capture(message: Message) -> None:
            nonlocal start
            if message["type"] == "http.response.start":
                # a COPY, taken before the message travels outward: the gzip and security layers above this one edit the same list in place
                # (adding content-encoding, vary and security headers), and those must not end up stored next to an uncompressed body
                start = {"status": message["status"], "headers": list(message["headers"])}
            elif message["type"] == "http.response.body":
                chunks.append(message.get("body", b""))
            await send(message)

        with self._lock:
            gen_before = self._gen
        await self.app(scope, receive, capture)
        with self._lock:
            unchanged = gen_before == self._gen
        if start is not None and start["status"] == 200 and unchanged:
            headers = [(k, v) for k, v in start["headers"] if k.lower() != b"content-length"]
            body = b"".join(chunks)
            headers.append((b"content-length", str(len(body)).encode()))
            self._put(key, _Entry(200, headers, body))


async def keep_hot(cache: "ReadCache", app: ASGIApp, token: str | None, period: float) -> None:
    """Re-computes, one by one, the entries somebody used recently, so the next viewer is served from memory. Idle = no work."""
    import httpx

    headers = {REFRESH_HEADER.decode(): "1"}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://internal", headers=headers, timeout=60) as c:
        while True:
            await asyncio.sleep(period)
            for key in cache.hot_keys():
                try:
                    r = await c.get(key)
                    if r.status_code != 200:
                        cache.drop(key)
                except asyncio.CancelledError:
                    raise
                except Exception:  # noqa: BLE001
                    log.exception("cache refresh failed", extra={"ctx": {"key": key.split("?")[0]}})
                    cache.drop(key)
