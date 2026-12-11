/* eslint-disable @typescript-eslint/no-explicit-any -- the checks read untyped JSON straight from the API */
import { test, expect } from "@playwright/test";
import { apiJson, settle, watch } from "./helpers";

// Functional regression tests from the complete frontend audit. They click real controls against the real stack and never start a
// fault. The two tests marked "isolated" feed the page fixed API responses on purpose, to reach states (a live incident) that the
// running system may not be in at test time; everything else reads live backend data.

const OPEN = ["open", "investigating", "awaiting_review"];
const desktopOnly = (viewport: { width: number } | null) => (viewport?.width ?? 0) >= 1024;

test.describe("incident activity: live vs quiet", () => {
  test("Overview, bell and tiles agree with the API (no incident is ever auto-closed)", async ({ page }) => {
    const problems = watch(page);
    await page.goto("/");
    await settle(page);
    const ov = await apiJson("/overview");
    const items = (await apiJson("/incidents")).items.filter((i: any) => OPEN.includes(i.status));
    const live = items.filter((i: any) => i.activity === "live").length;
    expect(ov.incidents.active).toBe(items.length);
    expect(ov.incidents.live + ov.incidents.quiet).toBe(ov.incidents.active);
    await expect(page.getByRole("link", { name: new RegExp(`Incidents: ${live} live, ${items.length - live} quiet`) })).toBeVisible();
    await expect(page.getByText(new RegExp(`${live} alerting now · ${items.length - live} quiet`)).first()).toBeVisible();
    // The headline may only say "failing" while something is actually alerting.
    const h2 = await page.locator("h2").first().innerText();
    if (live === 0) expect(h2).not.toMatch(/is failing/);
    expect(problems).toEqual([]);
  });

  test("isolated: a quiet incident on a healthy system is not reported as a failure", async ({ page }) => {
    const topo = await apiJson("/topology");
    topo.nodes = topo.nodes.map((n: any) => ({ ...n, health: "healthy", is_suspected_origin: false, is_downstream_affected: false }));
    const detail = (await apiJson("/incidents")).items[0];
    const quiet = { ...detail, id: "INC-900", status: "open", activity: "quiet", service: "frontend", severity: "critical", title: "Frontend service failure" };
    const full = { ...quiet, alerts: [], downstream_affected: [], ai_investigation: "not_started", basic_summary: "x" };
    await page.route("**/api/v1/topology", (r) => r.fulfill({ json: topo }));
    await page.route(/\/api\/v1\/incidents(\?.*)?$/, (r) => r.fulfill({ json: { items: [quiet], total: 1, raw_alerts: 1 } }));
    await page.route("**/api/v1/incidents/INC-900", (r) => r.fulfill({ json: full }));
    await page.goto("/");
    await settle(page);
    // The Overview no longer has a headline; the same facts are in the health tile and the incident card.
    const kpis = page.getByRole("region", { name: "Key figures" });
    await expect(kpis).toContainText("System health");
    await expect(kpis).toContainText("Healthy");
    await expect(kpis).toContainText("0 alerting now · 1 quiet");
    await expect(page.getByTestId("main-incident")).toContainText("Quiet");
    await expect(page.getByTestId("main-incident")).not.toContainText("Live");
    await expect(page.getByRole("link", { name: "Incidents: 0 live, 1 quiet" })).toBeVisible();
  });

  test("isolated: a live incident is reported as failing", async ({ page }) => {
    const topo = await apiJson("/topology");
    topo.nodes = topo.nodes.map((n: any) => ({ ...n, health: n.id === "frontend" ? "failing" : "healthy", is_suspected_origin: false, is_downstream_affected: false }));
    const base = (await apiJson("/incidents")).items[0];
    const live = { ...base, id: "INC-901", status: "open", activity: "live", service: "frontend", severity: "critical", title: "Frontend service failure", related_services: [] };
    const full = { ...live, alerts: [], downstream_affected: [], ai_investigation: "not_started", basic_summary: "x" };
    await page.route("**/api/v1/topology", (r) => r.fulfill({ json: topo }));
    await page.route(/\/api\/v1\/incidents(\?.*)?$/, (r) => r.fulfill({ json: { items: [live], total: 1, raw_alerts: 1 } }));
    await page.route("**/api/v1/incidents/INC-901", (r) => r.fulfill({ json: full }));
    await page.goto("/");
    await settle(page);
    const kpis = page.getByRole("region", { name: "Key figures" });
    await expect(kpis).toContainText("1 needs attention");
    await expect(kpis).toContainText("1 alerting now · 0 quiet");
    await expect(page.getByTestId("main-incident")).toContainText("Live");
    await expect(page.getByTestId("main-incident")).not.toContainText("Quiet");
    await expect(page.getByRole("link", { name: "Incidents: 1 live, 0 quiet" })).toBeVisible();
  });

  test("Incidents list: the Activity filter goes to the API and every open row carries a Live or Quiet tag", async ({ page }) => {
    await page.goto("/incidents");
    await settle(page);
    const requests: string[] = [];
    page.on("request", (r) => { if (r.url().includes("/api/v1/incidents?") && r.url().includes("activity=")) requests.push(r.url()); });
    await page.getByLabel("Activity", { exact: true }).selectOption("quiet");
    await expect(page).toHaveURL(/activity=quiet/);
    await settle(page);
    expect(requests.some((u) => u.includes("activity=quiet"))).toBe(true);
    const api = await apiJson("/incidents?activity=quiet");
    const shown = await page.locator("table.tbl tbody tr:visible, ul.divide-y > li:visible").count();
    expect(shown).toBe(Math.min(api.items.length, 15));
    await page.getByLabel("Activity", { exact: true }).selectOption("live");
    await settle(page);
    const live = await apiJson("/incidents?activity=live");
    for (const i of live.items) expect(i.activity).toBe("live");
  });
});

test.describe("navigation and global controls", () => {
  test("search palette opens with Ctrl+K and /, finds a service and an incident, Enter navigates, Escape closes", async ({ page, viewport }) => {
    test.skip(!desktopOnly(viewport), "keyboard shortcuts are for desktop");
    for (const key of ["Control+k", "/"]) {
      await page.goto("/services");
      await settle(page);
      await page.keyboard.press(key);
      const input = page.getByRole("dialog").locator("input").first();
      await expect(input).toBeVisible();
      await page.keyboard.type("checkout");
      await expect(page.getByRole("dialog").getByText(/Checkout/).first()).toBeVisible();
      await page.keyboard.press("Enter");
      await expect(page).toHaveURL(/\/(services|incidents)\//);
    }
    await page.goto("/services");
    await settle(page);
    await page.keyboard.press("Control+k");
    await expect(page.getByRole("dialog").locator("input").first()).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
  });

  test("the service page's back link says Overview (the page is not called Command Center any more)", async ({ page }) => {
    await page.goto("/services/checkoutservice");
    await settle(page);
    await expect(page.getByRole("link", { name: /Back to Overview/ })).toBeVisible();
    await expect(page.locator("main")).not.toContainText("Command Center");
  });
});

test.describe("incident detail controls", () => {
  test("all four tabs switch and keep the URL in step; Copy puts the exact evidence ID on the clipboard", async ({ page, context, browserName }) => {
    test.skip(browserName !== "chromium", "clipboard permission API");
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    const all = (await apiJson("/incidents")).items;
    const withEvidence = all.find((i: any) => i.id === "INC-005") ?? all[0];
    await page.goto(`/incidents/${withEvidence.id}`);
    await settle(page);
    for (const [name, key] of [["Timeline", "timeline"], ["Evidence", "evidence"], ["Response", "response"], ["Details", "summary"]] as const) {
      await page.getByRole("tab", { name: new RegExp(`^${name}`) }).click();
      await expect(page).toHaveURL(new RegExp(`tab=${key}`));
      await expect(page.getByRole("tab", { name: new RegExp(`^${name}`) })).toHaveAttribute("aria-selected", "true");
    }
    await page.getByRole("tab", { name: /^Evidence/ }).click();
    await settle(page);
    const copy = page.getByTestId("copy-id").first();
    if (await copy.count()) {
      await copy.click();
      const text = await page.evaluate(() => navigator.clipboard.readText());
      expect(text).toMatch(/^EV-\d+$/);
      await expect(copy).toHaveAttribute("aria-label", `Copied ${text}`);
    }
    await page.getByLabel("Search evidence").fill("zzzz-no-such-evidence");
    await expect(page.getByText(/match the current filters/i).first()).toBeVisible();
  });

  test("Refresh evidence sends exactly one POST and the page stays usable", async ({ page }) => {
    await page.goto("/incidents/INC-005?tab=evidence");
    await settle(page);
    const posts: string[] = [];
    page.on("request", (r) => { if (r.method() === "POST") posts.push(new URL(r.url()).pathname); });
    await page.getByTestId("refresh-evidence").click();
    await page.waitForResponse((r) => r.url().includes("/evidence/refresh"));
    expect(posts).toEqual(["/api/v1/incidents/INC-005/evidence/refresh"]);
    await expect(page.getByTestId("refresh-evidence")).toBeEnabled();
  });

  test("Response tab: Approve is unavailable until a diagnosis decision exists, and Correct needs a cause", async ({ page }) => {
    const all = (await apiJson("/incidents")).items.filter((i: any) => OPEN.includes(i.status) && !i.engineer_decision);
    test.skip(!all.length, "every open incident already has a decision");
    await page.goto(`/incidents/${all[0].id}?tab=response`);
    await settle(page);
    await expect(page.getByRole("button", { name: "Approve" })).toHaveCount(0);
    await page.getByRole("button", { name: "Correct it" }).click();
    await expect(page.getByRole("button", { name: /Submit corre/ })).toBeDisabled();
    await page.getByLabel("Corrected cause").fill("x");
    await expect(page.getByRole("button", { name: /Submit corre/ })).toBeEnabled();
    // nothing was submitted: leave the incident untouched
    expect((await apiJson(`/incidents/${all[0].id}`)).engineer_decision).toBeNull();
  });
});

test.describe("services and monitoring controls", () => {
  test("Services: list view, search, health filter, drawer open/close", async ({ page }) => {
    await page.goto("/services?view=list");
    await settle(page);
    const rows = page.locator("table tbody tr");
    const total = await rows.count();
    expect(total).toBeGreaterThanOrEqual(12);
    await page.getByLabel("Search services").fill("pay");
    await expect(rows).toHaveCount(1);
    await page.getByLabel("Search services").fill("");
    await page.goto("/services");
    await settle(page);
    await page.locator("button[aria-pressed]", { hasText: "Checkout" }).first().click();
    await expect(page).toHaveURL(/s=checkoutservice/);
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
  });

  test("Monitoring: choosing a service asks the API for that service's series", async ({ page }) => {
    await page.goto("/monitoring");
    await settle(page);
    const seen: string[] = [];
    page.on("request", (r) => { if (r.url().includes("/monitoring/series")) seen.push(r.url()); });
    await page.locator("select[aria-label=Service]").selectOption("paymentservice");
    await expect.poll(() => seen.some((u) => u.includes("service=paymentservice"))).toBe(true);
    await page.locator("select[aria-label=Metric]").selectOption({ label: "Error rate" });
    await expect.poll(() => seen.some((u) => u.includes("metric=error_rate"))).toBe(true);
  });

  test("System health: Re-check now runs a fresh check", async ({ page }) => {
    await page.goto("/system");
    await settle(page);
    const fresh = page.waitForRequest((r) => r.url().includes("/telemetry/health") && r.url().includes("fresh=true"));
    await page.getByRole("button", { name: "Re-check now" }).click();
    await fresh;
  });
});

test.describe("experiments: validation gates (no fault is ever started)", () => {
  test("range check, typed-name gate, acknowledgement gate, and Cancel posts nothing", async ({ page }) => {
    const posts: string[] = [];
    page.on("request", (r) => { if (r.method() === "POST") posts.push(r.url()); });
    await page.goto("/admin");
    await settle(page);
    await page.getByRole("radio", { name: /Pod failure/ }).click();
    await page.locator("[data-testid=target-card][data-target=adservice]").click();
    const review = page.getByRole("button", { name: "Review and inject" });
    // Duration is a slider now, so an out-of-range value cannot be typed. The range is enforced by the control itself, and by the backend.
    const dur = page.getByLabel("Duration in seconds");
    const min = Number(await dur.getAttribute("min")), max = Number(await dur.getAttribute("max"));
    expect(min).toBeGreaterThan(0); expect(max).toBeGreaterThan(min);
    await dur.fill(String(min)); await expect(dur).toHaveValue(String(min));
    await expect(review).toBeEnabled();
    await review.click();
    const dlg = page.getByRole("dialog");
    const inject = dlg.getByRole("button", { name: "Inject fault" });
    await expect(inject).toBeDisabled();
    await dlg.getByLabel("Type the service name to confirm").fill("wrong");
    await dlg.locator("input[type=checkbox]").check();
    await expect(inject).toBeDisabled();
    await dlg.getByLabel("Type the service name to confirm").fill("adservice");
    await dlg.locator("input[type=checkbox]").uncheck();
    await expect(inject).toBeDisabled();
    await dlg.getByRole("button", { name: "Cancel" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    expect(posts).toEqual([]);
  });

  test("the history, cluster and audit tabs load real data", async ({ page }) => {
    const problems = watch(page);
    for (const tab of ["history", "cluster", "audit"]) {
      await page.goto(`/admin?tab=${tab}`);
      await settle(page);
      await expect(page.getByRole("tab", { name: new RegExp(tab, "i") })).toHaveAttribute("aria-selected", "true");
      await expect(page.locator("main")).not.toContainText(/Could not load/);
    }
    expect(problems).toEqual([]);
  });
});

test.describe("investigations workspace", () => {
  test("Send is disabled and the reason is visible when the AI model is not configured; the incident menu lists real incidents", async ({ page }) => {
    const ai = await apiJson("/ai/status");
    await page.goto("/investigations");
    await settle(page);
    await page.locator("textarea").fill("What failed?");
    if (!ai.available) {
      await expect(page.getByRole("button", { name: "Send" })).toBeDisabled();
      await expect(page.getByText(/model is not configured/i).first()).toBeVisible();
    }
    await page.getByRole("button", { name: /Choose an incident|Incident context/ }).click();
    const first = (await apiJson("/incidents")).items[0];
    await expect(page.getByRole("option", { name: new RegExp(first.id) })).toBeVisible();
  });
});
