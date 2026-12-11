#!/usr/bin/env bash
# Remove exactly the three env vars added by 90-enable-tracing.sh. The backed-up originals in
# infra/backup/online-boutique-*/ had none of them, so this restores the pre-Phase-2 pod spec.
set -euo pipefail
NS="${APP_NS:-online-boutique}"
ALL=(productcatalogservice currencyservice paymentservice checkoutservice emailservice recommendationservice frontend)
SERVICES=("$@"); [ ${#SERVICES[@]} -eq 0 ] && SERVICES=("${ALL[@]}")
for svc in "${SERVICES[@]}"; do
  echo ">> $svc"
  kubectl -n "$NS" set env "deployment/$svc" ENABLE_TRACING- COLLECTOR_SERVICE_ADDR- OTEL_SERVICE_NAME-
  kubectl -n "$NS" rollout status "deployment/$svc" --timeout=180s
done
