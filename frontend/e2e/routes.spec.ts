import { test, expect } from "@playwright/test";
import { apiJson, noHorizontalOverflow, settle, watch } from "./helpers";

const ROUTES = ["/", "/overview", "/incidents", "/investigations", "/evidence", "/services", "/admin", "/monitoring", "/architecture", "/evaluations", "/settings", "/system"];

for (const route of ROUTES) {
  test(`route ${route}: renders, no console/API errors, no horizontal overflow`, async ({ page }) => {
    const problems = watch(page);
    const res = await page.goto(route);
    expect(res?.status()).toBe(200);
    await settle(page);
    await expect(page.locator("main, body").first()).toBeVisible();
    expect(await page.locator("body").innerText()).not.toMatch(/Application error|Unhandled Runtime Error/);
    await noHorizontalOverflow(page);
    expect(problems).toEqual([]);
  });
}

test("deep links: a service, an incident and an evidence item", async ({ page }) => {
  const incidents = await apiJson("/incidents");
  const inc = incidents.items[0].id as string;
  const problems = watch(page);
  for (const url of ["/services/paymentservice", `/incidents/${inc}`, `/evidence?incident=${inc}`]) {
    expect((await page.goto(url))?.status()).toBe(200);
    await settle(page);
    await noHorizontalOverflow(page);
  }
  expect(problems).toEqual([]);
});

test("unknown incident shows a not-found state instead of crashing", async ({ page }) => {
  await page.goto("/incidents/INC-999");
  await settle(page);
  expect(await page.locator("body").innerText()).not.toMatch(/Application error/);
  await expect(page.getByText(/not found|no incident|doesn.t exist|could not/i).first()).toBeVisible();
});
