/* eslint-disable @typescript-eslint/no-explicit-any -- the checks read untyped JSON straight from the API */
import { test, expect } from "@playwright/test";
import { apiJson, settle } from "./helpers";

// LIVE: reads a real incident whose recovery was verified from telemetry (created by the FI-0011 fault run).
// Skips, never fakes, when no such incident exists in the database.
async function recoveredIncident() {
  const items = (await apiJson("/incidents")).items.filter((x: any) => x.status === "resolved" && x.recovery_status === "recovered");
  for (const x of items) {
    const inv = await apiJson(`/incidents/${x.id}/investigation`);
    if (inv.status === "completed") return x;
  }
  return null;
}

test.describe("LIVE: after a telemetry-verified recovery", () => {
  test("labels say recovery verified, the check count is not 'x of y', and gaps do not repeat 'None'", async ({ page }) => {
    const inc = await recoveredIncident();
    test.skip(!inc, "no incident with verified recovery and a completed investigation");
    await page.goto(`/incidents/${inc.id}`); await settle(page);
    const head = page.locator("header").first();
    await expect(head).toContainText("Recovery verified");
    await expect(head).not.toContainText(/\bResolved\b/);
    const body = await page.locator("body").innerText();
    expect(body).not.toMatch(/\d+ of \d+ healthy checks in a row/);
    await expect(page.getByTestId("engineer-review")).toContainText(/\d+ healthy checks in a row/);
    const gaps = page.getByTestId("gap-list");
    if (await gaps.count()) for (const li of await gaps.locator("li").allInnerTexts()) expect(li.trim()).not.toMatch(/^none\b/i);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
  });

  test("an open recommendation is marked stale and its lifecycle does not say 'not started' for recovery", async ({ page }) => {
    const inc = await recoveredIncident();
    test.skip(!inc, "no recovered incident");
    const rems = (await apiJson(`/incidents/${inc.id}/remediations`).catch(() => [])) as any[];
    test.skip(!Array.isArray(rems) || !rems.some((r) => r.status === "proposed"), "no open recommendation on that incident");
    await page.goto(`/incidents/${inc.id}`); await settle(page);
    const card = page.getByTestId("remediation-card").first();
    await expect(card.getByTestId("rem-stale")).toContainText("already been verified");
    await expect(card.getByTestId("rem-stages")).not.toContainText("not started");
    await expect(card.getByTestId("rem-approve")).toBeVisible();
  });
});
