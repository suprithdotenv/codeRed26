#!/usr/bin/env bash
# Enable OTLP tracing on Online Boutique services that ship OpenTelemetry code (gated by ENABLE_TRACING=1).
# Only adds three env vars per Deployment; triggers a normal rolling restart. Reversible: rollback-tracing.sh.
# Services WITHOUT tracing code in v0.10.7 (cartservice, shippingservice, adservice) are intentionally untouched.
# Usage: 90-enable-tracing.sh [service ...]   (default: all seven)
set -euo pipefail
NS="${APP_NS:-online-boutique}"
COLLECTOR="otel-collector.observability:4317"
ALL=(productcatalogservice currencyservice paymentservice checkoutservice emailservice recommendationservice frontend)
SERVICES=("$@"); [ ${#SERVICES[@]} -eq 0 ] && SERVICES=("${ALL[@]}")
for svc in "${SERVICES[@]}"; do
  echo ">> $svc"
  kubectl -n "$NS" set env "deployment/$svc" ENABLE_TRACING=1 "COLLECTOR_SERVICE_ADDR=$COLLECTOR" "OTEL_SERVICE_NAME=$svc"
  kubectl -n "$NS" rollout status "deployment/$svc" --timeout=180s
done
