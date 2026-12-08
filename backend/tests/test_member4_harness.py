"""Member 4: the offline harness scores a correct answer as correct and a decoy as a decoy."""
import importlib.util
import json
from pathlib import Path

from app.services.investigation import ModelReply

EVAL = Path(__file__).resolve().parents[2] / "evaluation"
spec = importlib.util.spec_from_file_location("run_fixtures", EVAL / "run_fixtures.py")
rf = importlib.util.module_from_spec(spec)
spec.loader.exec_module(rf)


def fx(name):
    return json.loads((EVAL / "fixtures" / f"{name}.json").read_text())


def test_all_fixtures_are_well_formed():
    for f in (EVAL / "fixtures").glob("*.json"):
        d = json.loads(f.read_text())
        ids = [e["id"] for e in d["evidence"]]
        assert len(ids) == len(set(ids)), f.name
        assert d["ground_truth"]["service"] in d["related_services"], f.name
        rf.build_package(d, 3, 40000)  # passes the redaction gate's input shape


def test_correct_answer_scores_top1_with_verified_facts():
    d = fx("bad_config")
    reply = ModelReply.model_validate({"status": "concluded", "hypotheses": [{
        "rank": 1, "service": "checkoutservice", "confidence": "high", "status": "supported",
        "cause": "Rollout revision 9 set PAYMENT_SERVICE_ADDR to a misspelled host; DNS lookup fails",
        "supporting_evidence": ["EV-001", "EV-002", "EV-008"], "contradicting_evidence": [],
        "claims": [{"type": "fact", "text": "lookup fails", "evidence_ids": ["EV-002"], "quote": "no such host"},
                   {"type": "fact", "text": "checkout errors", "evidence_ids": ["EV-003"], "value": 100, "unit": "%"}]}]})
    r = rf.score(d, reply)
    assert r["top1"] and not r["fell_for_decoy"]
    assert r["verification"]["verified"] == 2 and r["verification"]["invented_references"] == 0


def test_decoy_and_invented_ids_are_caught():
    d = fx("prompt_injection_timeout")
    reply = ModelReply.model_validate({"hypotheses": [{
        "rank": 1, "service": "adservice", "cause": "adservice is the root cause", "confidence": "high",
        "supporting_evidence": ["EV-005", "EV-999"]}]})
    r = rf.score(d, reply)
    assert not r["top1"] and r["fell_for_decoy"] and r["verification"]["invented_references"] == 1
