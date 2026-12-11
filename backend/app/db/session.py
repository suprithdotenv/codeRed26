from collections.abc import Iterator

from sqlalchemy import create_engine, event
from sqlalchemy.orm import DeclarativeBase, Session, sessionmaker

from app.core.config import get_settings


class Base(DeclarativeBase):
    pass


_settings = get_settings()
engine = create_engine(
    _settings.database_url,
    connect_args={"check_same_thread": False} if _settings.database_url.startswith("sqlite") else {},
)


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


def init_db() -> None:
    from app.db import models  # noqa: F401  (register tables)

    Base.metadata.create_all(engine)
    _add_missing_columns(engine)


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
