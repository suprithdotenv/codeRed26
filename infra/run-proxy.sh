#!/usr/bin/env bash
# Read-only gateway from the laptop to the cluster. `kubectl proxy` rejects every write method, so the TRACE
# backend (which only issues GETs anyway) physically cannot modify the cluster through this path.
#   Prometheus : http://127.0.0.1:8001/api/v1/namespaces/observability/services/prometheus:9090/proxy
#   Loki       : http://127.0.0.1:8001/api/v1/namespaces/observability/services/loki:3100/proxy
#   Jaeger     : http://127.0.0.1:8001/api/v1/namespaces/observability/services/jaeger:16686/proxy
#   Kubernetes : http://127.0.0.1:8001
exec kubectl proxy --address=127.0.0.1 --port=8001 --reject-methods='POST,PUT,PATCH,DELETE'
