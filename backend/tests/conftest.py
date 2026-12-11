"""Runs before any test module imports the app, so NO test can ever touch the real database or live telemetry.
(An earlier test module imported app code before the temp DB was configured; this file makes that impossible.)"""
import os
import tempfile

_tmp = tempfile.mkdtemp(prefix="trace-test-")
os.environ["TRACE_DATABASE_URL"] = f"sqlite:///{_tmp}/t.db"
for name in ("PROMETHEUS", "LOKI", "JAEGER", "KUBERNETES"):
    os.environ[f"TRACE_{name}_URL"] = "http://127.0.0.1:1"  # guaranteed unreachable
os.environ["TRACE_KUBERNETES_ENABLED"] = "true"
os.environ["TRACE_KUBERNETES_NAMESPACE"] = "default"  # fixtures model the default namespace; a developer .env must not change that
os.environ["TRACE_GEMINI_API_KEY"] = ""
os.environ["TRACE_GEMINI_MODEL"] = ""
os.environ["TRACE_CHAOS_ENABLED"] = "true"
os.environ["TRACE_CHAOS_RECOVERY_TIMEOUT_S"] = "3"
# The background evidence collector and the automatic recovery sweep are switched off for the general suite (they would query
# the unreachable sources on every event); the tests that cover them turn them on explicitly.
os.environ["TRACE_AUTO_COLLECT_EVIDENCE"] = "false"
os.environ["TRACE_AUTO_RECOVERY_ENABLED"] = "false"
os.environ["TRACE_RATE_LIMIT_PER_MIN"] = "0"   # the general suite posts hundreds of events; test_security enables it explicitly
