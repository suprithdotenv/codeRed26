import { test, expect } from "@playwright/test";
import { apiJson, goVia, settle } from "./helpers";

const PAGES: [string, string, RegExp][] = [
  ["Investigate", "Incidents", /\/incidents$/], ["Investigate", "Investigations", /\/investigations$/], ["Observe", "Services", /\/services$/],
  ["Experiment", "Experiments", /\/admin$/], ["System", "System health", /\/system$/], ["Observe", "Overview", /\/$/],
];

test("the main pages are reachable from the sidebar, the only navigation", async ({ page }) => {
  await page.goto("/");
  await settle(page);
  for (const [cat, label, url] of PAGES) {
    await goVia(page, cat, label);
    await expect(page).toHaveURL(url);
    await settle(page);
  }
});

test("there is no top bar or area strip, and the content starts at the top", async ({ page, viewport }) => {
  await page.goto("/incidents");
  await settle(page);
  await expect(page.getByRole("banner")).toHaveCount(0);
  await expect(page.getByRole("navigation", { name: "Areas" })).toHaveCount(0);
  const top = (await page.getByRole("main").boundingBox())!.y;
  // desktop: only the page padding; phone: the padding below the floating menu button
  expect(top).toBeLessThanOrEqual((viewport?.width ?? 1280) >= 1024 ? 32 : 76);
});

test("search opens from anywhere with Ctrl+K and closes with Escape", async ({ page }) => {
  await page.goto("/services");
  await settle(page);
  await page.keyboard.press("Control+k");
  const dialog = page.getByRole("dialog", { name: "Search" });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("combobox")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
});

test("Overview combines the Command Center: no search bar, cluster text, live status or New Investigation", async ({ page }) => {
  await page.goto("/");
  await settle(page);
  const main = page.getByRole("main");
  await expect(main.getByRole("heading", { name: "Overview", level: 1 })).toBeVisible();
  await expect(main.getByRole("combobox", { name: /Search services/ })).toHaveCount(0);
  await expect(main.getByRole("link", { name: "New Investigation" })).toHaveCount(0);
  await expect(main.locator('a[href="/system"]').filter({ hasText: /^(Live|Offline|Partial|Connecting)/ })).toHaveCount(0);
  const ov = await apiJson("/overview");
  expect(await main.innerText()).not.toContain(ov.application);
  await page.goto("/overview");
  await expect(page).toHaveURL(/\/$/);                       // the old Overview route lands on the combined page
});

test("the Overview dependency map shows an icon beside every service", async ({ page, viewport }) => {
  test.skip((viewport?.width ?? 0) < 640, "the full map is shown on wider screens");
  await page.goto("/");
  await settle(page);
  const nodes = page.locator(".react-flow__node");
  await expect(nodes.first()).toBeVisible();
  const n = await nodes.count();
  expect(await nodes.locator("svg").count()).toBeGreaterThanOrEqual(n);
});

test("Services offers Pie and List views only; the dependency map is on Overview", async ({ page }) => {
  await page.goto("/services");
  await settle(page);
  const main = page.getByRole("main");
  await expect(main.getByRole("radio", { name: "Pie" }).or(main.getByRole("button", { name: "Pie", exact: true })).first()).toBeVisible();
  await expect(main.getByRole("radio", { name: "Map" }).or(main.getByRole("button", { name: "Map", exact: true }))).toHaveCount(0);
  await page.goto("/services?view=map");
  await settle(page);
  await expect(main.locator(".react-flow")).toHaveCount(0);
});
