import { test, expect, type Page } from "@playwright/test";
import { settle } from "./helpers";

// The desktop sidebar: icons only -> category names -> one category open. Below lg the drawer is the navigation instead.
const CATEGORIES: [string, [string, RegExp][]][] = [
  ["Observe", [["Overview", /\/$/],["Services", /\/services$/], ["Monitoring", /\/monitoring$/]]],
  ["Investigate", [["Incidents", /\/incidents$/], ["Investigations", /\/investigations$/], ["Evidence", /\/evidence$/]]],
  ["System", [["System health", /\/system$/], ["Architecture", /\/architecture$/], ["Evaluation", /\/evaluations$/]]],
];
const sidebar = (page: Page) => page.getByRole("complementary", { name: "Sidebar" });
const width = async (page: Page) => (await sidebar(page).boundingBox())!.width;

test.beforeEach(async ({ viewport }) => { test.skip((viewport?.width ?? 0) < 1024, "desktop sidebar only"); });

test("loads as icons only: three categories, the Experiments workspace and Settings, no labels or pages", async ({ page }) => {
  await page.goto("/services");
  await settle(page);
  const sb = sidebar(page);
  await expect(sb).toHaveAttribute("data-state", "icons");
  expect(await width(page)).toBeGreaterThanOrEqual(76);
  expect(await width(page)).toBeLessThanOrEqual(84);
  for (const name of ["Observe", "Investigate", "System", "Experiments", "Settings"]) await expect(sb.getByRole("button", { name }).or(sb.getByRole("link", { name }))).toBeVisible();
  for (const name of ["Overview", "Services", "Monitoring", "Incidents", "Evidence"]) await expect(sb.getByRole("link", { name, exact: true })).toHaveCount(0);
  await expect(sb.getByText("TRACE")).toHaveCount(0);
  // tooltips name the icons
  await sb.getByRole("button", { name: "Investigate" }).hover();
  const tip = sb.getByRole("tooltip", { name: "Investigate" });
  await expect(tip).toHaveCSS("opacity", "1");
  // the tooltip sits past the sidebar's right edge and must not be clipped by it
  const [tb, sbb] = [await tip.boundingBox(), await sb.boundingBox()];
  expect(tb!.x).toBeGreaterThan(sbb!.x + sbb!.width);
  // nothing between the tooltip and the page clips it
  const clipped = await tip.evaluate((el) => { for (let e = el.parentElement; e; e = e.parentElement) { const o = getComputedStyle(e); if (o.overflowX !== "visible" && e !== document.documentElement && e !== document.body) return e.tagName; } return null; });
  expect(clipped).toBeNull();
});

test("expands to category names, then opens one category at a time", async ({ page }) => {
  await page.goto("/settings");
  await settle(page);
  const sb = sidebar(page);
  const mainLeft = async () => (await page.getByRole("main").boundingBox())!.x;
  const before = await mainLeft();
  await sb.getByRole("button", { name: "Expand sidebar" }).click();
  await expect(sb).toHaveAttribute("data-state", "names");
  await expect.poll(() => width(page)).toBeGreaterThanOrEqual(240);
  expect(await width(page)).toBeLessThanOrEqual(255);
  await expect.poll(mainLeft).toBeGreaterThan(before + 100);            // content moves with the sidebar
  await expect(sb.getByText("Incident Intelligence")).toBeVisible();
  for (const [cat] of CATEGORIES) await expect(sb.getByRole("button", { name: cat.toUpperCase() })).toHaveAttribute("aria-expanded", "false");
  await expect(sb.getByRole("link", { name: "Overview", exact: true })).toHaveCount(0);

  for (const [cat, items] of CATEGORIES) {
    await sb.getByRole("button", { name: cat.toUpperCase() }).click();
    await expect(sb).toHaveAttribute("data-state", "category");
    await expect(sb.getByRole("button", { name: cat.toUpperCase() })).toHaveAttribute("aria-expanded", "true");
    for (const [label] of items) await expect(sb.getByRole("link", { name: label, exact: true })).toBeVisible();
    // only one category is open
    expect(await sb.locator('button[aria-expanded="true"]').count()).toBe(1);
  }
  await expect(sb.getByRole("link", { name: "Settings" })).toBeVisible();   // fixed at the bottom while expanded

  await sb.getByRole("button", { name: "Collapse sidebar" }).click();
  await expect(sb).toHaveAttribute("data-state", "icons");
  await expect.poll(() => width(page)).toBeLessThanOrEqual(84);
});

test("every page link navigates, is highlighted, and keeps its category open", async ({ page }) => {
  test.setTimeout(180_000);
  await page.goto("/");
  await settle(page);
  const sb = sidebar(page);
  for (const [cat, items] of CATEGORIES) {
    // a category icon in the collapsed rail expands straight to that category
    if ((await sb.getAttribute("data-state")) === "icons") await sb.getByRole("button", { name: cat }).click();
    else if ((await sb.getByRole("button", { name: cat.toUpperCase() }).getAttribute("aria-expanded")) !== "true") await sb.getByRole("button", { name: cat.toUpperCase() }).click();
    for (const [label, url] of items) {
      await sb.getByRole("link", { name: label, exact: true }).click();
      await expect(page).toHaveURL(url);
      await expect(sb.getByRole("link", { name: label, exact: true })).toHaveAttribute("aria-current", "page");
      await expect(sb.getByRole("button", { name: cat.toUpperCase() })).toHaveAttribute("aria-expanded", "true");
      expect(await sb.locator('[aria-current="page"]').count()).toBe(1);
    }
  }
  // Experiments is its own workspace, not one of the investigation categories
  await sb.getByRole("link", { name: "Experiments", exact: true }).click();
  await expect(page).toHaveURL(/\/admin$/);
  await expect(sb.getByRole("link", { name: "Experiments", exact: true })).toHaveAttribute("aria-current", "page");
  await sb.getByRole("link", { name: "Settings" }).click();
  await expect(page).toHaveURL(/\/settings$/);
  await expect(sb.getByRole("link", { name: "Settings" })).toHaveAttribute("aria-current", "page");
});

test("collapsed: the active category icon is highlighted and Settings links directly", async ({ page }) => {
  await page.goto("/evidence");
  await settle(page);
  const sb = sidebar(page);
  const investigate = await sb.getByRole("button", { name: "Investigate" }).getAttribute("class");
  const observe = await sb.getByRole("button", { name: "Observe" }).getAttribute("class");
  expect(investigate).toContain("bg-[#245D66]");
  expect(observe).not.toContain("bg-[#245D66]");
  await sb.getByRole("link", { name: "Settings" }).click();
  await expect(page).toHaveURL(/\/settings$/);
  await expect(sb).toHaveAttribute("data-state", "icons");
});
