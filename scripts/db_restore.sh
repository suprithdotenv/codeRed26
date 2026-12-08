#!/usr/bin/env bash
# Restore the TRACE database from a backup. Refuses to run while the API or worker is running.
# Usage: scripts/db_restore.sh <backup.db>
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DB="${TRACE_DB_FILE:-$ROOT/backend/trace.db}"
SRC="${1:?usage: scripts/db_restore.sh <backup.db>}"
[ -f "$SRC" ] || { echo "no such backup: $SRC" >&2; exit 1; }
if pgrep -f "uvicorn app.main" >/dev/null || pgrep -f "app.worker" >/dev/null; then
  echo "Stop the API and the worker first (kill the uvicorn and app.worker processes); refusing to overwrite a live database." >&2; exit 1
fi
[ -f "$SRC.sha256" ] && (cd "$(dirname "$SRC")" && sha256sum -c "$(basename "$SRC").sha256")
"$ROOT/backend/.venv/bin/python" - "$SRC" <<'PY'
import sqlite3, sys
r = sqlite3.connect(sys.argv[1]).execute("PRAGMA integrity_check").fetchone()[0]
if r != "ok": sys.exit(f"backup is corrupt: {r}")
PY
if [ -f "$DB" ]; then cp -p "$DB" "$DB.before-restore-$(date -u +%Y%m%dT%H%M%SZ)"; fi
rm -f "$DB-wal" "$DB-shm"
cp -p "$SRC" "$DB"
echo "restored $SRC -> $DB (previous database kept as $DB.before-restore-*)"
