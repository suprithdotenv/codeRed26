#!/usr/bin/env bash
# Stop processes started by run_all.sh (only those recorded in .run/*.pid).
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
for f in "$ROOT"/.run/*.pid; do
  [ -f "$f" ] || continue
  pid="$(cat "$f")"; name="$(basename "$f" .pid)"
  if kill -0 "$pid" 2>/dev/null; then kill "$pid" && echo "stopped $name ($pid)"; fi
  rm -f "$f"
done
