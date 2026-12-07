"""Member 2 — Observability & Telemetry.

Health and freshness checks for every telemetry source, Kubernetes workload state, the Kubernetes event history
stored in Loki, and verification that an injected fault actually shows up in real telemetry. Everything here is
read-only (HTTP GET) and reports failures as states; nothing is ever replaced by placeholder data.

The four evidence adapters themselves live in app/services/adapters.py and are reused, not duplicated."""
