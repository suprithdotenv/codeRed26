import logging
from contextlib import asynccontextmanager

from fastapi import FastAPI

from app.api.v1.routes import router
from app.api.v1.routes_admin import router as router_admin
from app.api.v1.routes_evidence import router as router_evidence
from app.api.v1.routes_phase2 import router as router_phase2
from app.api.v1.routes_telemetry import router as router_telemetry
from app.api.v1.routes_explorer import router as router_explorer
from app.api.v1.routes_loadgen import router as router_loadgen
from app.core.config import get_settings
from app.core.logging import configure_logging
from app.core.security import SecurityMiddleware
from app.db.session import init_db
from app.services import chaos


@asynccontextmanager
async def lifespan(_: FastAPI):
    s = get_settings()
    configure_logging(s.log_level)
    init_db()
    chaos.start_watchdog()  # enforces every experiment deadline, also after a restart
    logging.getLogger("trace").info("TRACE API started", extra={"ctx": {"environment": s.environment}})
    yield


app = FastAPI(title="TRACE API", version="0.1.0", lifespan=lifespan)
app.add_middleware(SecurityMiddleware)
app.include_router(router)
app.include_router(router_phase2)
app.include_router(router_admin)
app.include_router(router_telemetry)
app.include_router(router_explorer)
app.include_router(router_loadgen)
app.include_router(router_evidence)
