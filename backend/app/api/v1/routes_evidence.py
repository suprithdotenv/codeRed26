"""Member 3 endpoint: show the evidence package exactly as the investigation engine would send it to Gemini.

GET /api/v1/incidents/{incident_id}/evidence/package?round=1

Read-only: it does not collect new evidence, does not call Gemini and writes nothing. It packages what the evidence engine
has already stored, so an engineer (or a judge) can check what the AI is given, what was redacted and what was left out.
Registered in app/main.py with: app.include_router(router_evidence)."""
from __future__ import annotations

import json

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy.orm import Session

from app.core.config import Settings, get_settings
from app.db.models import Incident
from app.db.session import get_db
from app.services import evidence as E
from app.services import evidence_package as EP
from app.services import evidence_sources as ES
from app.services.topology import Topology, get_topology

router = APIRouter(prefix="/api/v1", tags=["evidence"])


def parse_sources(raw: str | None) -> set[str] | None:
    """`?sources=loki,jaeger` -> {"loki","jaeger"}; absent -> None (all). Unknown names and an empty list are rejected, never ignored."""
    if raw is None:
        return None
    names = [x.strip() for x in raw.split(",") if x.strip()]
    bad = [x for x in names if x not in ES.SOURCES]
    if bad or not names:
        raise HTTPException(422, f"sources must be a non-empty comma list of {', '.join(ES.SOURCES)}" + (f"; unknown: {', '.join(bad)}" if bad else ""))
    return set(names)


@router.get("/incidents/{incident_id}/evidence/sources")
def evidence_sources(incident_id: str, db: Session = Depends(get_db), s: Settings = Depends(get_settings)):
    """Per telemetry source: reachable now, records stored for this incident, time range, services, and how collection went."""
    inc = db.get(Incident, incident_id)
    if inc is None:
        raise HTTPException(404, "incident not found")
    return ES.summary(db, s, inc)


@router.get("/incidents/{incident_id}/evidence/package")
def evidence_package(incident_id: str, round: int = Query(1, ge=1, description="investigation round the package is built for"),
                     sources: str | None = Query(None, description="comma list of prometheus,loki,jaeger,kubernetes; default all"),
                     db: Session = Depends(get_db), s: Settings = Depends(get_settings), topo: Topology = Depends(get_topology)):
    inc = db.get(Incident, incident_id)
    if inc is None:
        raise HTTPException(404, "incident not found")
    if round > s.max_investigation_rounds:
        raise HTTPException(422, f"round must be between 1 and {s.max_investigation_rounds}")
    pkg = EP.build(db, s, inc, E.resolve_context(inc, topo), round, topo, sources=parse_sources(sources))
    fresh = E.freshness(db, inc)
    return {"incident_id": incident_id,
            "collected_at": fresh["collected_at"],       # None: no evidence has been collected yet, so the package has none
            "stale": fresh["stale"],                     # True: alerts arrived after the last collection
            "package_chars": len(json.dumps(pkg, default=str)),
            "records_by_source": {x: sum(1 for e in pkg["evidence"] if e["source"] == x) for x in pkg["selected_sources"]},
            "max_prompt_chars": s.max_prompt_chars,
            "package": pkg}
