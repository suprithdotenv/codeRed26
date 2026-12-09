/* eslint-disable @typescript-eslint/no-explicit-any -- the e2e checks read untyped JSON straight from the API */
import { test, expect } from "@playwright/test";
import { apiJson, noHorizontalOverflow, settle, watch } from "./helpers";

/** The first incident with evidence, or null when the backend has none (an empty database). */
async function withEvidence() {
  const { items } = await apiJson("/incidents");
  for (const i of items.slice(0, 10)) { const e = await apiJson(`/incidents/${i.id}/evidence`); if (e.evidence.length) return { id: i.id as string, ev: e.evidence as any[] }; }
  return null;
}

test("Evidence: the page renders its real state without errors", async ({ page }) => {
  const problems = watch(page);
  await page.goto("/evidence");
  await settle(page);
  await expect(page.getByRole("heading", { name: "Evidence", level: 1 })).toBeVisible();
  const body = await page.locator("body").innerText();
  expect(body).toMatch(/No incidents yet|No evidence gathered yet|Evidence stream/);
  await noHorizontalOverflow(page);
  expect(problems).toEqual([]);
});

test("Evidence: categories filter, a row selects into the inspector, and ?ev= deep links", async ({ page }) => {
  const found = await withEvidence();
  test.skip(!found, "the backend has no evidence records to explore");
  const { id, ev } = found!;
  await page.goto(`/evidence?incident=${id}`);
  await settle(page);
  await expect(page.getByLabel("Incident")).toHaveValue(id);
  const legend = page.getByRole("list", { name: "Legend" });
  await expect(legend).toHaveText(/Cluster\s*Podkills\s*Metrics/);
  const rows = page.getByTestId("evidence-row");
  await expect(rows).toHaveCount(ev.length);

  // every category chip's count equals the rows it leaves
  for (const chip of await page.getByRole("group", { name: "Evidence categories" }).getByRole("button").all()) {
    const n = Number((await chip.innerText()).match(/(\d+)\s*$/)![1]);
    await chip.click();
    await expect(page.locator('[data-testid="evidence-row"], [data-testid="context-row"]')).toHaveCount(n);
  }
  await page.getByRole("button", { name: /^All/ }).click();

  // search narrows by ID
  await page.getByLabel("Search evidence").fill(ev[0].evidence_id);
  await expect(rows.filter({ hasText: ev[0].evidence_id }).first()).toBeVisible();
  await page.getByLabel("Search evidence").fill("");

  // selecting a row shows it in the inspector
  const last = ev[ev.length - 1].evidence_id;
  await page.locator(`[data-evidence-id="${last}"] button`).first().click();
  await expect(page.getByTestId("evidence-inspector")).toContainText(last);

  // deep link
  await page.goto(`/evidence?incident=${id}&ev=${ev[0].evidence_id}`);
  await settle(page);
  await expect(page.locator(`[data-evidence-id="${ev[0].evidence_id}"] button`).first()).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("evidence-inspector")).toContainText(ev[0].evidence_id);
});

test("Investigations: dark Gemini theme is scoped to the page", async ({ page }) => {
  await page.goto("/investigations");
  await settle(page);
  const bg = () => page.evaluate(() => getComputedStyle(document.querySelector("main")!.closest(".min-h-screen")!).backgroundColor);
  const dark = await bg();
  const [r, g, b] = dark.match(/\d+/g)!.map(Number);
  expect(r + g + b).toBeLessThan(120);              // deep navy
  await page.goto("/incidents");
  await settle(page);
  const light = (await bg()).match(/\d+/g)!.map(Number);
  expect(light.length < 3 || light[3] === 0 || light[0] + light[1] + light[2] > 600).toBe(true);   // back to the light teal canvas
});

test("Investigations: welcome screen, suggestion cards and composer behave as specified", async ({ page }) => {
  const problems = watch(page);
  await page.goto("/investigations");
  await settle(page);
  const main = page.getByRole("main");
  await expect(main.getByRole("heading", { name: "Let's investigate.", level: 1 })).toBeVisible();
  await expect(main.getByText("Understand incidents, trace failures, and uncover root causes with evidence-backed AI analysis.")).toBeVisible();
  const cards = main.getByTestId("suggestion");
  await expect(cards).toHaveCount(4);
  for (const t of ["Find root cause", "Analyse service health", "Investigate deployment", "Compare hypotheses"]) await expect(cards.filter({ hasText: t })).toHaveCount(1);

  const box = main.getByLabel("Ask TRACE to investigate an incident");
  const send = main.getByRole("button", { name: "Send" });
  await expect(send).toBeDisabled();                                   // empty
  await box.fill("first line");
  await box.press("Shift+Enter");
  await box.pressSequentially("second line");
  await expect(box).toHaveValue("first line\nsecond line");           // Shift+Enter is a new line
  const h1 = (await box.boundingBox())!.height;
  await box.press("Shift+Enter"); await box.pressSequentially("third"); await box.press("Shift+Enter"); await box.pressSequentially("fourth");
  expect((await box.boundingBox())!.height).toBeGreaterThan(h1);      // grows with its text

  // without an incident nothing is sent: a suggestion fills the prompt and asks for an incident
  await box.fill("");
  await cards.filter({ hasText: "Find root cause" }).click();
  await expect(box).toHaveValue(/root cause/i);
  await expect(main.getByRole("button", { name: /Incident context: none/ })).toBeVisible();
  await expect(send).toBeDisabled();
  await expect(main.getByRole("status").filter({ hasText: /Choose an incident|not configured/ })).toBeVisible();
  await expect(page).toHaveURL(/\/investigations$/);

  // the incident selector lists the API's incidents, plus "No incident"
  await main.getByRole("button", { name: /Incident context/ }).click();
  const { items } = await apiJson("/incidents");
  await expect(main.getByRole("listbox", { name: "Incidents" }).getByRole("option")).toHaveCount(items.length + 1);
  await page.keyboard.press("Escape");
  await noHorizontalOverflow(page);
  expect(problems).toEqual([]);
});

test("Investigations: the history panel collapses and expands", async ({ page, viewport }) => {
  test.skip((viewport?.width ?? 0) < 1024, "desktop history panel");
  await page.goto("/investigations");
  await settle(page);
  await expect(page.getByRole("navigation", { name: "Investigation history" })).toBeVisible();
  await page.getByRole("button", { name: "Hide investigation history" }).click();
  await expect(page.getByRole("navigation", { name: "Investigation history" })).toHaveCount(0);
  await page.getByRole("button", { name: "Show investigation history" }).click();
  await expect(page.getByRole("button", { name: "New investigation" })).toBeVisible();
});

test("Investigations: an incident opens as a conversation with its real investigation state", async ({ page }) => {
  const { items } = await apiJson("/incidents");
  test.skip(!items.length, "the backend has no incidents to investigate");
  const id = items[0].id;
  await page.goto(`/investigations?i=${id}`);
  await settle(page);
  await expect(page.getByTestId("investigation-header")).toContainText(id);
  const inv = await apiJson(`/incidents/${id}/investigation`);
  if (inv.status === "completed") {
    await expect(page.getByTestId("investigation-answer")).toBeVisible();
    await expect(page.getByTestId("hypothesis")).toHaveCount(inv.hypotheses.length);
  } else await expect(page.getByTestId("assistant-message")).toBeVisible();
});
