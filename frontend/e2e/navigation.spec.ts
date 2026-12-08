import { test, expect } from "@playwright/test";
import { settle } from "./helpers";

const AREAS: [string, RegExp][] = [
  ["Incidents", /\/incidents$/], ["Investigation", /\/investigations$/], ["Services", /\/services$/],
  ["Experiments", /\/admin$/], ["System", /\/settings$/], ["Command Center", /\/$/],
];

// Below 1024 px the sidebar is a drawer behind the menu button; at desktop width it is always visible.
test("the six areas are reachable from the navigation", async ({ page }) => {
  await page.goto("/");
  await settle(page);
  for (const [label, url] of AREAS) {
    const menu = page.getByRole("button", { name: "Open navigation" });
    if (await menu.isVisible()) await menu.click();
    await page.getByRole("link", { name: label, exact: true }).first().click();
    await expect(page).toHaveURL(url);
    await settle(page);
  }
});
