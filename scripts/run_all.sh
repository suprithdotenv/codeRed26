#!/usr/bin/env bash
# Start the whole local TRACE stack (everything except the cluster itself, which already runs in kind):
#   1. read-only kubectl proxy   (8001)  - how the backend reaches Prometheus/Loki/Jaeger/Kubernetes
#   1b. fault-injection write proxy (8002) - impersonates the least-privilege trace-chaos ServiceAccount (infra/chaos/rbac.yaml)
#   2. FastAPI backend           (8000)
#   3. monitoring worker         (polls Prometheus every 30 s, posts anomaly events to the backend)
#   4. Next.js frontend          (3000)
# Logs and PIDs go to .run/ ; stop everything with scripts/stop_all.sh
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
export PATH="$HOME/.local/node/bin:$PATH"
mkdir -p "$ROOT/.run"
start() { # name, command...
  local name="$1"; shift
  if [ -f "$ROOT/.run/$name.pid" ] && kill -0 "$(cat "$ROOT/.run/$name.pid")" 2>/dev/null; then echo "$name already running"; return; fi
  nohup "$@" > "$ROOT/.run/$name.log" 2>&1 &
  echo $! > "$ROOT/.run/$name.pid"; echo "started $name (pid $!)"
}
start proxy "$ROOT/infra/run-proxy.sh"
for _ in $(seq 1 20); do curl -fs http://127.0.0.1:8001/version >/dev/null && break; sleep 1; done
start chaosproxy "$ROOT/infra/run-chaos-proxy.sh"
cd "$ROOT/backend"
start api .venv/bin/uvicorn app.main:app --host 127.0.0.1 --port 8000
for _ in $(seq 1 30); do curl -fs http://127.0.0.1:8000/api/v1/health >/dev/null && break; sleep 1; done
start worker .venv/bin/python -m app.worker
cd "$ROOT/frontend"
[ -d .next ] || npm run build
start web npm run start -- --hostname 127.0.0.1 --port 3000
echo "open http://127.0.0.1:3000/overview   (API docs: http://127.0.0.1:8000/docs)"
