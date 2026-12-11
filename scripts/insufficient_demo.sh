#!/usr/bin/env bash
# Isolated SIMULATED-SCENARIO instance for the "insufficient evidence" demonstration.
#   scripts/insufficient_demo.sh up     start an API (:8030) and web UI (:3001) with their OWN database, create the scenario's incident
#   scripts/insufficient_demo.sh down   stop what `up` started (by pid) and leave the database for inspection
# It never touches the live instance: separate database (.run/demo/), live telemetry URLs pointed at a closed port, evidence read from
# backend/fixtures/insufficient_evidence.json. Gemini is the REAL model: it sees only what the fixture holds. Needs the frontend built (npm run build).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"; D="$ROOT/.run/demo"; mkdir -p "$D"
API=8030; WEB=3001; TOKEN="demo-$(basename "$D")-token"
case "${1:-}" in
up)
  [ -f "$D/api.pid" ] && kill -0 "$(cat "$D/api.pid")" 2>/dev/null && { echo "already running"; exit 0; }
  rm -f "$D/insufficient.db"*
  ( cd "$ROOT/backend" && TRACE_DATABASE_URL="sqlite:///$D/insufficient.db" TRACE_EVIDENCE_FIXTURE_FILE="$ROOT/backend/fixtures/insufficient_evidence.json" \
    TRACE_PROMETHEUS_URL=http://127.0.0.1:9 TRACE_LOKI_URL=http://127.0.0.1:9 TRACE_JAEGER_URL=http://127.0.0.1:9 TRACE_KUBERNETES_URL=http://127.0.0.1:9 \
    TRACE_AUTO_COLLECT_EVIDENCE=false TRACE_API_TOKEN="$TOKEN" TRACE_ENVIRONMENT=simulated-scenario \
    nohup .venv/bin/uvicorn app.main:app --host 127.0.0.1 --port $API > "$D/api.log" 2>&1 & echo $! > "$D/api.pid" )
  for i in $(seq 1 30); do curl -s "localhost:$API/api/v1/health" >/dev/null && break; sleep 1; done
  curl -s -X POST "localhost:$API/api/v1/incidents/events" -H "Authorization: Bearer $TOKEN" -H 'content-type: application/json' -d "{
    \"service\":\"checkoutservice\",\"metric\":\"latency_p95\",\"severity\":\"medium\",\"trigger\":\"manual\",\"current_value\":480,\"baseline\":210,\"unit\":\"ms\",
    \"rule\":\"simulated scenario\",\"description\":\"SIMULATED SCENARIO: checkoutservice p95 latency rose; logs, traces and cluster state are unavailable\",
    \"detected_at\":\"$(date -u +%Y-%m-%dT%H:%M:%SZ)\"}" ; echo
  ( cd "$ROOT/frontend" && BACKEND_URL="http://127.0.0.1:$API" TRACE_API_TOKEN="$TOKEN" nohup npm run start -- --hostname 127.0.0.1 --port $WEB > "$D/web.log" 2>&1 & echo $! > "$D/web.pid" )
  echo "simulated scenario: http://127.0.0.1:$WEB  (API :$API, database $D/insufficient.db)";;
down)
  kt(){ for c in $(pgrep -P "$1" 2>/dev/null); do kt "$c"; done; kill "$1" 2>/dev/null || true; }
  for f in web api; do [ -f "$D/$f.pid" ] && kt "$(cat "$D/$f.pid")" && rm -f "$D/$f.pid"; done; echo stopped;;
*) echo "usage: $0 up|down"; exit 1;;
esac
