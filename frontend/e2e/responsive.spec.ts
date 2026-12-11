import { test, expect } from "@playwright/test";
import { goVia, noHorizontalOverflow, settle } from "./helpers";

test("Mobile: navigation opens and reaches every area", async ({ page, viewport }) => {
  test.setTimeout(150_000);   // visits five pages; System waits on live telemetry checks
  test.skip((viewport?.width ?? 1000) >= 700, "phone layout only");
  for (const [cat, label, url] of [["Investigate", "Incidents", /\/incidents$/], ["Investigate", "Investigations", /\/investigations$/], ["Observe", "Services", /\/services$/], ["Experiment", "Experiments", /\/admin$/], ["System", "System health", /\/system$/]] as const) {
    await page.goto("/");
    await settle(page);
    await goVia(page, cat, label);
    await expect(page).toHaveURL(url);
    await settle(page);
    await noHorizontalOverflow(page);
  }
});

test("Content is not clipped: nothing wider than the viewport on the main areas", async ({ page, viewport }) => {
  test.setTimeout(180_000);   // eight pages, each waiting for its data
  for (const url of ["/", "/incidents", "/services", "/admin", "/system", "/settings", "/evidence", "/investigations"]) {
    await page.goto(url);
    await settle(page);
    const wide = await page.evaluate((w) => [...document.querySelectorAll("body *")].filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.right > w + 2 && !e.closest("svg, [data-scroll], .overflow-x-auto, .overflow-auto, .overflow-hidden, .truncate"); }).slice(0, 3).map((e) => e.tagName + "." + String(e.className).slice(0, 60)), viewport!.width);
    expect(wide, `${url} has elements past the right edge`).toEqual([]);
  }
});
