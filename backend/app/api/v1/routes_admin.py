"""Admin Control Center API: predefined fault scenarios, cluster health, experiments, audit.
Every mutation is validated and authorized in app.services.chaos; the browser never touches Kubernetes."""
from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.db.models import ChaosAudit, Experiment
from app.db.session import get_db
from app.services import chaos

router = APIRouter(prefix="/api/v1/admin", tags=["admin"])


class ExperimentRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")  # unknown fields are an error, not ignored

    scenario: str = Field(min_length=1, max_length=32)
    target: str = Field(min_length=1, max_length=80)
    duration_s: int
    params: dict = Field(default_factory=dict)
    confirm: bool = False
    confirm_target: str = Field(default="", max_length=80)
    triggered_by: str = Field(default="admin-console", min_length=1, max_length=60, pattern=r"^[A-Za-z0-9 ._@-]+$")


class Actor(BaseModel):
    model_config = ConfigDict(extra="forbid")
    triggered_by: str = Field(default="admin-console", min_length=1, max_length=60, pattern=r"^[A-Za-z0-9 ._@-]+$")


def _wrap(fn):
    try:
        return fn()
    except chaos.AdminError as e:
        raise HTTPException(e.status, e.message) from e
    except chaos.KubeError as e:
        raise HTTPException(503 if e.unavailable else 502, str(e)) from e


@router.get("/status")
def status(db: Session = Depends(get_db)):
    s = get_settings()
    a = chaos.active_experiment(db)
    return {"chaos_enabled": s.chaos_enabled, "active_experiment": a.id if a else None,
            "write_path": s.chaos_k8s_url, "note": None if s.chaos_enabled else "Mutations are disabled (TRACE_CHAOS_ENABLED=false)."}


@router.get("/scenarios")
def scenarios():
    return chaos.scenario_catalog()


@router.get("/cluster")
def cluster(db: Session = Depends(get_db)):
    data = _wrap(lambda: chaos.cluster_overview(chaos.get_kube()))
    a = chaos.active_experiment(db)
    data["active_experiment"] = chaos.exp_view(db, a) if a else None
    return data


@router.get("/services")
def services():
    c = _wrap(lambda: chaos.cluster_overview(chaos.get_kube()))
    return {"services": c["services"]}


@router.get("/experiments")
def experiments(limit: int = Query(50, ge=1, le=200), db: Session = Depends(get_db)):
    rows = db.scalars(select(Experiment).order_by(Experiment.created_at.desc()).limit(limit)).all()
    return {"items": [chaos.exp_view(db, e) for e in rows]}


@router.get("/experiments/{exp_id}")
def experiment(exp_id: str, db: Session = Depends(get_db)):
    e = db.get(Experiment, exp_id)
    if not e:
        raise HTTPException(404, f"Experiment {exp_id} not found.")
    return chaos.exp_view(db, e)


@router.post("/experiments", status_code=201)
def start(body: ExperimentRequest, request: Request, db: Session = Depends(get_db)):
    e = _wrap(lambda: chaos.start_experiment(
        db, scenario=body.scenario, target=body.target, duration_s=body.duration_s, params=body.params, confirm=body.confirm,
        confirm_target=body.confirm_target, actor=body.triggered_by, client=request.client.host if request.client else None))
    return chaos.exp_view(db, e)


def _guard():
    if not get_settings().chaos_enabled:
        raise HTTPException(403, "Fault injection is disabled. Set TRACE_CHAOS_ENABLED=true on the backend to allow it.")


@router.post("/experiments/{exp_id}/stop", status_code=202)
def stop(exp_id: str, body: Actor = Actor(), db: Session = Depends(get_db)):
    _guard()
    return chaos.exp_view(db, _wrap(lambda: chaos.stop_experiment(db, exp_id, body.triggered_by)))


@router.post("/experiments/{exp_id}/rollback", status_code=202)
def rollback(exp_id: str, body: Actor = Actor(), db: Session = Depends(get_db)):
    _guard()
    return chaos.exp_view(db, _wrap(lambda: chaos.rollback_experiment(db, exp_id, body.triggered_by)))


@router.get("/audit")
def audit(limit: int = Query(100, ge=1, le=500), experiment_id: str | None = None, db: Session = Depends(get_db)):
    q = select(ChaosAudit).order_by(ChaosAudit.id.desc()).limit(limit)
    if experiment_id:
        q = q.where(ChaosAudit.experiment_id == experiment_id)
    return {"items": [{"id": a.id, "at": a.at, "experiment_id": a.experiment_id, "actor": a.actor, "action": a.action,
                       "outcome": a.outcome, "detail": a.detail} for a in db.scalars(q).all()]}
