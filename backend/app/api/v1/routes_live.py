"""Live updates: one WebSocket, plus the REST snapshot a client reads to be correct (on first load, after a reconnect, after missing events)."""
import asyncio
import hmac
import json
import logging

from fastapi import APIRouter, Depends, WebSocket, WebSocketDisconnect
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.db.session import get_db
from app.services import events, live
from app.services.topology import get_topology

router = APIRouter(prefix="/api/v1", tags=["live"])
log = logging.getLogger("trace.live")
HEARTBEAT_S = 20


@router.get("/live/state")
def live_state(db: Session = Depends(get_db)):
    """Authoritative live state: the current propagation (a pure function of the active experiment and the clock) and the newest event number.
    A client that reads this and then the REST resources is correct whatever it missed."""
    return {"last_seq": events.bus.last_seq, "propagation": live.propagation(db, get_topology()), "injection": live.injection_progress(db)}


@router.websocket("/ws")
async def ws(sock: WebSocket, since: int | None = None):
    s = get_settings()
    if s.api_token:
        given = sock.headers.get("x-trace-token") or sock.headers.get("authorization", "").removeprefix("Bearer ").strip()
        if not given or not hmac.compare_digest(given.encode(), s.api_token.encode()):
            await sock.close(code=4401)
            return
    await sock.accept()
    sub = events.bus.subscribe()
    try:
        missed, gap = events.bus.since(since) if since is not None else ([], False)
        await sock.send_json({"event_type": "hello", "last_seq": events.bus.last_seq, "resync": bool(gap)})
        for e in missed:
            await sock.send_json(e)
        q = sub[1]
        while True:
            try:
                ev = await asyncio.wait_for(q.get(), timeout=HEARTBEAT_S)
                await sock.send_text(json.dumps(ev, default=str))
            except asyncio.TimeoutError:
                await sock.send_json({"event_type": "ping", "last_seq": events.bus.last_seq})
    except (WebSocketDisconnect, RuntimeError):
        pass
    finally:
        events.bus.unsubscribe(sub)
