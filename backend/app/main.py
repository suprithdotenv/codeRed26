import logging
from contextlib import asynccontextmanager

from fastapi import FastAPI

from app.api.v1.routes import router
from app.api.v1.routes_phase2 import router as router_phase2
from app.core.config import get_settings
from app.core.logging import configure_logging
from app.db.session import init_db


@asynccontextmanager
async def lifespan(_: FastAPI):
    s = get_settings()
    configure_logging(s.log_level)
    init_db()
    logging.getLogger("trace").info("TRACE API started", extra={"ctx": {"environment": s.environment}})
    yield


app = FastAPI(title="TRACE API", version="0.1.0", lifespan=lifespan)
app.include_router(router)
app.include_router(router_phase2)
