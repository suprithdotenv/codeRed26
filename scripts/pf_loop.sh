#!/usr/bin/env bash
# Self-restarting port-forward: `kubectl port-forward svc/...` is pinned to ONE pod and dies when that pod is replaced
# (e.g. during a pod-failure fault). Usage: pf_loop.sh <namespace> <service> <local-port>:<service-port>
while true; do
  kubectl -n "$1" port-forward --address 127.0.0.1 "svc/$2" "$3" || true
  sleep 1
done
