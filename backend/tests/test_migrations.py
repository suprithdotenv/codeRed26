"""Database migration workflow: fresh initialisation, upgrade of a database that pre-dates Alembic (data kept), re-running, and rollback."""
from pathlib import Path

from alembic import command
from alembic.config import Config
from sqlalchemy import create_engine, inspect, text

from app.db.session import Base, migrate

BACKEND = Path(__file__).resolve().parents[1]


def _head() -> str:
    from alembic.script import ScriptDirectory
    cfg = Config(str(BACKEND / "alembic.ini")); cfg.set_main_option("script_location", str(BACKEND / "migrations"))
    return ScriptDirectory.from_config(cfg).get_current_head()


def _eng(tmp_path, name="m.db"):
    return create_engine(f"sqlite:///{tmp_path / name}")


def test_fresh_database_is_created_by_the_baseline_migration(tmp_path):
    from app.db import models  # noqa: F401
    e = _eng(tmp_path)
    migrate(e)
    got = set(inspect(e).get_table_names())
    assert set(Base.metadata.tables) <= got and "alembic_version" in got
    with e.connect() as c:
        assert c.execute(text("select version_num from alembic_version")).scalar() == _head()


def test_rerunning_migrations_changes_nothing(tmp_path):
    e = _eng(tmp_path)
    migrate(e)
    before = {t: [c["name"] for c in inspect(e).get_columns(t)] for t in inspect(e).get_table_names()}
    migrate(e); migrate(e)
    assert before == {t: [c["name"] for c in inspect(e).get_columns(t)] for t in inspect(e).get_table_names()}


def test_database_from_before_alembic_is_upgraded_and_keeps_its_rows(tmp_path):
    """Simulate an old database: tables exist, no alembic_version, and columns added later are missing."""
    from app.db import models  # noqa: F401
    e = _eng(tmp_path, "old.db")
    Base.metadata.create_all(e)
    with e.begin() as c:
        c.execute(text("drop table if exists alembic_version"))
        for col in ("last_alert_at", "acknowledged_at", "assignee", "investigation_hold", "resolution_note"):
            c.execute(text(f"alter table incidents drop column {col}"))
        cols = [r[1] for r in c.execute(text("pragma table_info(incidents)"))]
        assert "assignee" not in cols
        c.execute(text("insert into incidents (id, title, service, environment, severity, status, source, related_services, first_detected_at, last_updated_at, recovery_status) "
                       "values ('INC-001','Old incident','checkoutservice','local','high','open','automatic','[]','2026-01-01 00:00:00','2026-01-01 01:00:00','not_started')"))
    migrate(e)
    with e.connect() as c:
        row = c.execute(text("select id, title, last_alert_at from incidents")).one()
        assert row.id == "INC-001" and row.title == "Old incident"
        assert row.last_alert_at is not None, "the column that did not exist is back-filled from last_updated_at"
        assert c.execute(text("select version_num from alembic_version")).scalar() == _head()
    assert "assignee" in {c["name"] for c in inspect(e).get_columns("incidents")}


def test_rollback_removes_the_schema_and_upgrade_restores_it(tmp_path):
    e = _eng(tmp_path)
    migrate(e)
    cfg = Config(str(BACKEND / "alembic.ini")); cfg.set_main_option("script_location", str(BACKEND / "migrations"))
    with e.begin() as c:
        cfg.attributes["connection"] = c
        command.downgrade(cfg, "base")
    assert set(inspect(e).get_table_names()) <= {"alembic_version"}
    migrate(e)
    assert "incidents" in inspect(e).get_table_names()


def test_a_populated_database_at_the_baseline_upgrades_to_the_next_revision_keeping_its_rows(tmp_path):
    e = _eng(tmp_path)
    migrate(e)
    cfg = Config(str(BACKEND / "alembic.ini")); cfg.set_main_option("script_location", str(BACKEND / "migrations"))
    with e.begin() as c:
        cfg.attributes["connection"] = c
        command.downgrade(cfg, "0001")
    assert "engineer_messages" not in inspect(e).get_table_names()
    with e.begin() as c:
        c.execute(text("insert into incidents (id, title, service, environment, severity, status, source, related_services, first_detected_at, "
                       "last_updated_at, recovery_status) values ('INC-009','Kept','frontend','local','low','open','detector','[]','2026-01-01','2026-01-01','not_started')"))
        c.execute(text("insert into investigation_rounds (incident_id, round, status, started_at, duration_ms, context_chars, retries, http_statuses, hypotheses, evidence_requests, uncertainties) "
                       "values ('INC-009', 1, 'completed', '2026-01-01', 0, 0, 0, '[]', '[]', '[]', '[]')"))
    migrate(e)
    assert "engineer_messages" in inspect(e).get_table_names()
    assert {"engineer_answer", "trigger_message_id"} <= {c["name"] for c in inspect(e).get_columns("investigation_rounds")}
    with e.connect() as c:
        assert c.execute(text("select title from incidents where id='INC-009'")).scalar() == "Kept"
        assert c.execute(text("select count(*) from investigation_rounds")).scalar() == 1
