#!/usr/bin/env bash
# Restore the TRACE database from a backup. Refuses to run while the API or worker is running.
# Usage: scripts/db_restore.sh <backup.db>
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DB="${TRACE_DB_FILE:-$ROOT/backend/trace.db}"
SRC="${1:?usage: scripts/db_restore.sh <backup.db>}"
[ -f "$SRC" ] || { echo "no such backup: $SRC" >&2; exit 1; }
# Refuse while the target database is in use. For the default database that means the API or the worker is running; for any other
# file (TRACE_DB_FILE) it means some process has the file open.
in_use() {
  if [ "$DB" = "$ROOT/backend/trace.db" ]; then
    pgrep -f "[u]vicorn app.main" >/dev/null || pgrep -f "[a]pp.worker" >/dev/null
  elif command -v fuser >/dev/null; then
    [ -f "$DB" ] && fuser "$DB" >/dev/null 2>&1
  else
    return 1
  fi
}
if in_use; then
  echo "The database is in use. Stop the API and the worker first; refusing to overwrite a live database." >&2; exit 1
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
