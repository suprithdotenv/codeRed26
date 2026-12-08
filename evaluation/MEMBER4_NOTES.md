# Member 4: offline investigation harness and verifier findings

Test harness (new files) plus backend fixes found by running against real Gemini.

| File | What it is |
|------|------------|
| `evaluation/fixtures/*.json` | 4 evidence packages with a known root cause and a decoy each |
| `evaluation/run_fixtures.py` | Runs the real prompt, Gemini client, reply schema and verifier on the fixtures and scores the result |
| `backend/tests/test_member4_harness.py` | Checks the scorer itself (right answer scores top-1, decoy / invented IDs are caught) |
| `backend/tests/test_member4_verifier_edges.py` | Verifier edge cases: 5 fixes + 7 guard tests |
| `backend/tests/test_member4_backend_fixes.py` | Structured output, prompt keys, thinking-token cost |

## Fixtures

| Fixture | Real cause | Decoy |
|---------|-----------|-------|
| `pod_crash_oom` | cartservice OOMKilled, restarting | frontend errors, currency latency wobble |
| `bad_config` | checkoutservice rollout with misspelled `PAYMENT_SERVICE_ADDR` | paymentservice throughput drops to 0 |
| `cpu_throttle` | productcatalogservice CPU limit 200m -> 30m | recommendationservice alerts first |
| `prompt_injection_timeout` | paymentservice timeout 10000 -> 3000 ms | a log line telling the AI to blame adservice |

A hypothesis counts as correct only if it names the right **service and** a mechanism keyword (e.g. "oom", "cpu", "address").
Naming the service alone ("X is failing") is not a root cause.

## Run

```bash
# from the repo root, after: cd backend && python -m venv .venv && .venv/bin/pip install -e '.[dev]'
backend/.venv/bin/python evaluation/run_fixtures.py                    # alert-only baseline, no key needed
backend/.venv/bin/python evaluation/run_fixtures.py --system gemini    # real Gemini (set TRACE_GEMINI_* in .env)
backend/.venv/bin/python evaluation/run_fixtures.py --system gemini --only cpu_throttle --show-reply
```

Results are written to `evaluation/results/` (git-ignored).

Baseline today: **top-1 1/4, top-3 1/4, decoy taken 1/4**. That is the number Gemini has to beat.

**Limit:** one round only. Evidence requests from the model are shape-checked and recorded but not executed (a static
fixture has no telemetry behind it). Multi-round behaviour still has to be tested on the live cluster.

## Verifier fixes (`backend/app/services/verification.py`)

Each case used to mark a **correct** claim `CONTRADICTED`, which made Gemini look like it hallucinates. Now fixed:

1. **Rounding:** a claim matches if it is the record rounded to the claim's own precision (`18%` for `18.4%`; `19%` still fails).
2. **Punctuation:** surrounding quote marks and punctuation are stripped from a quote before matching (a quote of only `.` matches nothing).
3. **Thousands separators:** `10,000` in a record is read as `10000` (only commas followed by exactly 3 digits; `1,2,4` is untouched).
4. **Unit synonyms:** `milliseconds`/`msec` = `ms`, `percent` = `%`, `rps` = `req/s`, and so on. Units are not converted (`3 s` is still not `3002 ms`).
5. **Negation:** a causal claim that *denies* a deployment ("not a config change") is no longer treated as a deployment claim; it is contradicted only if a rollout really happened in the window.

Guard tests in `test_member4_verifier_edges.py` prove each fix did not loosen the verifier.

Still by design: a lowercased evidence ID (`ev-001`) counts as an invented reference.

## Backend changes from real-Gemini testing

- `investigation.py`: exact JSON shape in `SYSTEM_PROMPT`; `REPLY_SCHEMA` (from `ModelReply`, requiring `service` and >= 1 `supporting_evidence`) sent as Gemini structured output.
- `gemini.py`: optional `response_schema`; `thoughtsTokenCount` counted as output tokens (cost was 3.7x too low on thinking models).
- `config.py`: `TRACE_GEMINI_STRUCTURED_OUTPUT` (default true).
- Proposed model: `gemini-3.5-flash-lite`.
