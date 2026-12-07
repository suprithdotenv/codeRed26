"""Kubernetes adapters added by Member 2.

  workloads()        cluster + workload health (nodes, deployments, pods, recent warnings) from the Kubernetes API.
                     Meant for the Admin Control Center's cluster panel, so it doesn't need its own Kubernetes client.
  event_history()    Kubernetes events stored in Loki by infra/observability/70-otel-k8s-events.yaml. The API server
                     keeps events only about an hour; Loki keeps them for its retention (6 h). Records use the same
                     EvidenceDraft / SourceOutcome types and the same `event/<uid>` id as the live adapter in
                     app/services/adapters.py, so the evidence engine de-duplicates them automatically.

Read-only (GET) through TRACE_KUBERNETES_URL (the read-only kubectl proxy). All text is redacted."""
from __future__ import annotations

import re
from datetime import datetime, timedelta, timezone
from urllib.parse import urlencode

from app.core.config import Settings
from app.schemas.common import SourceState
from app.services.adapters import EvidenceDraft, SourceOutcome
from app.services.redaction import redact
from app.telemetry.config import TelemetryConfig
from app.telemetry.health import QUERY_ERRORS, pod_service
from app.telemetry.http import ReadOnlyHttp, describe, join
from app.telemetry.schemas import (DeploymentState, EventSummary, NodeState, PodState, WorkloadsReport)

SERVICE_ID = re.compile(r"^[a-z0-9-]{1,60}$")
MAX_WINDOW = timedelta(hours=6)  # Loki retention (infra/observability/40-loki.yaml)
WARNING_WINDOW = timedelta(minutes=30)
# Pod <deploy>-<rs hash>-<5 chars>, ReplicaSet <deploy>-<rs hash>; same rules as the events collector.
_POD_SUFFIX = re.compile(r"^(.+)-[a-z0-9]{5,10}-[a-z0-9]{5}$")
_RS_SUFFIX = re.compile(r"^(.+)-[a-z0-9]{8,10}$")


def _ts(v: str | None) -> datetime | None:
    return datetime.fromisoformat(v.replace("Z", "+00:00")) if v else None


def object_service(kind: str | None, name: str) -> str:
    if kind == "Pod" and (m := _POD_SUFFIX.match(name)):
        return m.group(1)
    if kind == "ReplicaSet" and (m := _RS_SUFFIX.match(name)):
        return m.group(1)
    return name


# ------------------------------------------------------------------ workloads
def workloads(s: Settings, http: ReadOnlyHttp) -> WorkloadsReport:
    ns, base, now = s.kubernetes_namespace, s.kubernetes_url, datetime.now(timezone.utc)

    def empty(state: SourceState, detail: str) -> WorkloadsReport:
        return WorkloadsReport(generated_at=now, namespace=ns, state=state, detail=detail, nodes=[], deployments=[],
                               pods=[], warning_events=[])

    if not s.kubernetes_enabled:
        return empty(SourceState.ERROR, "Kubernetes integration disabled (TRACE_KUBERNETES_ENABLED=false)")
    try:
        node_items = http.get_json(join(base, "/api/v1/nodes"))["items"]
        dep_items = http.get_json(join(base, f"/apis/apps/v1/namespaces/{ns}/deployments"))["items"]
        pod_items = http.get_json(join(base, f"/api/v1/namespaces/{ns}/pods"))["items"]
        ev_items = http.get_json(join(base, f"/api/v1/namespaces/{ns}/events"), {"limit": 500})["items"]
    except QUERY_ERRORS as e:
        return empty(SourceState.ERROR, f"Kubernetes API query failed ({describe(e)}). This is not evidence about the workloads.")

    nodes = []
    for n in node_items:
        ready = next((c for c in n.get("status", {}).get("conditions", []) if c.get("type") == "Ready"), {})
        nodes.append(NodeState(name=n["metadata"]["name"], ready=ready.get("status") == "True",
                               kubelet_version=n.get("status", {}).get("nodeInfo", {}).get("kubeletVersion")))

    deployments = []
    for d in dep_items:
        st, spec = d.get("status", {}), d.get("spec", {})
        desired = int(spec.get("replicas", 1))
        ready, avail, upd = (int(st.get(k, 0) or 0) for k in ("readyReplicas", "availableReplicas", "updatedReplicas"))
        conds = [f"{c.get('type')}={c.get('status')}" + (f" ({c.get('reason')})" if c.get("reason") else "")
                 for c in st.get("conditions", [])]
        deployments.append(DeploymentState(
            name=d["metadata"]["name"], desired=desired, ready=ready, available=avail, updated=upd,
            images=[c.get("image", "") for c in spec.get("template", {}).get("spec", {}).get("containers", [])],
            healthy=avail >= desired and ready >= desired, conditions=conds,
            revision=d["metadata"].get("annotations", {}).get("deployment.kubernetes.io/revision")))

    pods = []
    for p in pod_items:
        st = p.get("status", {})
        cs = st.get("containerStatuses") or []
        waiting = next((c["state"]["waiting"].get("reason") for c in cs if c.get("state", {}).get("waiting")), None)
        last = next((c["lastState"]["terminated"] for c in cs if c.get("lastState", {}).get("terminated")), None)
        pods.append(PodState(
            name=p["metadata"]["name"], service=pod_service(p), phase=st.get("phase", "Unknown"),
            ready=bool(cs) and all(c.get("ready") for c in cs), restarts=sum(c.get("restartCount", 0) for c in cs),
            waiting_reason=waiting, last_termination_reason=(last or {}).get("reason"),
            last_termination_at=_ts((last or {}).get("finishedAt")), started_at=_ts(st.get("startTime")),
            node=p.get("spec", {}).get("nodeName")))

    warnings = []
    for e in ev_items:
        if e.get("type") != "Warning":
            continue
        at = _ts(e.get("lastTimestamp") or e.get("eventTime") or e.get("firstTimestamp"))
        if at is None or now - at > WARNING_WINDOW:
            continue
        obj = e.get("involvedObject", {})
        warnings.append(EventSummary(at=at, type="Warning", reason=e.get("reason") or "", count=int(e.get("count") or 1),
                                     object=f"{obj.get('kind')}/{obj.get('name')}",
                                     service=object_service(obj.get("kind"), obj.get("name", "")),
                                     message=redact(e.get("message") or "")[:400]))
    warnings.sort(key=lambda w: w.at, reverse=True)

    unhealthy = [d.name for d in deployments if not d.healthy]
    not_ready_nodes = [n.name for n in nodes if not n.ready]
    detail = f"{len(nodes)} nodes, {len(deployments)} deployments ({len(deployments) - len(unhealthy)} healthy), {len(pods)} pods"
    if unhealthy:
        detail += f"; unhealthy: {', '.join(sorted(unhealthy))}"
    if not_ready_nodes:
        detail += f"; nodes not ready: {', '.join(not_ready_nodes)}"
    state = SourceState.OK if (deployments or pods) else SourceState.EMPTY
    return WorkloadsReport(generated_at=now, namespace=ns, state=state, detail=detail, nodes=nodes,
                           deployments=sorted(deployments, key=lambda d: d.name), pods=sorted(pods, key=lambda p: p.name),
                           warning_events=warnings[:50])


# ------------------------------------------------------------------ event history (Loki)
def event_history(s: Settings, cfg: TelemetryConfig, http: ReadOnlyHttp, service: str, start: datetime, end: datetime,
                  limit: int = 50) -> SourceOutcome:
    if not SERVICE_ID.match(service):
        raise ValueError("invalid service id")
    if end - start > MAX_WINDOW:
        start = end - MAX_WINDOW
    limit = max(1, min(limit, 200))
    q = f'{{service_name="{cfg.k8s_events.loki_service_name}", k8s_deployment_name="{service}"}}'
    out = SourceOutcome("kubernetes", f"kubernetes event history: {service}", SourceState.EMPTY, "", q, start, end)
    try:
        body = http.get_json(join(s.loki_url, "/loki/api/v1/query_range"),
                             {"query": q, "start": int(start.timestamp() * 1e9), "end": int(end.timestamp() * 1e9),
                              "limit": limit, "direction": "backward"})
        streams = body["data"]["result"]
    except QUERY_ERRORS as e:
        out.state, out.detail = SourceState.ERROR, f"Loki query failed ({describe(e)}). This is not evidence about {service}."
        return out

    # The collector writes one line per watch update (an event's count grows), so keep the newest line per event uid.
    latest: dict[str, tuple[int, str, dict]] = {}
    for st in streams:
        labels = st.get("stream", {})
        for ts, line in st.get("values", []):
            uid = labels.get("k8s_event_uid") or f"{ts}"
            if uid not in latest or int(ts) > latest[uid][0]:
                latest[uid] = (int(ts), line, labels)
    rows = sorted(latest.items(), key=lambda kv: -kv[1][0])
    for uid, (ts, line, labels) in rows[:limit]:
        at = datetime.fromtimestamp(ts / 1e9, timezone.utc)
        warn = labels.get("k8s_event_type") == "Warning" or line.startswith("Warning")
        out.records.append(EvidenceDraft(
            "kubernetes", "k8s_event", f"event/{uid}", service, at,
            redact(f"Kubernetes event (from Loki history): {line}")[: s.max_evidence_chars],
            join(s.loki_url, "/loki/api/v1/query_range") + "?" + urlencode({"query": q, "start": ts - 1, "end": ts + 1}), q,
            relevance=0.8 if warn else 0.35,
            meta={"reason": labels.get("k8s_event_reason"), "type": labels.get("k8s_event_type"),
                  "count": labels.get("k8s_event_count"), "stored_in": "loki"}))
    if out.records:
        truncated = sum(len(st.get("values", [])) for st in streams) >= limit
        out.state = SourceState.SAMPLED if truncated else SourceState.OK
        out.detail = f"{len(out.records)} events" + ("; the query limit was reached, older events may exist" if truncated else "")
    else:
        out.detail = (f"No stored Kubernetes events for {service} in the window. This does not mean nothing happened: "
                      "the events collector may not be deployed, or events may predate it.")
    return out
