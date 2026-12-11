#!/usr/bin/env bash
# Stop the local processes started by demo_up.sh. The cluster and its workloads keep running.
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
"$ROOT/scripts/stop_all.sh"
for n in storefront headlamp; do
  [ -f "$ROOT/.run/$n.pid" ] && kill "$(cat "$ROOT/.run/$n.pid")" 2>/dev/null && echo "stopped $n"; rm -f "$ROOT/.run/$n.pid"
done
