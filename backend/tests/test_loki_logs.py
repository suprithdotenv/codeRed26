"""Loki log retrieval: the 'Logs: 0' bug.

Root cause: the automatic query kept ONLY error-like lines, but Online Boutique mostly logs ordinary request lines and many faults leave no error
wording, so incidents showed 0 logs while Loki held thousands of lines. These tests feed the adapter fixed Loki answers (a fake transport; the real
Loki was queried separately and is reported in the audit document). They prove the adapter's rules, not that Loki is reachable."""
from datetime import timedelta

import httpx

from app.services import adapters as A
from app.schemas.common import SourceState
from test_evidence_states import END, S, START, http, loki_body, ns, ok, refused, status  # noqa: F401  (http is a fixture)


def count(n: int):
    return ok({"status": "success", "data": {"result": [{"metric": {}, "value": [1, str(n)]}] if n is not None else []}})


def lines(n: int, text="GET /product/{} 200 {}ms"):
    return [(END - timedelta(seconds=i * 3), text.format(i, 10 + i % 7)) for i in range(n)]


def route(error_lines, context_lines, total):
    """The error-filtered query contains `|~`; the context query is the bare selector."""
    def rng(p):
        return httpx.Response(200, json=loki_body(error_lines if "|~" in p["query"] else context_lines))
    return {"/loki/api/v1/query": count(total), "/loki/api/v1/query_range": rng}


def test_no_error_lines_but_logs_exist_returns_context_lines_marked_as_such(http):
    http(route([], lines(60), 4800))
    out = A.fetch_logs(S, "checkoutservice", START, END, "local")
    assert out.state == SourceState.OK and len(out.records) >= 1
    assert all(r.meta["matched"] == "context" for r in out.records)
    assert "No error-like lines" in out.detail and "4800" in out.detail
    assert "not proof of health" in out.detail


def test_context_lines_are_deduplicated_so_repeated_request_lines_do_not_flood(http):
    http(route([], lines(60), 60))
    out = A.fetch_logs(S, "checkoutservice", START, END, "local")
    # sixty lines that differ only by numbers are one representative line
    assert len(out.records) == 1


def test_error_lines_come_first_and_context_fills_up_to_the_limit(http):
    errs = [(END - timedelta(seconds=1), "ERROR payment declined")]
    ctx = [(END - timedelta(seconds=i + 5), f"worker {c} started") for i, c in enumerate("abcdefgh")]
    http(route(errs, ctx, 300))
    out = A.fetch_logs(S, "checkoutservice", START, END, "local", limit=5)
    kinds = [r.meta["matched"] for r in out.records]
    assert kinds.count("match") == 1 and kinds.count("context") == 4 and len(out.records) == 5
    assert max(out.records, key=lambda r: r.relevance).meta["matched"] == "match"
    assert "1 error-like line(s) plus 4 context line(s)" in out.detail


def test_loki_with_no_lines_at_all_is_empty_and_never_invents_logs(http):
    http(route([], [], 0))
    out = A.fetch_logs(S, "productcatalogservice", START, END, "local")
    assert out.state == SourceState.EMPTY and out.records == []
    assert "Loki holds 0 line(s)" in out.detail and "does not mean productcatalogservice worked correctly" in out.detail


def test_unreachable_loki_is_reported_as_unavailable_not_as_no_logs(http):
    http({"/loki/api/v1/query_range": refused})
    out = A.fetch_logs(S, "checkoutservice", START, END, "local")
    assert out.state == SourceState.ERROR and "unavailable" in out.detail and "not evidence about checkoutservice" in out.detail


def test_a_rejected_query_is_reported_as_query_failed(http):
    http({"/loki/api/v1/query_range": status(400)})
    out = A.fetch_logs(S, "checkoutservice", START, END, "local")
    assert out.state == SourceState.ERROR and "query failed" in out.detail and "rejected" in out.detail


def test_a_failing_count_or_context_query_never_hides_the_error_lines(http):
    errs = [(END, "ERROR boom")]
    def rng(p):
        if "|~" not in p["query"]:
            raise httpx.ConnectError("no")
        return httpx.Response(200, json=loki_body(errs))
    http({"/loki/api/v1/query": status(500), "/loki/api/v1/query_range": rng})
    out = A.fetch_logs(S, "checkoutservice", START, END, "local")
    assert len(out.records) == 1 and out.records[0].meta["matched"] == "match"


def test_a_search_for_specific_text_does_not_add_context(http):
    """Gemini's follow-up 'logs containing X' must return only lines containing X, never padding."""
    seen = []
    def rng(p):
        seen.append(p["query"])
        return httpx.Response(200, json=loki_body([]))
    http({"/loki/api/v1/query_range": rng})
    out = A.fetch_logs(S, "checkoutservice", START, END, "local", contains="deadline")
    assert out.records == [] and len(seen) == 1 and "|= " in seen[0]


def test_every_record_carries_a_stable_id_source_ref_and_the_service(http):
    http(route([(END, "ERROR x")], lines(3), 10))
    out = A.fetch_logs(S, "checkoutservice", START, END, "local")
    for r in out.records:
        assert r.service == "checkoutservice" and r.source_record_id.startswith("?@") or "@" in r.source_record_id
        assert "loki" in r.source_ref and r.query
