"""Remediation safety gate + dry run (PDF §14, §19).

TRACE NEVER EXECUTES REMEDIATION. A proposed action (from Gemini or typed by an engineer) is
  1. validated against a strict allow-list (this module),
  2. described by a READ-ONLY dry run (GET of current workload state; no write call is ever made),
  3. shown to the engineer, who may approve or block it. "Approve" records the decision; applying the command is a
     manual step performed by the engineer outside TRACE in this phase.
Anything outside the allow-list is blocked with the reasons, and counted as an unsafe action blocked."""
from __future__ import annotations

import re
import shlex

import httpx

from app.core.config import Settings
from app.services.topology import Topology

_META = re.compile(r"[;&|`$<>\\\n\r(){}*?]")
_ENV_KEY = re.compile(r"^[A-Z_][A-Z0-9_]{0,60}$")
_ENV_VAL = re.compile(r"^[A-Za-z0-9_.:/-]{0,100}$")
_MEM = re.compile(r"^(\d{2,5})(Mi|Gi)$")
_CPU = re.compile(r"^(\d{1,4})m$|^([1-2])$")
SECRET_WORDS = re.compile(r"(?i)secret|password|token|key|credential")
MAX_REPLICAS = 5
MAX_MEM_MI = 1024


def validate(command: str, topo: Topology, namespace: str) -> tuple[bool, list[dict], dict | None]:
    """Returns (allowed, checks, parsed). Every check is reported, pass or fail, for the dry-run display."""
    checks: list[dict] = []

    def chk(name: str, ok: bool, detail: str):
        checks.append({"check": name, "pass": ok, "detail": detail})
        return ok

    command = (command or "").strip()
    if not chk("single plain command", bool(command) and not _META.search(command) and len(command) < 300,
               "no shell metacharacters, pipes, substitutions or newlines; under 300 chars"):
        return False, checks, None
    try:
        argv = shlex.split(command)
    except ValueError:
        chk("parsable", False, "could not parse the command")
        return False, checks, None
    if not chk("tool is kubectl", bool(argv) and argv[0] == "kubectl", f"got {argv[0] if argv else '(empty)'}"):
        return False, checks, None
    args = argv[1:]
    if not chk("no cluster-wide scope", not any(a == "-A" or a.startswith("--all") for a in args), "no -A / --all"):
        return False, checks, None
    ns, rest, skip = namespace, [], False
    for i, a in enumerate(args):
        if skip:
            skip = False
        elif a in ("-n", "--namespace") and i + 1 < len(args):
            ns, skip = args[i + 1], True
        elif a.startswith("--namespace="):
            ns = a.split("=", 1)[1]
        else:
            rest.append(a)
    args = rest
    if not chk("namespace is the application namespace", ns == namespace, f"namespace {ns!r} (allowed: {namespace!r})"):
        return False, checks, None
    pos = [a for a in args if not a.startswith("-")]
    verb = pos[0] if pos else ""
    sub = pos[1] if verb in ("rollout", "set") and len(pos) > 1 else None
    action = f"{verb} {sub}".strip() if sub else verb
    allowed = {"scale", "rollout restart", "rollout undo", "set resources", "set env"}
    if not chk("action is on the allow-list", action in allowed, f"{action!r}; allowed: {', '.join(sorted(allowed))}"):
        return False, checks, None
    target = next((a for a in pos[(2 if sub else 1):] if a.startswith("deployment/") or a.startswith("deploy/")), None)
    if not chk("targets exactly one Deployment", target is not None, "expected deployment/<service>"):
        return False, checks, None
    # kubectl applies a command to EVERY resource named on it, so exactly one target may appear (KEY=value pairs excepted for set env)
    operands = [a for a in pos[(2 if sub else 1):] if not (action == "set env" and "=" in a)]
    if not chk("names exactly one resource", operands == [target], f"operands: {operands}"):
        return False, checks, None
    svc = target.split("/", 1)[1]
    if not chk("target is a service of this application", svc in topo.services and topo.services[svc].kind != "client",
               f"{svc!r} must be a declared service"):
        return False, checks, None
    parsed: dict = {"action": action, "service": svc, "namespace": ns}
    flags = [a for a in args if a.startswith("-")]
    if action == "scale":
        rep = next((a.split("=", 1)[1] for a in flags if a.startswith("--replicas=")), None)
        ok = rep is not None and rep.isdigit() and 1 <= int(rep) <= MAX_REPLICAS
        if not chk("replica count is sane", ok, f"--replicas={rep}; allowed 1..{MAX_REPLICAS} (scaling to 0 is an outage)"):
            return False, checks, None
        parsed["replicas"] = int(rep)
    elif action == "set resources":
        lim = next((a.split("=", 1)[1] for a in flags if a.startswith("--limits=")), None)
        parts = dict(p.split("=", 1) for p in (lim or "").split(",") if "=" in p)
        ok = bool(parts) and set(parts) <= {"memory", "cpu"}
        if ok and "memory" in parts:
            m = _MEM.match(parts["memory"])
            ok = bool(m) and (int(m.group(1)) * (1024 if m.group(2) == "Gi" else 1)) <= MAX_MEM_MI
        if ok and "cpu" in parts:
            ok = bool(_CPU.match(parts["cpu"]))
        if not chk("resource limits are bounded", ok, f"--limits={lim}; memory <= {MAX_MEM_MI}Mi, cpu <= 2"):
            return False, checks, None
        parsed["limits"] = parts
    elif action == "set env":
        kvs = [a for a in pos[3:] if "=" in a] if len(pos) > 3 else [a for a in args if "=" in a and not a.startswith("-")]
        ok = bool(kvs) and all(_ENV_KEY.match(k.split("=", 1)[0]) and _ENV_VAL.match(k.split("=", 1)[1]) and
                               not SECRET_WORDS.search(k.split("=", 1)[0]) for k in kvs)
        if not chk("env change is simple and not secret-like", ok, f"{kvs}"):
            return False, checks, None
        parsed["env"] = dict(k.split("=", 1) for k in kvs)
    elif action == "rollout undo":
        rev = next((a.split("=", 1)[1] for a in flags if a.startswith("--to-revision=")), None)
        if not chk("revision argument is numeric", rev is None or rev.isdigit(), f"--to-revision={rev}"):
            return False, checks, None
        parsed["to_revision"] = int(rev) if rev else None
    known = ("--replicas=", "--limits=", "--to-revision=", "-n", "--namespace")
    stray = [f for f in flags if not f.startswith(known) and f not in ("-n", "--namespace")]
    if not chk("no unrecognised flags", not stray, f"unrecognised: {stray}" if stray else "none"):
        return False, checks, None
    return True, checks, parsed


def dry_run(s: Settings, parsed: dict) -> dict:
    """Describe the change using READ-ONLY GETs of the live workload. Nothing is written."""
    svc, ns = parsed["service"], parsed["namespace"]
    base = s.kubernetes_url.rstrip("/")
    out: dict = {"mode": "read-only description; TRACE never applies changes", "service": svc}
    try:
        dep = httpx.get(f"{base}/apis/apps/v1/namespaces/{ns}/deployments/{svc}", timeout=5).json()
        spec = dep["spec"]
        c0 = spec["template"]["spec"]["containers"][0]
        out["current"] = {"replicas": spec.get("replicas"), "available": dep["status"].get("availableReplicas", 0),
                          "image": c0["image"], "limits": c0.get("resources", {}).get("limits", {}),
                          "revision": dep["metadata"]["annotations"].get("deployment.kubernetes.io/revision")}
    except (httpx.HTTPError, KeyError, ValueError) as e:
        out["error"] = f"could not read current state ({type(e).__name__}); the change cannot be described"
        return out
    cur, a = out["current"], parsed["action"]
    if a == "scale":
        out["would"] = f"scale {svc} from {cur['replicas']} to {parsed['replicas']} replicas"
        out["risks"] = ["brief capacity change"] + (["fewer replicas reduce availability"] if parsed["replicas"] < (cur["replicas"] or 0) else [])
    elif a == "rollout restart":
        out["would"] = f"restart all pods of {svc} (rolling); revision {cur['revision']} stays, a new ReplicaSet is created"
        out["risks"] = ["in-flight requests may fail during the restart", "any state held in memory is lost"]
    elif a == "rollout undo":
        out["would"] = f"roll {svc} back from revision {cur['revision']} to " + (f"revision {parsed['to_revision']}" if parsed["to_revision"] else "the previous revision")
        out["risks"] = ["reverts every change made since that revision, not only the faulty one"]
    elif a == "set resources":
        out["would"] = f"change {svc} limits from {cur['limits']} to {parsed['limits']} (triggers a rolling restart)"
        out["risks"] = ["rolling restart", "higher limits increase node pressure on a small cluster"]
    elif a == "set env":
        out["would"] = f"set environment {parsed['env']} on {svc} (triggers a rolling restart)"
        out["risks"] = ["rolling restart", "a wrong value can break the service"]
    return out
