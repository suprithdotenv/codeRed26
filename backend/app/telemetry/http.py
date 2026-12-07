"""GET-only HTTP client for the telemetry checks. Tests pass an httpx.MockTransport instead of a network."""
from __future__ import annotations

import time

import httpx


class SourceError(Exception):
    """A source could not answer. Carries a short, non-sensitive reason."""


def describe(e: Exception) -> str:
    if isinstance(e, httpx.HTTPStatusError):
        return f"HTTP {e.response.status_code}"
    if isinstance(e, SourceError):
        return str(e)
    return type(e).__name__


class ReadOnlyHttp:
    def __init__(self, timeout: float = 5.0, transport: httpx.BaseTransport | None = None):
        self._client = httpx.Client(timeout=timeout, transport=transport)

    def get(self, url: str, params: dict | None = None) -> tuple[httpx.Response, float]:
        """Returns the response and its latency in ms. Raises httpx.HTTPStatusError for status >= 400."""
        started = time.perf_counter()
        r = self._client.get(url, params=params)
        ms = round((time.perf_counter() - started) * 1000, 1)
        r.raise_for_status()
        return r, ms

    def get_json(self, url: str, params: dict | None = None):
        r, _ = self.get(url, params)
        try:
            return r.json()
        except ValueError as e:
            raise SourceError("response was not JSON") from e

    def close(self) -> None:
        self._client.close()

    def __enter__(self) -> ReadOnlyHttp:
        return self

    def __exit__(self, *exc) -> None:
        self.close()


def join(base: str, path: str) -> str:
    return base.rstrip("/") + path
