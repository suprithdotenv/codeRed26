"""Copy a TRACE SQLite database into an (empty) PostgreSQL database. The SQLite file is opened read-only and is never modified.

    cd backend
    .venv/bin/python scripts/sqlite_to_postgres.py --source trace.db --target "postgresql://user:pass@host:5432/dbname?sslmode=require"
    .venv/bin/python scripts/sqlite_to_postgres.py --source trace.db --target "$DATABASE_URL" --dry-run     # counts only, writes nothing

What it does:
  1. builds the schema in the target with the application's own Alembic migrations (so it is exactly what the app expects);
  2. refuses to continue if any application table in the target already holds rows (it never overwrites or deletes anything);
  3. copies every table in foreign-key order, marking naive timestamps as UTC (SQLite stores them without a zone; TRACE writes UTC);
  4. moves each auto-increment sequence past the copied ids and compares row counts table by table.
Pass the target on the command line or in TRACE_TARGET_DATABASE_URL; it is not printed."""
from __future__ import annotations

import argparse
import os
import sys
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from sqlalchemy import create_engine, func, select, text  # noqa: E402

CHUNK = 500


def _utc(v):
    return v.replace(tzinfo=timezone.utc) if isinstance(v, datetime) and v.tzinfo is None else v


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--source", required=True, help="path to the SQLite file (opened read-only)")
    ap.add_argument("--target", default=os.environ.get("TRACE_TARGET_DATABASE_URL"), help="PostgreSQL URL (or set TRACE_TARGET_DATABASE_URL)")
    ap.add_argument("--dry-run", action="store_true", help="count source rows and check the target; write nothing")
    a = ap.parse_args()
    if not a.target:
        ap.error("--target (or TRACE_TARGET_DATABASE_URL) is required")
    url = a.target
    for old in ("postgres://", "postgresql://"):
        if url.startswith(old):
            url = "postgresql+psycopg://" + url[len(old):]
    if not url.startswith("postgresql"):
        ap.error("the target must be a PostgreSQL URL")
    src_path = Path(a.source).resolve()
    if not src_path.is_file():
        ap.error(f"source not found: {src_path}")

    from app.db import models  # noqa: F401  (registers the tables)
    from app.db.session import Base, migrate

    src = create_engine(f"sqlite:///file:{src_path}?mode=ro&uri=true")
    dst = create_engine(url, pool_pre_ping=True, connect_args={"prepare_threshold": None})
    tables = [t for t in Base.metadata.sorted_tables]

    with src.connect() as s:
        counts = {t.name: s.execute(select(func.count()).select_from(t)).scalar() for t in tables}
    print("source rows:", {k: v for k, v in counts.items()})
    if a.dry_run:
        with dst.connect() as d:
            d.execute(text("select 1"))
        print("dry run: the target answered; nothing was written")
        return 0

    migrate(dst)  # the schema, from the application's own migrations
    with dst.connect() as d:
        busy = {t.name: n for t in tables if (n := d.execute(select(func.count()).select_from(t)).scalar())}
    if busy:
        print(f"refusing to copy: the target already has rows in {busy}. Use an empty database.", file=sys.stderr)
        return 2

    with src.connect() as s, dst.begin() as d:
        for t in tables:
            rows = s.execute(select(t)).mappings().all()
            counts[t.name] = len(rows)   # compare with what was actually read: a live source can gain rows after the first count
            for i in range(0, len(rows), CHUNK):
                d.execute(t.insert(), [{k: _utc(v) for k, v in r.items()} for r in rows[i:i + CHUNK]])
            for c in t.primary_key.columns:   # an integer key that counts up must continue after the copied ids
                if c.autoincrement is not False and str(c.type) == "INTEGER" and rows:
                    d.execute(text(f"select setval(pg_get_serial_sequence('{t.name}', '{c.name}'), (select max({c.name}) from {t.name}))"))
            print(f"  copied {t.name}: {len(rows)}")
    bad = []
    with dst.connect() as d:
        for t in tables:
            n = d.execute(select(func.count()).select_from(t)).scalar()
            if n != counts[t.name]:
                bad.append((t.name, counts[t.name], n))
    if bad:
        print("ROW COUNT MISMATCH (table, source, target):", bad, file=sys.stderr)
        return 1
    print("done: every table has the same row count in the target")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
