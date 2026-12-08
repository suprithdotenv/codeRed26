import { test, expect } from "@playwright/test";
import { noHorizontalOverflow, settle } from "./helpers";

test("Mobile: navigation opens and reaches every area", async ({ page, viewport }) => {
  test.skip((viewport?.width ?? 1000) >= 700, "phone layout only");
  for (const [label, url] of [["Incidents", /\/incidents$/], ["Investigation", /\/investigations$/], ["Services", /\/services$/], ["Experiments", /\/admin$/], ["System", /\/settings$/]] as const) {
    await page.goto("/");
    await settle(page);
    await page.getByRole("button", { name: "Open navigation" }).click();
    await page.getByRole("link", { name: label, exact: true }).first().click();
    await expect(page).toHaveURL(url);
    await settle(page);
    await noHorizontalOverflow(page);
  }
});

test("Content is not clipped: nothing wider than the viewport on the main areas", async ({ page, viewport }) => {
  for (const url of ["/", "/incidents", "/services", "/admin", "/settings", "/evidence", "/investigations"]) {
    await page.goto(url);
    await settle(page);
    const wide = await page.evaluate((w) => [...document.querySelectorAll("body *")].filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.right > w + 2 && !e.closest("svg, [data-scroll], .overflow-x-auto, .overflow-auto, .overflow-hidden"); }).slice(0, 3).map((e) => e.tagName + "." + String(e.className).slice(0, 60)), viewport!.width);
    expect(wide, `${url} has elements past the right edge`).toEqual([]);
  }
});
