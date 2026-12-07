"""The telemetry routes must actually be mounted on the application (they were once shipped but never registered,
so every /api/v1/telemetry/* call returned 404 on the running backend)."""
from app.main import app

TELEMETRY = {
    "/api/v1/telemetry/health",
    "/api/v1/telemetry/kubernetes/workloads",
    "/api/v1/telemetry/kubernetes/events/history",
    "/api/v1/telemetry/scenarios",
    "/api/v1/telemetry/verify-fault",
}


def _paths() -> dict[str, set[str]]:
    """path -> HTTP methods, from the OpenAPI schema (included routers are not flattened into app.routes)."""
    return {path: {m.upper() for m in ops} for path, ops in app.openapi()["paths"].items()}


def test_all_five_telemetry_routes_are_registered():
    assert TELEMETRY <= set(_paths()), f"missing: {sorted(TELEMETRY - set(_paths()))}"


def test_telemetry_routes_are_read_only():
    for p in TELEMETRY:
        assert _paths()[p] == {"GET"}, f"{p} must be GET only"


def test_existing_routers_still_mounted():
    paths = set(_paths())
    for p in ("/api/v1/overview", "/api/v1/incidents", "/api/v1/admin/status", "/api/v1/ai/status"):
        assert p in paths
