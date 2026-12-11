"""GET /api/v1/loadgen: configuration, state and traffic of the Online Boutique load generator (read-only)."""
from fastapi import APIRouter, Depends

from app.core.config import Settings, get_settings
from app.services import loadgen

router = APIRouter(prefix="/api/v1", tags=["loadgen"])


@router.get("/loadgen")
def loadgen_status(s: Settings = Depends(get_settings)):
    return loadgen.status(s)
