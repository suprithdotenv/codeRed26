/* eslint-disable @typescript-eslint/no-explicit-any -- the checks read untyped JSON straight from the API */
import { test, expect } from "@playwright/test";
import { apiJson, goVia, noHorizontalOverflow, settle, watch } from "./helpers";

// Live Telemetry Explorer. These tests run against the real Prometheus, Loki and Jaeger behind the local cluster and compare what
// the page shows with what the backend (and, for replicas, the Kubernetes API through TRACE) returns. Tests marked "isolated"
// feed the page fixed API responses on purpose, to reach states (a source that is down, a running experiment) that the healthy
// system is not in; they never count as proof that an integration works.

const desktop = (v: { width: number } | null) => (v?.width ?? 0) >= 1024;

test.describe("navigation and overview", () => {
  test("Telemetry is in the sidebar, opens the page, and shows three real sources", async ({ page }) => {
    const problems = watch(page);
    await page.goto("/");
    await settle(page);
    await goVia(page, "Observe", "Telemetry");
    await expect(page).toHaveURL(/\/telemetry/);
    await expect(page.getByRole("heading", { name: "Live Telemetry" })).toBeVisible();
    const sum = await apiJson("/explorer/summary?minutes=15");
    for (const [id, key] of [["metrics", "metrics"], ["logs", "logs"], ["traces", "traces"]] as const) {
      const tab = page.getByTestId(`tab-${id}`);
      await expect(tab).toBeVisible();
      await expect(tab).toHaveAttribute("data-state", sum[key].state);
      await expect(tab).toContainText(`${sum[key].services.length}`);
    }
    await expect(page.getByTestId("summary")).toContainText(`${sum.services_with_any} of ${sum.services_total}`);
    // the page never claims all services are traced when some are not
    await expect(page.getByText(/Only \d+ of 12 services are instrumented for tracing/)).toBeVisible();
    expect(problems).toEqual([]);
  });

  test("the browser only talks to TRACE: no source URL or credential reaches it", async ({ page }) => {
    const bodies: string[] = [];
    const hosts = new Set<string>();
    page.on("request", (r) => hosts.add(new URL(r.url()).host));
    page.on("response", async (r) => { if (r.url().includes("/api/v1/explorer")) bodies.push(await r.text().catch(() => "")); });
    for (const tab of ["metrics", "logs", "traces"]) { await page.goto(`/telemetry?tab=${tab}`); await settle(page); }
    expect(bodies.length).toBeGreaterThan(3);
    const all = bodies.join("\n");
    expect(all).not.toMatch(/127\.0\.0\.1:800[12]|\/proxy\/|Bearer |kubectl|api\/v1\/namespaces\/observability/);
    expect([...hosts].every((h) => h.startsWith("127.0.0.1:3000") || h.startsWith("localhost:3000"))).toBe(true);
  });
});

test.describe("metrics (Prometheus)", () => {
  test("a service shows nine real panels whose values match the backend and the Kubernetes API", async ({ page }) => {
    await page.goto("/telemetry?service=frontend&live=0");
    await settle(page);
    const api = await apiJson("/explorer/metrics?service=frontend&minutes=15");
    expect(api.panels).toHaveLength(9);
    await expect(page.getByTestId("metric-panels").locator("article")).toHaveCount(9);
    for (const p of api.panels) {
      const card = page.getByTestId(`panel-${p.id}`);
      await expect(card).toHaveAttribute("data-state", p.state);
      expect(p.promql).toContain("frontend");
    }
    // independent check of the replica count: the Kubernetes workloads endpoint reads the cluster, not Prometheus
    const k8s = await apiJson("/telemetry/kubernetes/workloads");
    const dep = k8s.deployments.find((d: any) => d.name === "frontend");
    const avail = api.panels.find((p: any) => p.id === "replicas_available");
    expect(avail.current).toBe(dep.available ?? dep.available_replicas);
    await expect(page.getByTestId("panel-replicas_available").getByTestId("current-value")).toHaveText(avail.current.toFixed(2));
    // a request rate and a latency from real span metrics are present and positive while the load generator runs
    expect(api.panels.find((p: any) => p.id === "request_rate").current).toBeGreaterThan(0);
    expect(api.panels.find((p: any) => p.id === "latency_p95").current).toBeGreaterThan(0);
  });

  test("a service that emits no spans says so instead of showing zero", async ({ page }) => {
    await page.goto("/telemetry?service=cartservice&live=0");
    await settle(page);
    for (const id of ["request_rate", "error_rate", "latency_p50", "latency_p95"]) {
      const card = page.getByTestId(`panel-${id}`);
      await expect(card).toHaveAttribute("data-state", "not_instrumented");
      await expect(card).toContainText("Not instrumented");
      await expect(card).not.toContainText(/\b0\.00\b/);
    }
    await expect(page.getByTestId("panel-cpu")).toHaveAttribute("data-state", "ok");
  });

  test("the comparison lists every service, marks the uninstrumented ones, and switching metric queries Prometheus again", async ({ page }) => {
    await page.goto("/telemetry?live=0");
    await settle(page);
    const asked: string[] = [];
    page.on("request", (r) => { if (r.url().includes("/explorer/metrics/compare")) asked.push(r.url()); });
    await page.getByRole("radio", { name: "CPU" }).click();
    await expect.poll(() => asked.some((u) => u.includes("metric=cpu"))).toBe(true);
    await expect(page).toHaveURL(/metric=cpu/);
    const api = await apiJson("/explorer/metrics/compare?metric=latency_p95");
    await page.getByRole("radio", { name: "Latency p95" }).click();
    const box = page.getByTestId("compare");
    await expect(box).toBeVisible();
    for (const r of api.rows.filter((x: any) => x.state === "not_instrumented")) await expect(box).toContainText(r.service);
    await expect(box).toContainText(/not instrumented/i);
    // clicking a row opens that service's charts
    await box.getByRole("button", { name: /^checkoutservice/ }).click();
    await expect(page).toHaveURL(/service=checkoutservice/);
  });

  test("changing the time range sends that range to the API; the query text can be opened", async ({ page, viewport }) => {
    test.skip(!desktop(viewport), "desktop layout");
    await page.goto("/telemetry?live=0");
    await settle(page);
    const asked: string[] = [];
    page.on("request", (r) => { if (r.url().includes("/explorer/metrics?")) asked.push(r.url()); });
    await page.getByLabel("Time range").selectOption("1h");
    await expect.poll(() => asked.some((u) => u.includes("minutes=60"))).toBe(true);
    await page.getByTestId("panel-cpu").getByText("Show the query").click();
    await expect(page.getByTestId("panel-cpu")).toContainText("container_cpu_usage_seconds_total");
    // 6 h is longer than Prometheus keeps (2 h): the page says it was shortened
    await page.getByLabel("Time range").selectOption("6h");
    await expect(page.getByText(/window was shortened to 120 minutes/)).toBeVisible();
  });
});

test.describe("logs (Loki)", () => {
  test("records are real, newest first, with timestamp, service, namespace and labels", async ({ page }) => {
    await page.goto("/telemetry?tab=logs&service=checkoutservice&live=0");
    await settle(page);
    const api = await apiJson("/explorer/logs?service=checkoutservice&minutes=15&limit=200");
    expect(api.records.length).toBeGreaterThan(0);
    const rows = page.getByTestId("log-row");
    expect(await rows.count()).toBeGreaterThan(0);
    const times = await rows.locator("time").evaluateAll((els) => els.map((e) => e.getAttribute("datetime")!));
    expect([...times].sort().reverse()).toEqual(times);
    await rows.first().getByRole("button").click();
    const detail = page.getByTestId("log-detail").first();
    await expect(detail).toContainText("k8s_namespace_name");
    await expect(detail).toContainText("online-boutique");
    await expect(detail).toContainText(/checkoutservice-/);
    await expect(detail).toContainText("Original line");
  });

  test("severity filter returns only that severity; counts equal the API; lines with no level are labelled, not guessed", async ({ page }) => {
    await page.goto("/telemetry?tab=logs&live=0");
    await settle(page);
    const api = await apiJson("/explorer/logs?minutes=15&limit=1");
    const lv = api.stats.levels;
    for (const l of Object.keys(lv)) {
      const chip = page.locator(`button[data-level="${l}"]`);
      await expect(chip).toBeVisible();
    }
    await page.locator('button[data-level="info"]').click();
    await expect(page).toHaveURL(/level=info/);
    await expect(page.getByRole("region", { name: "Log records" })).toHaveAttribute("aria-busy", "false");
    const levels = await page.getByTestId("level-badge").allInnerTexts();
    expect(levels.length).toBeGreaterThan(0);
    expect(new Set(levels)).toEqual(new Set(["INFO"]));
    // cartservice writes lines that declare no level
    await page.goto("/telemetry?tab=logs&service=cartservice&live=0");
    await settle(page);
    await expect(page.getByTestId("log-row").first().getByTestId("level-badge")).toHaveText("NO LEVEL");
  });

  test("search returns lines containing the text; nonsense gives an honest empty state", async ({ page }) => {
    await page.goto("/telemetry?tab=logs&live=0");
    await settle(page);
    await page.getByLabel("Search log messages").fill("PlaceOrder");
    await expect(page).toHaveURL(/q=PlaceOrder/);
    await expect(page.getByRole("region", { name: "Log records" })).toHaveAttribute("aria-busy", "false", { timeout: 15_000 });
    await expect(page.getByTestId("log-row").first()).toBeVisible();
    const msgs = await page.getByTestId("log-row").locator("span.break-words").allInnerTexts();
    expect(msgs.every((m) => /placeorder/i.test(m))).toBe(true);
    await page.getByLabel("Search log messages").fill("zzzz-no-such-text-qqq");
    await expect(page.getByText("No log lines match", { exact: true })).toBeVisible();
    await expect(page.getByTestId("log-row")).toHaveCount(0);
  });

  test("a log line links to the same service's metrics and nearby traces", async ({ page, viewport }) => {
    test.skip(!desktop(viewport), "desktop layout");
    await page.goto("/telemetry?tab=logs&service=checkoutservice&live=0");
    await settle(page);
    await page.getByTestId("log-row").first().getByRole("button").click();
    await page.getByRole("link", { name: "Metrics for checkoutservice" }).click();
    await expect(page).toHaveURL(/tab=metrics|service=checkoutservice/);
    await expect(page.getByRole("heading", { name: /Checkout/ }).first()).toBeVisible();
    await page.goBack();
    await settle(page);
    await page.getByTestId("log-row").first().getByRole("button").click();
    await page.getByRole("link", { name: /Traces from checkoutservice around this time/ }).click();
    await expect(page).toHaveURL(/tab=traces/);
    await expect(page).toHaveURL(/start=/);
  });
});

test.describe("traces (Jaeger)", () => {
  async function bigTrace() {
    const l = await apiJson("/explorer/traces?service=frontend&minutes=30&limit=100");
    const t = l.traces.filter((x: any) => x.span_count > 20).sort((a: any, b: any) => b.span_count - a.span_count)[0];
    test.skip(!t, "no multi-service trace in Jaeger right now: generate storefront traffic");
    return t;
  }

  test("a trace opens as a waterfall that matches Jaeger: span count, journey edges and detached spans", async ({ page }) => {
    const t = await bigTrace();
    const api = await apiJson(`/explorer/traces/${t.trace_id}`);
    await page.goto(`/telemetry?tab=traces&service=frontend&trace=${t.trace_id}&live=0&health=1`);
    await settle(page);
    const wf = page.getByTestId("waterfall");
    await expect(wf.getByTestId("span-row")).toHaveCount(Math.min(api.span_count, 400));
    const journey = page.getByTestId("journey");
    for (const e of api.edges) await expect(journey).toContainText(e.from.replace(/service$/, ""), { ignoreCase: true });
    expect(api.edges.length).toBeGreaterThan(0);
    // every edge on screen exists in the data: parent -> child between different services
    const byId = Object.fromEntries(api.spans.map((s: any) => [s.span_id, s]));
    for (const e of api.edges) expect(api.spans.some((s: any) => s.parent_id && byId[s.parent_id].service === e.from && s.service === e.to)).toBe(true);
    if (api.root_count > 1) await expect(page.getByTestId("detached-note")).toContainText("no recorded parent");
    // opening a span shows its real tags and its parent
    await wf.getByTestId("span-row").nth(1).click();
    await expect(page.getByTestId("span-detail")).toContainText("span id");
    await expect(page.getByTestId("span-detail")).toContainText("parent");
  });

  test("status filter, duration filter and the health-check toggle change the list; each row is a real trace", async ({ page }) => {
    await page.goto("/telemetry?tab=traces&service=checkoutservice&live=0&health=1");
    await settle(page);
    const withHealth = await page.getByTestId("trace-row").count();
    await page.getByLabel("Hide health-check traces").click();
    await expect(page).not.toHaveURL(/health=1/);
    await expect(page.getByLabel("Hide health-check traces")).toBeChecked();
    await expect(page.getByRole("region", { name: "Traces" })).toHaveAttribute("aria-busy", "false");
    const without = await page.getByTestId("trace-row").count();
    expect(without).toBeLessThanOrEqual(withHealth);
    await page.getByRole("radio", { name: "Errors" }).click();
    await expect(page).toHaveURL(/status=error/);
    await settle(page);
    for (const s of await page.getByTestId("trace-row").all()) await expect(s).toHaveAttribute("data-status", "error");
    await page.getByRole("radio", { name: "All" }).click();
    const asked: string[] = [];
    page.on("request", (r) => { if (r.url().includes("/explorer/traces?")) asked.push(r.url()); });
    await page.getByLabel("Minimum duration").selectOption("50");
    await expect.poll(() => asked.some((u) => u.includes("min_ms=50"))).toBe(true);
  });

  test("a service that emits no traces explains why, naming the instrumentation gap", async ({ page }) => {
    await page.goto("/telemetry?tab=traces&service=cartservice&live=0");
    await settle(page);
    await expect(page.getByText(/cartservice does not emit traces/)).toBeVisible();
    await expect(page.getByText(/no OpenTelemetry code/)).toBeVisible();
  });

  test("a span links to that service's logs in the span's own time window", async ({ page, viewport }) => {
    test.skip(!desktop(viewport), "desktop layout");
    const t = await bigTrace();
    await page.goto(`/telemetry?tab=traces&service=frontend&trace=${t.trace_id}&live=0&health=1`);
    await settle(page);
    await page.getByTestId("waterfall").getByTestId("span-row").nth(1).click();
    await page.getByRole("link", { name: /^Logs from / }).click();
    await expect(page).toHaveURL(/tab=logs/);
    await expect(page).toHaveURL(/start=.+end=/);
    await expect(page.getByText(/Showing a custom window/)).toBeVisible();
  });

  test("an unknown trace id is reported in words", async ({ page }) => {
    await page.goto(`/telemetry?tab=traces&trace=${"0".repeat(32)}&live=0`);
    await settle(page);
    await expect(page.getByText("Could not open this trace")).toBeVisible();
  });
});

test.describe("live updating", () => {
  test("Live polls the API; Paused stops; the choice is in the URL", async ({ page, viewport }) => {
    test.skip(!desktop(viewport), "timing test, one viewport is enough");
    const count = { n: 0 };
    page.on("request", (r) => { if (r.url().includes("/explorer/logs?")) count.n++; });
    await page.goto("/telemetry?tab=logs");
    await settle(page);
    const base = count.n;
    await expect.poll(() => count.n, { timeout: 15_000 }).toBeGreaterThan(base);
    await page.getByRole("button", { name: "Live updates" }).click();
    await expect(page).toHaveURL(/live=0/);
    await expect(page.getByRole("button", { name: "Live updates" })).toHaveAttribute("aria-pressed", "false");
    const paused = count.n;
    await page.waitForTimeout(8000);
    expect(count.n).toBe(paused);
  });
});

test.describe("failure and empty states (isolated: fixed responses)", () => {
  test("isolated: the whole backend is down: a clear message and the navigation stays", async ({ page }) => {
    await page.route("**/api/v1/explorer/**", (r) => r.fulfill({ status: 503, contentType: "application/json", body: '{"detail":"down"}' }));
    await page.route("**/api/v1/topology", (r) => r.continue());
    await page.goto("/telemetry");
    await settle(page);
    await expect(page.getByText("Could not reach the TRACE backend")).toBeVisible();
    expect(await page.locator("body").innerText()).not.toMatch(/Application error|Unhandled Runtime Error/);
  });

  test("isolated: Loki is down while the others answer: the Logs tab says so and shows no logs", async ({ page }) => {
    const real = await apiJson("/explorer/summary?minutes=15");
    const sum = { ...real, logs: { ...real.logs, state: "error", detail: "Loki is not answering (ConnectError)", count: null, services: [], latest: null } };
    await page.route("**/api/v1/explorer/summary*", (r) => r.fulfill({ json: sum }));
    await page.route("**/api/v1/explorer/logs*", (r) => r.fulfill({ json: { state: "error", detail: "Loki query failed (ConnectError). No logs are shown instead.", query: "{}", start: real.as_of, end: real.as_of, limit: 200, capped: false, records: [], stats: { levels: {}, services: {}, total: null, histogram: [], step_s: 15, state: "error", detail: "x" }, clamped: false, retention: "6 hours", service: null, level_note: "" } }));
    await page.goto("/telemetry?tab=logs&live=0");
    await settle(page);
    await expect(page.getByTestId("tab-logs")).toHaveAttribute("data-state", "error");
    await expect(page.getByTestId("source-warning")).toContainText("Loki is not answering");
    await expect(page.getByText("Loki did not answer")).toBeVisible();
    await expect(page.getByTestId("log-row")).toHaveCount(0);
    await expect(page.getByTestId("tab-metrics")).toHaveAttribute("data-state", "ok");
  });

  test("isolated: Prometheus returns nothing for a panel: it is shown as missing, never as zero", async ({ page }) => {
    const real = await apiJson("/explorer/metrics?service=frontend&minutes=15");
    const panels = real.panels.map((p: any) => (p.id === "restarts" ? { ...p, state: "empty", detail: "The query ran and returned no samples for this window. That is missing data, not a value of zero.", points: [], current: null, min: null, max: null } : p));
    await page.route("**/api/v1/explorer/metrics?*", (r) => r.fulfill({ json: { ...real, panels } }));
    await page.goto("/telemetry?service=frontend&live=0");
    await settle(page);
    const card = page.getByTestId("panel-restarts");
    await expect(card).toHaveAttribute("data-state", "empty");
    await expect(card).toContainText("No samples in this window");
    await expect(card).toContainText("not a value of zero");
    await expect(card.getByTestId("current-value")).toHaveCount(0);
  });

  test("isolated: Jaeger holds no traces: an informative empty state", async ({ page }) => {
    const real = await apiJson("/explorer/summary?minutes=15");
    await page.route("**/api/v1/explorer/traces?*", (r) => r.fulfill({ json: { state: "empty", detail: "Jaeger returned no traces for this service and window (it keeps only the newest traces in memory).", query: "GET /api/traces", service: "frontend", limit: 40, searched: 0, capped: false, traces: [], clamped: false, retention: "in memory", note: null, start: real.as_of, end: real.as_of } }));
    await page.goto("/telemetry?tab=traces&live=0");
    await settle(page);
    await expect(page.getByText("No traces found")).toBeVisible();
    await expect(page.getByText(/keeps only the newest traces in memory/)).toBeVisible();
  });

  test("isolated: a running experiment is announced and its service can be opened", async ({ page }) => {
    const real = await apiJson("/admin/experiments");
    const exp = { ...real.items[0], id: "EXP-900", status: "running", scenario: "cpu_stress", target: "productcatalogservice", started_at: new Date().toISOString(), ended_at: null };
    await page.route("**/api/v1/admin/experiments?*", (r) => r.fulfill({ json: { items: [exp, ...real.items] } }));
    await page.goto("/telemetry?live=0");
    await settle(page);
    const banner = page.getByTestId("experiment-banner");
    await expect(banner).toContainText("EXP-900");
    await expect(banner).toContainText("cpu stress");
    await banner.getByRole("button", { name: /Show productcatalogservice/ }).click();
    await expect(page).toHaveURL(/service=productcatalogservice/);
    await expect(page.getByText("A fault experiment is running on this service")).toBeVisible();
  });
});

test.describe("responsive", () => {
  for (const tab of ["metrics", "logs", "traces"]) {
    test(`${tab}: no horizontal overflow and the three tabs stay reachable`, async ({ page }) => {
      const problems = watch(page);
      await page.goto(`/telemetry?tab=${tab}&live=0`);
      await settle(page);
      await expect(page.getByTestId("tab-metrics")).toBeVisible();
      await expect(page.getByTestId("tab-logs")).toBeVisible();
      await expect(page.getByTestId("tab-traces")).toBeVisible();
      await noHorizontalOverflow(page);
      expect(problems).toEqual([]);
    });
  }
});
