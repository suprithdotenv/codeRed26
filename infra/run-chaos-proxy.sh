#!/usr/bin/env bash
# WRITE-capable gateway for the fault-injection controller — but only as the least-privilege
# `trace-chaos` ServiceAccount (infra/chaos/rbac.yaml), via impersonation. Anything the Role does not
# allow is rejected by the API server with 403, whatever the caller sends.
# Listens on localhost only. Do not expose this port.
exec kubectl proxy --address=127.0.0.1 --port=8002 --as=system:serviceaccount:trace-system:trace-chaos
