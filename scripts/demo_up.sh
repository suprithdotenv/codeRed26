#!/usr/bin/env bash
# Start everything for the judge demo (cluster must exist: kind create cluster --name trace).
#   TRACE UI        http://127.0.0.1:3000/overview
#   Online Boutique http://127.0.0.1:8081
#   Headlamp        http://127.0.0.1:4466   (sign in with the token this script prints)
# PIDs/logs in .run/ ; stop with scripts/demo_down.sh
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"; mkdir -p "$ROOT/.run"
kubectl config use-context kind-trace >/dev/null
echo "Waiting for application and observability pods..."
kubectl -n online-boutique wait --for=condition=Ready pod --all --timeout=180s >/dev/null
kubectl -n observability  wait --for=condition=Ready pod --all --timeout=180s >/dev/null
kubectl -n headlamp       wait --for=condition=Ready pod --all --timeout=120s >/dev/null
start() { local name="$1"; shift
  if [ -f "$ROOT/.run/$name.pid" ] && kill -0 "$(cat "$ROOT/.run/$name.pid")" 2>/dev/null; then echo "$name already running"; return; fi
  nohup "$@" > "$ROOT/.run/$name.log" 2>&1 & echo $! > "$ROOT/.run/$name.pid"; echo "started $name"; }
start storefront "$ROOT/scripts/pf_loop.sh" online-boutique frontend 8081:80
start headlamp   "$ROOT/scripts/pf_loop.sh" headlamp headlamp 4466:80
"$ROOT/scripts/run_all.sh"
echo; echo "=== Headlamp login token (read-only, valid 24h) ==="
kubectl -n headlamp create token headlamp-viewer --duration=24h
echo; echo "TRACE UI        http://127.0.0.1:3000/overview"
echo "Online Boutique http://127.0.0.1:8081"
echo "Headlamp        http://127.0.0.1:4466"
