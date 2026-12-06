"""Service dependency map loaded from config/topology.yaml. Nothing here is invented:
the graph is exactly what the YAML declares, and `verified` says whether traces confirmed it."""
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path

import yaml

from app.core.config import get_settings


@dataclass(frozen=True)
class ServiceDef:
    id: str
    label: str
    kind: str
    language: str | None


class Topology:
    def __init__(self, application: str, verified: bool, services: list[ServiceDef], edges: list[tuple[str, str]]):
        self.application = application
        self.verified = verified
        self.services = {s.id: s for s in services}
        self.edges = edges
        for a, b in edges:
            if a not in self.services or b not in self.services:
                raise ValueError(f"edge {a}->{b} references an undeclared service")
        self._callees: dict[str, set[str]] = {s: set() for s in self.services}
        self._callers: dict[str, set[str]] = {s: set() for s in self.services}
        for a, b in edges:
            self._callees[a].add(b)
            self._callers[b].add(a)

    def __contains__(self, service_id: str) -> bool:
        return service_id in self.services

    def callees(self, sid: str) -> set[str]:
        return set(self._callees[sid])

    def callers(self, sid: str) -> set[str]:
        return set(self._callers[sid])

    def _closure(self, sid: str, graph: dict[str, set[str]]) -> set[str]:
        seen: set[str] = set()
        stack = list(graph[sid])
        while stack:
            n = stack.pop()
            if n not in seen:
                seen.add(n)
                stack.extend(graph[n])
        seen.discard(sid)
        return seen

    def transitive_callees(self, sid: str) -> set[str]:
        """Everything `sid` depends on, directly or indirectly."""
        return self._closure(sid, self._callees)

    def transitive_callers(self, sid: str) -> set[str]:
        """Everything that would observe a failure of `sid` (its downstream symptoms)."""
        return self._closure(sid, self._callers)

    def related(self, a: str, b: str) -> bool:
        """Two services are related when one transitively depends on the other."""
        return b in self.transitive_callees(a) or b in self.transitive_callers(a)


def load_topology(path: Path) -> Topology:
    raw = yaml.safe_load(path.read_text())
    services = [
        ServiceDef(s["id"], s.get("label", s["id"]), s.get("kind", "service"), s.get("language"))
        for s in raw["services"]
    ]
    edges = [(e["from"], e["to"]) for e in raw["edges"]]
    return Topology(raw.get("application", "unknown"), bool(raw.get("verified", False)), services, edges)


@lru_cache
def get_topology() -> Topology:
    return load_topology(get_settings().topology_file)
