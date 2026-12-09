import { test, expect } from "@playwright/test";
import { settle } from "./helpers";

// The API answers 503: the page must say so in words, keep its shell, and never show a crash screen.
const CASES: [string, string, string, RegExp][] = [
  ["Overview", "/", "**/api/v1/topology*", /Could not load the system/],
  ["Incidents", "/incidents", "**/api/v1/incidents*", /Could not load|unavailable|No incidents/i],
  ["Experiments", "/admin", "**/api/v1/admin/**", /cluster is unavailable|Could not load this/],
];

for (const [name, url, api, message] of CASES) {
  test(`${name}: a failing backend is reported, the page does not crash`, async ({ page }) => {
    await page.route(api, (r) => r.fulfill({ status: 503, contentType: "application/json", body: '{"detail":"down"}' }));
    await page.goto(url);
    await settle(page);
    const body = await page.locator("body").innerText();
    expect(body).not.toMatch(/Application error|Unhandled Runtime Error/);
    expect(body).toMatch(message);
    // the navigation still renders: the sidebar on a desktop, the menu button on a phone
    const menu = page.getByRole("button", { name: "Open navigation" });
    if (await menu.isVisible()) await expect(menu).toBeEnabled();
    else await expect(page.getByRole("complementary", { name: "Sidebar" })).toBeVisible();
  });
}

test("Loading: a slow API still ends with the data", async ({ page }) => {
  await page.route("**/api/v1/incidents*", async (r) => { await new Promise((x) => setTimeout(x, 2500)); await r.continue(); });
  await page.goto("/incidents");
  await expect(page.getByText(/grouped into \d+ incidents/)).toBeVisible({ timeout: 20_000 });
});
