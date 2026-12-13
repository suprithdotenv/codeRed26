import asyncio
import logging
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import JSONResponse
from sqlalchemy.exc import OperationalError

from app.api.v1.routes import router
from app.api.v1.routes_admin import router as router_admin
from app.api.v1.routes_evidence import router as router_evidence
from app.api.v1.routes_phase2 import router as router_phase2
from app.api.v1.routes_telemetry import router as router_telemetry
from app.api.v1.routes_explorer import router as router_explorer
from app.api.v1.routes_loadgen import router as router_loadgen
from app.api.v1.routes_live import router as router_live
from app.core.config import get_settings
from app.core.logging import configure_logging
from app.core.security import SecurityMiddleware
from app.db.session import init_db
from app.services import chaos, live


@asynccontextmanager
async def lifespan(_: FastAPI):
    s = get_settings()
    configure_logging(s.log_level)
    init_db()
    chaos.start_watchdog()  # enforces every experiment deadline, also after a restart
    watcher = asyncio.create_task(live.run_watcher())   # turns authoritative state changes into live events
    if not s.api_token:
        logging.getLogger("trace").warning("TRACE_API_TOKEN is not set: the API has no authentication and every caller can approve, reject and resolve. "
                                           "Acceptable only on a loopback-only demo; set a token before exposing it.")
    logging.getLogger("trace").info("TRACE API started", extra={"ctx": {"environment": s.environment}})
    yield
    watcher.cancel()


app = FastAPI(title="TRACE API", version="0.1.0", lifespan=lifespan)


@app.exception_handler(OperationalError)
async def _database_unavailable(_request: Request, exc: OperationalError):
    """A database outage is reported as one, not as an empty list or a generic 500. Details go to the log, never to the client."""
    logging.getLogger("trace").error("database error", extra={"ctx": {"type": type(exc).__name__}})
    return JSONResponse({"detail": "The database is unavailable. Nothing was changed; try again shortly."}, status_code=503)


app.add_middleware(SecurityMiddleware)
app.add_middleware(GZipMiddleware, minimum_size=1024)   # the incident list is ~100 KB of JSON; it compresses about 10x on the hop to the web server
if get_settings().cors_origin_list:   # outermost, so a preflight is answered before the token check; off unless TRACE_CORS_ORIGINS is set
    app.add_middleware(CORSMiddleware, allow_origins=get_settings().cors_origin_list, allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE"],
                       allow_headers=["Authorization", "Content-Type", "X-TRACE-Token"], allow_credentials=False)
app.include_router(router)
app.include_router(router_phase2)
app.include_router(router_admin)
app.include_router(router_telemetry)
app.include_router(router_explorer)
app.include_router(router_loadgen)
app.include_router(router_evidence)
app.include_router(router_live)
