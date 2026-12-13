from collections.abc import Iterator
from pathlib import Path

from sqlalchemy import create_engine, event
from sqlalchemy.orm import DeclarativeBase, Session, sessionmaker

from app.core.config import get_settings


_BACKEND = Path(__file__).resolve().parents[2]


class Base(DeclarativeBase):
    pass


_settings = get_settings()
def _engine_args(url: str) -> dict:
    if url.startswith("sqlite"):
        return {"connect_args": {"check_same_thread": False}}
    # PostgreSQL (hosted). pre_ping + recycle: free hosts close idle connections, so a stale one is replaced instead of failing a request.
    # A modest pool (8 at most): free database tiers allow few connections, but the Overview opens several requests at once. prepare_threshold=None keeps it working through a transaction-mode pooler
    # (pgbouncer / Supabase pooler on port 6543), which does not support server-side prepared statements.
    return {"pool_pre_ping": True, "pool_recycle": 280, "pool_size": 5, "max_overflow": 3, "connect_args": {"prepare_threshold": None}}


engine = create_engine(_settings.database_url, **_engine_args(_settings.database_url))


if _settings.database_url.startswith("sqlite"):
    @event.listens_for(engine, "connect")
    def _sqlite_pragmas(dbapi_conn, _record):
        """Request threads, the background evidence collector and the experiment watchdog all write. WAL lets readers proceed during
        a write, and busy_timeout makes a second writer wait (up to 15 s) instead of failing with 'database is locked'."""
        cur = dbapi_conn.cursor()
        cur.execute("PRAGMA journal_mode=WAL")
        cur.execute("PRAGMA busy_timeout=15000")
        cur.execute("PRAGMA synchronous=NORMAL")
        cur.execute("PRAGMA foreign_keys=ON")
        cur.close()


SessionLocal = sessionmaker(bind=engine, autoflush=False, expire_on_commit=False)


def init_db(attempts: int = 5, delay_s: float = 3.0) -> None:
    """Migrate on start. A hosted database can take a moment to wake or accept connections, so a connection failure is retried a few times
    before the process gives up (and reports why). A migration error that is not a connection problem is raised at once."""
    import logging
    import time

    from sqlalchemy.exc import OperationalError

    for n in range(1, attempts + 1):
        try:
            migrate(engine)
            return
        except OperationalError as e:
            if n == attempts:
                raise
            logging.getLogger("trace").warning("database not reachable, retrying", extra={"ctx": {"attempt": n, "type": type(e.orig).__name__ if e.orig else "OperationalError"}})
            time.sleep(delay_s)


def migrate(eng) -> None:
    """Bring the database to the latest migration, never losing data.

    - empty database: run every migration (the baseline creates the tables);
    - a database created before Alembic was introduced: first add any columns it lacks (the old idempotent step), then mark it
      as being at the baseline and run what follows;
    - an Alembic-managed database: run the migrations it has not had yet."""
    from alembic import command
    from alembic.config import Config
    from sqlalchemy import inspect

    from app.db import models  # noqa: F401  (register tables)

    insp = inspect(eng)
    tables = set(insp.get_table_names())
    cfg = Config(str(_BACKEND / "alembic.ini"))
    cfg.set_main_option("script_location", str(_BACKEND / "migrations"))
    with eng.begin() as cx:
        cfg.attributes["connection"] = cx
        if tables and "alembic_version" not in tables:
            _add_missing_columns(eng)
            Base.metadata.create_all(cx)  # tables added after the database was first created
            command.stamp(cfg, "0001")  # 0002+ are idempotent, so objects create_all() just made do not clash
        command.upgrade(cfg, "head")


def _add_missing_columns(eng) -> None:
    """The schema has no migration tool. Adds columns introduced after a database was first created, idempotently."""
    from sqlalchemy import inspect, text

    if eng.dialect.name != "sqlite":
        return
    cols = {c["name"] for c in inspect(eng).get_columns("incidents")}
    if "last_alert_at" not in cols:
        with eng.begin() as cx:
            cx.execute(text("ALTER TABLE incidents ADD COLUMN last_alert_at DATETIME"))
            # Best available history: until now the only record was last_updated_at.
            cx.execute(text("UPDATE incidents SET last_alert_at = last_updated_at WHERE last_alert_at IS NULL"))
    # Lifecycle / evidence-selection columns. Old rows stay NULL: a timestamp that was never recorded is shown as "not recorded".
    for table, name, ddl in [("incidents", "created_at", "DATETIME"), ("incidents", "evidence_started_at", "DATETIME"),
                             ("incidents", "evidence_completed_at", "DATETIME"), ("alerts", "prom_alert", "VARCHAR(80)"),
                             ("alerts", "prom_active_at", "DATETIME"), ("investigation_rounds", "sources", "JSON"),
                             ("investigation_rounds", "evidence_sent", "INTEGER"), ("claim_verifications", "round", "INTEGER"), ("incidents", "acknowledged_at", "DATETIME"),
                             ("incidents", "acknowledged_by", "VARCHAR(80)"), ("incidents", "assignee", "VARCHAR(80)"),
                             ("incidents", "resolution_note", "TEXT"), ("incidents", "investigation_hold", "VARCHAR(12)")]:
        if not inspect(eng).has_table(table):
            continue
        have = {c["name"] for c in inspect(eng).get_columns(table)}
        if name not in have:
            with eng.begin() as cx:
                cx.execute(text(f"ALTER TABLE {table} ADD COLUMN {name} {ddl}"))


def get_db() -> Iterator[Session]:
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()
