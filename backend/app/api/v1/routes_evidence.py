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
from app.services.topology import Topology, get_topology

router = APIRouter(prefix="/api/v1", tags=["evidence"])


@router.get("/incidents/{incident_id}/evidence/package")
def evidence_package(incident_id: str, round: int = Query(1, ge=1, description="investigation round the package is built for"),
                     db: Session = Depends(get_db), s: Settings = Depends(get_settings), topo: Topology = Depends(get_topology)):
    inc = db.get(Incident, incident_id)
    if inc is None:
        raise HTTPException(404, "incident not found")
    if round > s.max_investigation_rounds:
        raise HTTPException(422, f"round must be between 1 and {s.max_investigation_rounds}")
    pkg = EP.build(db, s, inc, E.resolve_context(inc, topo), round, topo)
    fresh = E.freshness(db, inc)
    return {"incident_id": incident_id,
            "collected_at": fresh["collected_at"],       # None: no evidence has been collected yet, so the package has none
            "stale": fresh["stale"],                     # True: alerts arrived after the last collection
            "package_chars": len(json.dumps(pkg, default=str)),
            "max_prompt_chars": s.max_prompt_chars,
            "package": pkg}
