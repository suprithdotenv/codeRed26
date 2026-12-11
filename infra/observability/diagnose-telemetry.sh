#!/usr/bin/env bash
# Read-only diagnostics for the telemetry pipeline (Member 2). Changes nothing: only `kubectl get/describe/logs/auth can-i`.
# Usage: infra/observability/diagnose-telemetry.sh [app-namespace] > telemetry-diagnose.txt 2>&1
set -uo pipefail
APP_NS="${1:-online-boutique}"
OBS=observability
q() { python3 -c 'import sys, urllib.parse; print(urllib.parse.quote(sys.argv[1], safe=""))' "$1"; }
section() { printf '\n==================== %s ====================\n' "$*"; }

section "pods in $OBS"
kubectl -n "$OBS" get pods -o wide

section "restarts / last termination / limits per pipeline pod"
kubectl -n "$OBS" get pods -o custom-columns='POD:.metadata.name,READY:.status.containerStatuses[*].ready,RESTARTS:.status.containerStatuses[*].restartCount,LAST_REASON:.status.containerStatuses[*].lastState.terminated.reason,LAST_AT:.status.containerStatuses[*].lastState.terminated.finishedAt,MEM_LIMIT:.spec.containers[*].resources.limits.memory'

section "Jaeger: memory use now (cAdvisor via Prometheus) and settings"
kubectl get --raw "/api/v1/namespaces/$OBS/services/prometheus:9090/proxy/api/v1/query?query=$(q 'max by (pod)(container_memory_working_set_bytes{namespace="observability",container="jaeger"}) / 1048576')" ; echo
kubectl get --raw "/api/v1/namespaces/$OBS/services/prometheus:9090/proxy/api/v1/query?query=$(q 'max_over_time(max by (pod)(container_memory_working_set_bytes{namespace="observability",container="jaeger"})[2h:1m]) / 1048576')" ; echo
kubectl -n "$OBS" get deploy jaeger -o jsonpath='{.spec.template.spec.containers[0].args}{"\n"}{.spec.template.spec.containers[0].env}{"\n"}'

section "Jaeger: logs of the previous (crashed) container, last 30 lines"
kubectl -n "$OBS" logs deploy/jaeger --previous --tail=30 2>&1 || true

section "Online Boutique span rate (how fast Jaeger fills)"
kubectl get --raw "/api/v1/namespaces/$OBS/services/prometheus:9090/proxy/api/v1/query?query=$(q 'sum(rate(otelcol_receiver_accepted_spans[5m]))')" ; echo

section "Traces per second (frontend server spans = one per user request = one trace) -> sizes --memory.max-traces"
kubectl get --raw "/api/v1/namespaces/$OBS/services/prometheus:9090/proxy/api/v1/query?query=$(q 'sum(rate(traces_span_metrics_calls_total{service_name="frontend",span_kind="SPAN_KIND_SERVER"}[5m]))')" ; echo
section "Jaeger memory growth rate over the last 10 min (MiB/min; only meaningful if Jaeger has not restarted in that time)"
kubectl get --raw "/api/v1/namespaces/$OBS/services/prometheus:9090/proxy/api/v1/query?query=$(q 'deriv(max(container_memory_working_set_bytes{namespace="observability",container="jaeger"})[10m:30s]) * 60 / 1048576')" ; echo

section "events collector: deployment, pod, logs"
kubectl -n "$OBS" get deploy,pod -l app=otel-k8s-events -o wide 2>&1
kubectl -n "$OBS" logs deploy/otel-k8s-events --tail=60 2>&1 || true

section "events collector: RBAC (expect yes / yes / yes)"
for v in get list watch; do
  printf '%s events in %s: ' "$v" "$APP_NS"
  kubectl auth can-i "$v" events -n "$APP_NS" --as="system:serviceaccount:$OBS:otel-k8s-events"
done

section "events collector: its own counters (received from API / sent to Loki / failed)"
kubectl get --raw "/api/v1/namespaces/$OBS/services/otel-k8s-events:8888/proxy/metrics" 2>&1 \
  | grep -E '^otelcol_(receiver_(accepted|refused)|exporter_(sent|send_failed))_log_records' || echo "(no counters: collector not reachable)"

section "events in $APP_NS according to the API server (newest 10)"
kubectl -n "$APP_NS" get events --sort-by=.lastTimestamp 2>&1 | tail -10

section "events stored in Loki (last 1h) and their labels"
kubectl get --raw "/api/v1/namespaces/$OBS/services/loki:3100/proxy/loki/api/v1/query?query=$(q 'sum by (k8s_deployment_name)(count_over_time({service_name="k8s-events"}[1h]))')" ; echo
kubectl get --raw "/api/v1/namespaces/$OBS/services/loki:3100/proxy/loki/api/v1/label/service_name/values" ; echo
