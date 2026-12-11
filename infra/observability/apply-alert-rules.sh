#!/usr/bin/env bash
# Load TRACE's Prometheus alerting rules into the running Prometheus WITHOUT restarting it (a restart would drop the in-memory
# metrics Prometheus holds). Only the prometheus-config ConfigMap is applied; the Deployment is untouched. Idempotent.
#
#   infra/observability/apply-alert-rules.sh            apply + reload + show the rules Prometheus reports
#
# The rules live in infra/observability/20-prometheus.yaml (generated from backend/app/services/prom_rules.py).
set -euo pipefail
cd "$(dirname "$0")"
python3 - <<'PY' | kubectl apply -f -
import re, sys
docs = open("20-prometheus.yaml").read().split("\n---\n")
cm = [d for d in docs if "kind: ConfigMap" in d and "name: prometheus-config" in d]
assert len(cm) == 1, "prometheus-config ConfigMap not found"
sys.stdout.write(cm[0])
PY
echo "ConfigMap applied. Waiting for the kubelet to sync the mounted file (up to ~90 s)..."
for i in $(seq 1 30); do
  if kubectl -n observability exec deploy/prometheus -- sh -c 'test -s /etc/prometheus/alerts.yml' 2>/dev/null; then break; fi
  sleep 3
done
kubectl -n observability exec deploy/prometheus -- wget -qO- --post-data= http://localhost:9090/-/reload
sleep 2
kubectl -n observability exec deploy/prometheus -- wget -qO- 'http://localhost:9090/api/v1/rules?type=alert' \
  | python3 -c "import sys,json;d=json.load(sys.stdin);[print(' ',g['name'],'->',', '.join(r['name']+'('+r['state']+')' for r in g['rules'])) for g in d['data']['groups']]"
