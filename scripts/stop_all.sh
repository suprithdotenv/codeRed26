#!/usr/bin/env bash
# Stop processes started by run_all.sh (only those recorded in .run/*.pid), including their child processes
# (e.g. `npm run start` spawns a separate next-server that must be stopped too).
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
kill_tree() { local p="$1"; for c in $(pgrep -P "$p" 2>/dev/null); do kill_tree "$c"; done; kill "$p" 2>/dev/null; }
for f in "$ROOT"/.run/*.pid; do
  [ -f "$f" ] || continue
  pid="$(cat "$f")"; name="$(basename "$f" .pid)"
  if kill -0 "$pid" 2>/dev/null; then kill_tree "$pid" && echo "stopped $name ($pid)"; fi
  rm -f "$f"
done
