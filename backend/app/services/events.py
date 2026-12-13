"""In-process event bus for live dashboard updates.

Design (see docs in the module, not a framework):
  * Every event is a small JSON object with a monotonically increasing `seq`, an `event_type`, identifiers and an ISO timestamp.
  * Events are a HINT that something changed. The AUTHORITATIVE state is always the REST API (topology, incidents, experiments, propagation).
    A client that missed events (disconnected, reloaded) re-reads the REST state; it never has to replay history to be correct.
  * A bounded ring buffer lets a reconnecting client ask for what it missed (`since=<seq>`); if it asks for more than is kept it is told to resync.
  * Publishing is thread-safe: route handlers and the chaos controller run in threads, subscribers live on the event loop.
The bus lives in the API process. The worker reaches it through the API (it POSTs events to the API), so there is one source of truth.
"""
from __future__ import annotations

import asyncio
import itertools
import threading
from collections import deque
from datetime import datetime, timezone
from typing import Any

RING = 500


class EventBus:
    def __init__(self) -> None:
        self._seq = itertools.count(1)
        self._ring: deque[dict] = deque(maxlen=RING)
        self._subs: set[tuple[asyncio.AbstractEventLoop, asyncio.Queue]] = set()
        self._lock = threading.Lock()
        self.listeners: list = []       # called (no arguments) after each publish; used to drop cached read-only pages
        self.started_at = datetime.now(timezone.utc)

    def publish(self, event_type: str, **fields: Any) -> dict:
        with self._lock:
            ev = {"seq": next(self._seq), "event_type": event_type, "timestamp": datetime.now(timezone.utc).isoformat(), **fields}
            self._ring.append(ev)
            subs = list(self._subs)
        for loop, q in subs:
            try:
                loop.call_soon_threadsafe(q.put_nowait, ev)
            except RuntimeError:        # that loop is closed; it will be dropped on unsubscribe
                pass
        for fn in list(self.listeners):
            try:
                fn()
            except Exception:           # noqa: BLE001  a listener must never break publishing
                pass
        return ev

    def subscribe(self) -> tuple[asyncio.AbstractEventLoop, asyncio.Queue]:
        sub = (asyncio.get_running_loop(), asyncio.Queue(maxsize=1000))
        with self._lock:
            self._subs.add(sub)
        return sub

    def has_subscribers(self) -> bool:
        with self._lock:
            return bool(self._subs)

    def unsubscribe(self, sub) -> None:
        with self._lock:
            self._subs.discard(sub)

    def since(self, seq: int) -> tuple[list[dict], bool]:
        """(events after `seq`, gap). gap=True means the client is too far behind to be given a complete history: it must resync from REST."""
        with self._lock:
            ring = list(self._ring)
        if not ring:
            return [], False
        gap = seq < ring[0]["seq"] - 1
        return [e for e in ring if e["seq"] > seq], gap

    def find(self, event_types: tuple[str, ...], **match: Any) -> dict | None:
        """The first buffered event of one of these types whose fields equal `match` (used to learn that something WAS published)."""
        with self._lock:
            ring = list(self._ring)
        return next((e for e in ring if e["event_type"] in event_types and all(e.get(k) == v for k, v in match.items())), None)

    @property
    def last_seq(self) -> int:
        with self._lock:
            return self._ring[-1]["seq"] if self._ring else 0


bus = EventBus()


def publish(event_type: str, **fields: Any) -> dict:
    return bus.publish(event_type, **fields)
