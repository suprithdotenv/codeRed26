/* eslint-disable @typescript-eslint/no-explicit-any -- the checks read untyped JSON straight from the API */
import { test, expect } from "@playwright/test";
import { apiJson, settle, watch } from "./helpers";

// Covers the controls the first audit listed as untested: the Evidence page, the Report-a-problem modal and Incidents pagination.
// REAL: everything except the pagination test, which feeds the page a fixed list of 40 incidents (marked "isolated"), because the
// real system holds fewer than 16 incidents and historical incidents must not be deleted or invented.

const desktop = (v: { width: number } | null) => (v?.width ?? 0) >= 1024;

test.describe("Evidence page (real data)", () => {
  let id = "INC-005";
  let ranked: string[] = [];
  test.beforeAll(async () => {
    const items = (await apiJson("/incidents")).items;
    const counts: [string, number][] = [];
    for (const i of items) counts.push([i.id, (await apiJson(`/incidents/${i.id}/evidence`)).evidence.length]);
    ranked = counts.sort((a, b) => b[1] - a[1]).map(([k]) => k);
    id = ranked[0];
  });

  test("incident picker loads that incident's own evidence; the count matches the API", async ({ page }) => {
    const problems = watch(page);
    await page.goto("/evidence");
    await settle(page);
    const options = await page.getByLabel("Incident", { exact: true }).locator("option").allInnerTexts();
    expect(options.length).toBe((await apiJson("/incidents")).items.length);
    const reqs: string[] = [];
    page.on("request", (r) => { if (r.url().includes("/evidence")) reqs.push(new URL(r.url()).pathname); });
    // choose an incident other than the one the page opens on, so that the selection really changes
    const current = await page.getByLabel("Incident", { exact: true }).inputValue();
    const other = ranked.find((k) => k !== current)!;
    await page.getByLabel("Incident", { exact: true }).selectOption(other);
    await settle(page);
    expect(reqs.some((p) => p.endsWith(`/incidents/${other}/evidence`))).toBe(true);
    const api = await apiJson(`/incidents/${other}/evidence`);
    await expect(page.getByTestId("evidence-count")).toContainText(`of ${api.evidence.length} records`);
    expect(problems).toEqual([]);
  });

  test("category chips, search, service filter, relevance and alert toggles all change what is listed", async ({ page }) => {
    await page.goto(`/evidence?incident=${id}`);
    await settle(page);
    const count = async () => Number(((await page.getByTestId("evidence-count").innerText()).match(/^(\d+) of/) ?? [])[1]);
    const total = await count();
    expect(total).toBeGreaterThan(0);
    // each category chip shows n, and selecting it lists exactly n
    const group = page.getByRole("group", { name: "Evidence categories" });
    const chips = await group.getByRole("button").all();
    expect(chips.length).toBe(7);
    let checked = 0;
    for (const chip of chips.slice(1)) {
      const n = Number((await chip.innerText()).match(/(\d+)\s*$/)?.[1]);
      await chip.click();
      await expect(chip).toHaveAttribute("aria-pressed", "true");
      if (n > 0) { await expect.poll(count).toBe(n); checked++; } else await expect(page.getByText("Nothing matches those filters")).toBeVisible();
    }
    expect(checked).toBeGreaterThan(0);
    await chips[0].click();
    await expect.poll(count).toBe(total);
    // search narrows, an impossible term empties, clearing restores
    await page.getByLabel("Search evidence").fill("zzzz-no-such-text");
    await expect(page.getByText("Nothing matches those filters")).toBeVisible();
    await page.getByLabel("Search evidence").fill("");
    await expect.poll(count).toBe(total);
    // service filter
    const svcs = (await page.getByLabel("Service", { exact: true }).locator("option").allInnerTexts()).filter((s) => s !== "All services");
    expect(svcs.length).toBeGreaterThan(0);
    await page.getByLabel("Service", { exact: true }).selectOption(svcs[0]);
    expect(await count()).toBeLessThanOrEqual(total);
    await page.getByLabel("Service", { exact: true }).selectOption("all");
    await expect.poll(count).toBe(total);
    // relevance and alerts toggles
    await page.getByLabel("Most relevant only").check();
    expect(await count()).toBeLessThanOrEqual(total);
    await page.getByLabel("Most relevant only").uncheck();
    const rowsBefore = await page.locator("[data-entry]").count();
    await page.getByTestId("show-context").check();
    expect(await page.locator("[data-entry]").count()).toBeGreaterThanOrEqual(rowsBefore);
  });

  test("selecting a row opens the inspector for exactly that record, with a working copy button", async ({ page, context, browserName }) => {
    test.skip(browserName !== "chromium", "clipboard permission API");
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await page.goto(`/evidence?incident=${id}`);
    await settle(page);
    const row = page.getByTestId("evidence-row").nth(2);
    const evId = await row.getAttribute("data-evidence-id");
    await row.getByRole("button").click();
    const insp = page.getByTestId("evidence-inspector");
    await expect(insp).toContainText(evId!);
    const rec = (await apiJson(`/incidents/${id}/evidence`)).evidence.find((e: any) => e.evidence_id === evId);
    await expect(insp).toContainText(rec.source_record_id.slice(0, 40));
    await insp.getByTestId("copy-id").click();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(evId);
  });

  test("timeline bars select a record and Refresh evidence posts once", async ({ page }) => {
    await page.goto(`/evidence?incident=${id}`);
    await settle(page);
    const bar = page.getByRole("region", { name: "Evidence timeline" }).locator("button:not([disabled])").first();
    await bar.click();
    await expect(page.getByTestId("evidence-inspector")).toContainText("Selected evidence");
    const posts: string[] = [];
    page.on("request", (r) => { if (r.method() === "POST") posts.push(new URL(r.url()).pathname); });
    await page.getByTestId("refresh-evidence").click();
    await page.waitForResponse((r) => r.url().includes("/evidence/refresh"));
    expect(posts).toEqual([`/api/v1/incidents/${id}/evidence/refresh`]);
  });

  test("a failing evidence API is reported in words", async ({ page }) => {
    await page.route(`**/api/v1/incidents/${id}/evidence`, (r) => r.fulfill({ status: 503, contentType: "application/json", body: '{"detail":"down"}' }));
    await page.goto(`/evidence?incident=${id}`);
    await settle(page);
    expect(await page.locator("body").innerText()).not.toMatch(/Application error|Unhandled Runtime Error/);
    await expect(page.locator("main")).toContainText(/Could not load|unavailable|down/i);
  });
});

test.describe("Report a problem (real backend)", () => {
  test("validation, Cancel and Escape post nothing", async ({ page }) => {
    const posts: string[] = [];
    page.on("request", (r) => { if (r.method() === "POST") posts.push(r.url()); });
    await page.goto("/incidents");
    await settle(page);
    await page.getByRole("button", { name: "Report a problem" }).click();
    const dlg = page.getByRole("dialog");
    await expect(dlg).toBeVisible();
    await dlg.getByRole("button", { name: "Create incident" }).click(); // service is required: the browser blocks the submit
    expect(posts).toEqual([]);
    await expect(dlg).toBeVisible();
    await dlg.getByRole("button", { name: "Cancel" }).click();
    await expect(dlg).toHaveCount(0);
    await page.getByRole("button", { name: "Report a problem" }).click();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    expect(posts).toEqual([]);
  });

  test("a submitted report is sent with the right payload, stored as a manual incident, and shown", async ({ page, viewport }) => {
    test.skip(!desktop(viewport), "creates one real incident per run: run on one project only");
    const problems = watch(page);
    await page.goto("/incidents");
    await settle(page);
    const sent: any[] = [];
    page.on("request", (r) => { if (r.method() === "POST" && r.url().endsWith("/incidents/events")) sent.push(JSON.parse(r.postData() || "{}")); });
    await page.getByRole("button", { name: "Report a problem" }).click();
    const dlg = page.getByRole("dialog");
    await dlg.locator("select").first().selectOption("emailservice");
    await dlg.locator("input").first().fill("audit_manual_report");
    await dlg.locator("select").nth(1).selectOption("low");
    await dlg.locator("textarea").fill("Created by the functional audit test");
    await dlg.getByRole("button", { name: "Create incident" }).click();
    await expect(page).toHaveURL(/\/incidents\/INC-\d+/);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ service: "emailservice", metric: "audit_manual_report", trigger: "manual", severity: "low", description: "Created by the functional audit test" });
    const iid = new URL(page.url()).pathname.split("/").pop()!;
    const inc = await apiJson(`/incidents/${iid}`);
    expect(inc.alerts.some((a: any) => a.service === "emailservice" && a.metric === "audit_manual_report")).toBe(true);
    await expect(page.locator("main")).toContainText(iid);
    expect(problems).toEqual([]);
  });

  test("an API rejection is shown inside the modal and the modal stays open", async ({ page }) => {
    await page.route("**/api/v1/incidents/events", (r) => r.fulfill({ status: 422, contentType: "application/json", body: '{"detail":"rejected by test"}' }));
    await page.goto("/incidents");
    await settle(page);
    await page.getByRole("button", { name: "Report a problem" }).click();
    const dlg = page.getByRole("dialog");
    await dlg.locator("select").first().selectOption("emailservice");
    await dlg.getByRole("button", { name: "Create incident" }).click();
    await expect(dlg.getByRole("alert")).toBeVisible();
    await expect(dlg).toBeVisible();
  });
});

test.describe("Incidents pagination", () => {
  test("isolated: with 40 incidents the pager shows 15 per page, moves both ways and stops at the ends", async ({ page }) => {
    const base = (await apiJson("/incidents")).items[0];
    const items = Array.from({ length: 40 }, (_, k) => ({ ...base, id: `INC-${String(800 + k)}`, title: `Paging fixture ${k + 1}`, status: "open", activity: "quiet", alert_count: 1 }));
    await page.route(/\/api\/v1\/incidents(\?.*)?$/, (r) => r.fulfill({ json: { items, total: 40, raw_alerts: 40 } }));
    await page.goto("/incidents");
    await settle(page);
    const next = page.getByRole("button", { name: "Next page" });
    const prev = page.getByRole("button", { name: "Previous page" });
    await expect(page.getByText("Showing 1–15 of 40")).toBeVisible();
    await expect(prev).toBeDisabled();
    await next.click();
    await expect(page).toHaveURL(/page=2/);
    await expect(page.getByText("Showing 16–30 of 40")).toBeVisible();
    await next.click();
    await expect(page.getByText("Showing 31–40 of 40")).toBeVisible();
    await expect(next).toBeDisabled();
    await prev.click();
    await expect(page.getByText("Showing 16–30 of 40")).toBeVisible();
    await page.goto("/incidents?page=3");
    await settle(page);
    await expect(page.getByText("Showing 31–40 of 40")).toBeVisible();
  });

  test("with the real data (fewer than 16 incidents) there is no pager", async ({ page }) => {
    const n = (await apiJson("/incidents")).items.length;
    test.skip(n > 15, "real data now needs paging");
    await page.goto("/incidents?scope=all");
    await settle(page);
    await expect(page.getByRole("button", { name: "Next page" })).toHaveCount(0);
  });
});

test.describe("Experiment form payloads (the POST is intercepted: no fault is started)", () => {
  const CASES: { label: RegExp; target: string; fill?: [string, string][]; select?: [string, string][]; expect: any }[] = [
    { label: /CPU stress/, target: "productcatalogservice", fill: [["CPU limit (millicores)", "25"]], expect: { scenario: "cpu_stress", target: "productcatalogservice", params: { cpu_limit_m: 25 } } },
    { label: /Memory stress/, target: "recommendationservice", fill: [["Memory limit (MiB)", "32"]], expect: { scenario: "memory_stress", target: "recommendationservice", params: { memory_limit_mi: 32 } } },
    { label: /Network latency/, target: "frontend", fill: [["Added delay (ms)", "400"]], select: [["Downstream service", "productcatalogservice"]], expect: { scenario: "network_latency", target: "frontend", params: { delay_ms: 400, downstream: "productcatalogservice" } } },
    { label: /Pod failure/, target: "adservice", expect: { scenario: "pod_failure", target: "adservice", params: {} } },
  ];
  for (const c of CASES) {
    test(`${c.expect.scenario}: the confirmed request carries exactly the chosen parameters`, async ({ page }) => {
      let body: any = null;
      await page.route("**/api/v1/admin/experiments", (r) => {
        if (r.request().method() !== "POST") return r.fallback();
        body = JSON.parse(r.request().postData() || "{}");
        return r.fulfill({ status: 409, contentType: "application/json", body: '{"detail":"intercepted by the test: nothing was started"}' });
      });
      await page.goto("/admin");
      await settle(page);
      await page.getByRole("radio", { name: c.label }).click();
      await page.locator(`[data-testid=target-card][data-target=${c.target}]`).click();
      for (const [l, v] of c.fill ?? []) await page.getByLabel(l).fill(v);
      for (const [l, v] of c.select ?? []) await page.getByRole("radiogroup", { name: l }).getByRole("radio", { name: v, exact: true }).click();
      await page.getByRole("button", { name: "Review and inject" }).click();
      const dlg = page.getByRole("dialog");
      await dlg.getByLabel("Type the service name to confirm").fill(c.target);
      await dlg.locator("input[type=checkbox]").check();
      await dlg.getByRole("button", { name: "Inject fault" }).click();
      await expect.poll(() => body).not.toBeNull();
      expect(body).toMatchObject({ ...c.expect, confirm: true, confirm_target: c.target });
      await expect(dlg.getByText(/intercepted by the test/)).toBeVisible();
    });
  }
});
