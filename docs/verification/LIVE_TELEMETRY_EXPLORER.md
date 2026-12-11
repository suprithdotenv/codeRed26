# Live Telemetry Explorer

A page inside TRACE (`/telemetry`, sidebar: Observe → Telemetry) that shows judges the real metrics, logs and traces TRACE collects from the running Online Boutique application. Every number, log line and span on it comes from a live query to Prometheus, Loki or Jaeger. There is no sample data anywhere in the page or the backend.

## What a judge sees

| Tab | Plain-English question | Source | What is on screen |
|---|---|---|---|
| **Metrics** | How is this service performing? | Prometheus | Nine live charts per service (request rate, error rate, latency p50 and p95, CPU, memory, pod restarts, available and unavailable replicas), each with its current value, timestamp, min/max and a "Show the query" disclosure; a bar chart comparing all 12 services for any one metric |
| **Logs** | What events and errors did it report? | Loki | Newest-first log records (time, severity badge, service), search, severity filter with counts, service filter, a log-volume-by-severity chart, expandable records with every Loki label and the original line |
| **Traces** | How did a request travel through the application? | Jaeger | Trace list (root service and operation, duration, span count, status, participating services), and for an opened trace a request journey (service → service) plus a waterfall with parent/child indentation, durations and errors, and per-span tags |

A header strip shows, for each source: whether it is answering and actually holding data, how many records it has in the window, how many of the 12 services it covers, and how old its latest record is. A note states that only 7 of 12 services are traced and why.

Controls: service selector, time range (5 min to 6 h), Live/Paused (polling 5 to 10 s, off when paused or when the browser tab is hidden). State is in the URL, so any view can be shared or bookmarked.

Cross-links: a log line links to that service's metrics and to traces around that moment; a span links to that service's logs in the span's own time window and to its metrics. If an experiment is running, a banner names it and jumps to the target service, and the affected service's charts shade the experiment's period.

## Architecture

```
Browser ──/api/v1/explorer/*──▶ FastAPI (routes_explorer.py) ──▶ telemetry/explorer.py ──▶ Prometheus / Loki / Jaeger
                                                                    (existing ReadOnlyHttp, existing settings URLs)
```

* **Reused, not duplicated:** `ReadOnlyHttp` (GET-only client), `Settings` source URLs, `config/telemetry.yaml` (traced and untraced services and the reason, quiet loggers), the topology service list. No new telemetry stack and no new collection.
* **Browser sees only TRACE.** The Prometheus, Loki and Jaeger URLs (which point at a read-only Kubernetes proxy) stay on the server. An e2e test asserts no response contains a source URL, `Bearer`, `kubectl` or a proxy path, and that the browser talks to no other host.
* **Endpoints** (all read-only, validated): `GET /api/v1/explorer/summary`, `/metrics?service=`, `/metrics/compare?metric=`, `/logs?service=&level=&q=&minutes=|start=&end=&limit=`, `/traces?service=&status=&min_ms=&minutes=|start=&end=`, `/traces/{trace_id}`.
* **Input safety:** service names must be in the declared topology; trace ids must be hex; log search text is length-limited, regex-escaped and rejected if it contains a backtick; levels are an allow-list; PromQL, LogQL and Jaeger parameters are fixed templates with validated values.
* **Windows** are clamped to each source's real retention (Prometheus 2 h, Loki 6 h, Jaeger newest 2000 traces in memory) and the page says when it shortened a window.

## Data-integrity rules (each has a test)

1. A value is a query result or `null`. A series with no samples is "missing", shown as "No samples in this window… not a value of zero". A genuine `0` stays `0`. `NaN` samples are dropped.
2. A source that fails is reported as `state: error` with its reason, in the tab card, a warning, and the panel. Nothing replaces it.
3. Services that cannot emit spans (`cartservice`, `shippingservice`, `adservice`, `redis-cart`, `loadgenerator`) show "Not instrumented" with the reason from `telemetry.yaml`, never zeros, and no span-metric query is even run for them.
4. Log severity is Loki's `detected_level`. A line that declares no level (for example cartservice, redis) is badged "NO LEVEL"; severity is never guessed.
5. Trace parent/child links are the references Jaeger stored. A span whose parent is not in the trace is flagged "orphan"; a span with no reference at all is labelled "no parent". Neither is attached to anything. The request journey draws only calls that exist as a parent → child pair across two services.
6. Trace status comes only from error tags (`error`, `otel.status_code`, HTTP ≥ 500, gRPC status ≠ OK).
7. "A source is healthy" means it answers **and** returns application data in the window. A running collector is never presented as proof of telemetry.
8. Counts that Jaeger cannot provide are shown capped ("100+") and say so.

## How to demonstrate it (8 steps)

1. Start the demo (`scripts/demo_up.sh`), open the storefront at http://127.0.0.1:8081 and TRACE at http://127.0.0.1:3000/telemetry.
2. In the storefront, browse products, add items to the cart and check out (card number digits only, for example `4432801561520454`). The load generator also keeps traffic flowing.
3. **Metrics:** pick Frontend; show request rate and latency moving; click "Compare services" bars; open "Show the query" to show the real PromQL.
4. **Logs:** open the Logs tab; search `PlaceOrder`; click a record to show its labels and original line; show the severity counts and that cartservice lines say "NO LEVEL".
5. **Traces:** open the Traces tab with "frontend"; open the largest trace; point at the request journey (Frontend → Checkout → …) and the waterfall; note the "no recorded link" message for services that do not propagate context.
6. Go to **Experiments** and inject a bounded fault, for example `config_failure` on `checkoutservice` for 120 s.
7. Return to **Telemetry**: the banner names the experiment; Metrics shows the error rate rising with the experiment shaded; Logs filtered to ERROR shows frontend `request error` lines; Traces filtered to Errors shows failing traces with the failing spans in red.
8. Explain that TRACE's detector reads these same three signals; open the incident it created (INC-0xx) from the Incidents page, where the evidence cites metric, log and trace records.

## Verification performed

Real-stack checks (local kind cluster, namespace `online-boutique`):

* Direct queries against the real sources and the explorer agree: 5 of 5 Prometheus scrape targets up; 12 services with metrics; 11 with logs (productcatalogservice writes none, a documented quiet logger); 7 with traces.
* Metrics: nine panels return real values for `frontend`; the replica panel equals the Kubernetes workloads endpoint (an independent read of the cluster); cartservice's span panels say "Not instrumented".
* Logs: records, labels, namespace, newest-first order, severity filter (INFO only returns INFO), search, an honest empty state.
* Traces: the waterfall's span count equals the API's, every journey edge corresponds to a real parent-child pair, detached spans are reported.
* **Live fault (EXP-009, `config_failure` on checkoutservice, 120 s):** while it ran, the explorer showed checkout error rate 0 % → 100 %, error log lines 0 → 12, error traces 0 → 11, request rate falling; the detector opened INC-015; after rollback `PAYMENT_SERVICE_ADDR` was restored, recovery was verified and no experiment remained active.

Automated tests, run after the last application-code change: see the final report below.

## Limits and what remains unverified

* Jaeger holds only the newest 2000 traces in memory and cannot count; trace totals are therefore capped ("100+") and the status filter is applied to the newest 100 traces searched.
* Traces cannot show the Checkout → Payment hop in checkout traces: paymentservice and currencyservice (Node.js) emit spans but do not link them to their caller. TRACE shows this honestly (detached roots, a notice) instead of drawing an inferred link. Frontend → Checkout, Frontend → ProductCatalog and Recommendation → ProductCatalog are recorded and drawn.
* cartservice, shippingservice and adservice have no tracing code in Online Boutique v0.10.7; redis-cart and loadgenerator are not instrumented. The page says so.
* Health-check probe traces (`grpc.health.v1.Health/Check`) are real but not customer requests; they are hidden by default and the toggle says how many were hidden.
* The dark theme is the existing dark scope the Investigations page uses. The rest of TRACE stays light.
* Not tested: a Loki or Jaeger outage on the real stack (that would mean stopping shared infrastructure). Those states are covered by tests that feed fixed responses (labelled "isolated" in the spec) and by backend tests with mocked HTTP; they prove the page's handling, not the integrations.
* Log search runs over the raw line, so a match can sit in a JSON field that the one-line message does not show; the original line is in the expanded record.
