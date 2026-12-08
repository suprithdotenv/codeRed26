#!/usr/bin/env bash
# Online-safe backup of the TRACE database (SQLite backup API; safe while the API is running).
# Usage: scripts/db_backup.sh [destination-dir]      default: ~/trace-backups/db  (kept OUTSIDE the repository)
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DB="${TRACE_DB_FILE:-$ROOT/backend/trace.db}"
DEST="${1:-$HOME/trace-backups/db}"
mkdir -p "$DEST"
OUT="$DEST/trace-$(date -u +%Y%m%dT%H%M%SZ).db"
"$ROOT/backend/.venv/bin/python" - "$DB" "$OUT" <<'PY'
import sqlite3, sys
src, dst = sqlite3.connect(sys.argv[1]), sqlite3.connect(sys.argv[2])
src.backup(dst)
ok = dst.execute("PRAGMA integrity_check").fetchone()[0]
n = dst.execute("SELECT count(*) FROM incidents").fetchone()[0]
dst.close(); src.close()
if ok != "ok": sys.exit(f"backup failed integrity check: {ok}")
print(f"backup ok: {sys.argv[2]} ({n} incidents)")
PY
sha256sum "$OUT" | tee "$OUT.sha256" >/dev/null
