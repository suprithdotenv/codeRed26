import { test, expect } from "@playwright/test";
import { settle } from "./helpers";

// The API answers 503: the page must say so in words, keep its shell, and never show a crash screen.
const CASES: [string, string, string, RegExp][] = [
  ["Command Center", "/", "**/api/v1/topology*", /Could not load the system/],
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
    await expect(page.locator("header").last()).toBeVisible();   // the top bar still renders
  });
}

test("Loading: a slow API still ends with the data", async ({ page }) => {
  await page.route("**/api/v1/incidents*", async (r) => { await new Promise((x) => setTimeout(x, 2500)); await r.continue(); });
  await page.goto("/incidents");
  await expect(page.getByText(/grouped into \d+ incidents/)).toBeVisible({ timeout: 20_000 });
});
