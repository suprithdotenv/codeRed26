"""Optional API hardening for the TRACE backend (all off or permissive by default so local use is unchanged).

* TRACE_API_TOKEN       when set, every /api/v1 request except /api/v1/health must carry `Authorization: Bearer <token>`
                        (or `X-TRACE-Token`). Compared in constant time. The worker and the Next.js proxy send it.
* TRACE_RATE_LIMIT_PER_MIN  per-client limit on mutating requests (POST/PUT/PATCH/DELETE); 0 disables it. Over the limit => 429.
* Security headers on every response.

CORS is deliberately NOT enabled: the browser only talks to the Next.js origin, which proxies /api/v1, so cross-origin browser access
to the API stays blocked by default."""
from __future__ import annotations

import hmac
import time
from collections import defaultdict, deque

from starlette.responses import JSONResponse
from starlette.types import ASGIApp, Receive, Scope, Send

from app.core.config import get_settings

OPEN_PATHS = {"/api/v1/health", "/api/v1/ready"}
MUTATING = {"POST", "PUT", "PATCH", "DELETE"}
_HEADERS = [(b"x-content-type-options", b"nosniff"), (b"x-frame-options", b"DENY"), (b"referrer-policy", b"no-referrer"),
            (b"cache-control", b"no-store")]


class SecurityMiddleware:
    def __init__(self, app: ASGIApp) -> None:
        self.app = app
        self._hits: dict[str, deque[float]] = defaultdict(deque)

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            return await self.app(scope, receive, send)
        s = get_settings()
        path, method = scope["path"], scope["method"]
        if path.startswith("/api/v1") and path not in OPEN_PATHS and s.api_token:
            headers = {k.decode().lower(): v.decode() for k, v in scope["headers"]}
            given = headers.get("x-trace-token") or headers.get("authorization", "").removeprefix("Bearer ").strip()
            if not given or not hmac.compare_digest(given.encode(), s.api_token.encode()):
                return await self._reply(scope, receive, send, 401, "A valid API token is required.")
        if s.rate_limit_per_min and method in MUTATING and path.startswith("/api/v1"):
            client = (scope.get("client") or ("unknown", 0))[0]
            q, now = self._hits[client], time.monotonic()
            while q and now - q[0] > 60:
                q.popleft()
            if len(q) >= s.rate_limit_per_min:
                return await self._reply(scope, receive, send, 429, f"Too many changes from this client (limit {s.rate_limit_per_min} per minute).")
            q.append(now)

        async def send_with_headers(message):
            if message["type"] == "http.response.start":
                message["headers"] = [*message.get("headers", []), *_HEADERS]
            await send(message)
        await self.app(scope, receive, send_with_headers)

    async def _reply(self, scope, receive, send, status: int, detail: str) -> None:
        resp = JSONResponse({"detail": detail}, status_code=status, headers={k.decode(): v.decode() for k, v in _HEADERS})
        await resp(scope, receive, send)
