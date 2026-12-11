import { readFileSync } from "node:fs";
import { join } from "node:path";
/* eslint-disable @typescript-eslint/no-explicit-any -- the e2e checks read untyped JSON straight from the API */
import { expect, type Page } from "@playwright/test";

export const API = process.env.E2E_API_URL ?? "http://127.0.0.1:8000/api/v1";

/** Collects console errors and failed/5xx API responses while a page is open. */
export function watch(page: Page) {
  const problems: string[] = [];
  page.on("console", (m) => { if (m.type() === "error") problems.push(`console: ${m.text().slice(0, 200)}`); });
  page.on("pageerror", (e) => problems.push(`pageerror: ${e.message.slice(0, 200)}`));
  page.on("response", (r) => { if (r.url().includes("/api/") && r.status() >= 500) problems.push(`${r.status()} ${r.url()}`); });
  page.on("requestfailed", (r) => { if (r.url().includes("/api/") && !r.failure()?.errorText.includes("ABORTED")) problems.push(`failed ${r.url()}`); });
  return problems;
}

export async function noHorizontalOverflow(page: Page) {
  const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(over, `page scrolls horizontally by ${over}px`).toBeLessThanOrEqual(1);
}

export async function settle(page: Page) {
  await page.waitForLoadState("networkidle").catch(() => {});
  await page.waitForTimeout(800);
}

/** The API token when the server requires one: from TRACE_API_TOKEN, else the local token file the hosting setup writes. Never logged. */
function token(): string | undefined {
  if (process.env.TRACE_API_TOKEN) return process.env.TRACE_API_TOKEN;
  try { return readFileSync(join(__dirname, "..", "..", ".run", "api.token"), "utf8").trim() || undefined; } catch { return undefined; }
}

export async function apiJson<T = any>(path: string): Promise<T> {
  const t = token();
  const r = await fetch(API + path, t ? { headers: { Authorization: `Bearer ${t}` } } : undefined);
  if (!r.ok) throw new Error(`${path} -> ${r.status}`);
  return r.json() as Promise<T>;
}

/** Follows a page link in the sidebar, the only navigation: on a desktop the fixed sidebar (expanding it and its category
 *  as needed), on a phone the drawer behind the menu button. */
export async function goVia(page: Page, category: string, label: string) {
  const menu = page.getByRole("button", { name: "Open navigation" });
  const mobile = await menu.isVisible();
  if (mobile) await menu.click();
  const nav = mobile ? page.getByRole("dialog", { name: "Navigation" }) : page.getByRole("complementary", { name: "Sidebar" });
  const link = nav.getByRole("link", { name: label, exact: true });
  if (!(await link.isVisible())) {
    if ((await nav.getAttribute("data-state")) === "icons") await nav.getByRole("button", { name: category, exact: true }).click();
    else await nav.getByRole("button", { name: category.toUpperCase() }).click();
  }
  await link.click();
}
