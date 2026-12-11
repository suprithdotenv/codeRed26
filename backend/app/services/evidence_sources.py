"""What can be sent to Gemini for one incident, source by source.

For each of the four telemetry systems it answers, from real state only: is the system reachable right now (a live probe), how many
evidence records of it are stored for this incident, over what time range, from which services, and how the last collection
went. It runs no collection and calls no model. The numbers are exactly what an investigation would be built from."""
from __future__ import annotations

import threading
import time
from datetime import datetime, timezone

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.db.models import EvidenceRecord, Incident, SourceResultRow
from app.services import evidence as E
from app.services import gemini as G
from app.services.sources import probe_sources

SOURCES = ("prometheus", "loki", "jaeger", "kubernetes")
TITLE = {"prometheus": ("Metrics", "Prometheus"), "loki": ("Logs", "Loki"), "jaeger": ("Traces", "Jaeger"), "kubernetes": ("Kubernetes events", "Kubernetes API")}
_RANK = {"EMPTY": 0, "OK": 1, "SAMPLED": 2, "ERROR": 3}

_probe_cache: dict = {"at": 0.0, "val": {}}
_probe_lock = threading.Lock()


def live_availability(s: Settings, ttl: float = 10.0) -> dict[str, dict]:
    """Reachability of each system right now. Cached for a few seconds so the page can poll without hammering the sources."""
    with _probe_lock:
        if time.monotonic() - _probe_cache["at"] > ttl:
            _probe_cache["val"] = {p.source.value: {"available": p.state.value == "OK", "detail": p.detail, "latency_ms": p.latency_ms}
                                   for p in probe_sources(s)}
            _probe_cache["at"] = time.monotonic()
        return _probe_cache["val"]


def _aware(d: datetime | None) -> datetime | None:
    return d if d is None or d.tzinfo else d.replace(tzinfo=timezone.utc)


def _status(src: str, rs: list, rr: list, state: str, probe: dict | None, collecting: bool) -> tuple[str, str]:
    """One honest label for a source, so an empty count is never mistaken for 'no logs happened'.
    records | sampled | no_matching | unavailable | query_failed | not_collected | collecting"""
    kind = {"loki": "records", "prometheus": "records", "jaeger": "records", "kubernetes": "records"}[src]
    if collecting and not rr:
        return "collecting", "Collecting…"
    if not rr:
        if probe is not None and probe["available"] is False:
            return "unavailable", "Source unavailable"
        return "not_collected", "Not collected yet"
    failed = [r for r in rr if r.state == "ERROR"]
    if failed and not rs:
        return ("unavailable", "Source unavailable") if any("unavailable" in (r.detail or "").lower() for r in failed) else ("query_failed", "Query failed")
    if rs:
        n = len(rs)
        if failed:
            return "partial", f"{n} {kind} (some queries failed)"
        if state == "sampled":
            return "sampled", f"{n} {kind} (sampled or truncated)"
        return "records", f"{n} {kind}"
    return "no_matching", "No matching records"


def summary(db: Session, s: Settings, inc: Incident, live: dict[str, dict] | None = None) -> dict:
    live = live if live is not None else live_availability(s)
    records = list(db.scalars(select(EvidenceRecord).where(EvidenceRecord.incident_id == inc.id)))
    results = list(db.scalars(select(SourceResultRow).where(SourceResultRow.incident_id == inc.id)))
    collecting = E._lock_for(inc.id).locked()
    out = []
    for src in SOURCES:
        rs = [r for r in records if r.source == src]
        rr = [r for r in results if r.source == src]
        worst = max(rr, key=lambda r: _RANK.get(r.state, 0), default=None)
        probe = live.get(src)
        ts = [_aware(r.timestamp) for r in rs]
        if not rr:
            state = "collecting" if collecting else "not_collected"
        else:
            state = worst.state.lower()
        if rs and state == "error":
            state = "partial"        # some queries failed but records exist
        title, system = TITLE[src]
        status, status_text = _status(src, rs, rr, state, probe, collecting)
        out.append({
            "status": status, "status_text": status_text,
            "source": src, "title": f"{title} ({system})", "kind": title.lower(),
            "available": None if probe is None else probe["available"],
            "availability_detail": None if probe is None else probe["detail"],
            "records": len(rs), "usable": len(rs) > 0, "state": state,
            "state_detail": worst.detail[:300] if worst and worst.state != "OK" else None,
            "first_at": min(ts) if ts else None, "last_at": max(ts) if ts else None,
            "window_start": _aware(min((r.window_start for r in rr), default=None)), "window_end": _aware(max((r.window_end for r in rr), default=None)),
            "services": sorted({r.service for r in rs if r.service}),
            "queries": len(rr), "queries_failed": sum(1 for r in rr if r.state == "ERROR"),
            "last_collected_at": _aware(max((r.retrieved_at for r in rr), default=None)),
        })
    ok, why = G.available(s)
    fresh = E.freshness(db, inc)
    return {"incident_id": inc.id, "sources": out, "collecting": collecting, "stale": fresh["stale"], "collected_at": fresh["collected_at"],
            "gemini": {"available": ok, "detail": why, "model": s.gemini_model if ok else None},
            "simulated_scenario": __import__("app.services.evidence", fromlist=["fixture_name"]).fixture_name(s),
            "max_prompt_chars": s.max_prompt_chars}
