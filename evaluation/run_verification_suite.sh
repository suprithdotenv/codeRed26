#!/usr/bin/env bash
# Runs every fault scenario once, sequentially, through the Admin API against the live cluster, and logs real telemetry.
# ~18 minutes. Requires scripts/run_all.sh and TRACE_CHAOS_ENABLED=true. Each run ends with rollback + verified recovery
# (or the suite stops and reports the failure).
set -u
cd "$(dirname "$0")/.."
PY=backend/.venv/bin/python
run() { echo; echo "################ $*"; $PY evaluation/live_experiment.py "$@" || { echo "SUITE ABORTED"; exit 1; }; sleep 90; }
run pod_failure productcatalogservice 60
run cpu_stress frontend 180 '{"cpu_limit_m": 20}'
run memory_stress currencyservice 240 '{"memory_limit_mi": 24}'
run network_latency recommendationservice 150 '{"delay_ms": 500, "downstream": "productcatalogservice"}'
run config_failure recommendationservice 150
echo; echo "SUITE FINISHED"
