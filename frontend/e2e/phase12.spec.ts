/* eslint-disable @typescript-eslint/no-explicit-any -- the checks read untyped JSON straight from the API */
import { test, expect, type Page } from "@playwright/test";
import { apiJson, settle } from "./helpers";

// Phase 12: the incident-investigation redesign.
// LIVE tests read the real API. MOCKED tests rewrite one API response (labelled) to reach a state the healthy system is not in; a MOCKED test
// proves how the page reacts to that state, never that the backend produces it. Nothing here injects a fault.

async function openIncident() {
  const items = (await apiJson("/incidents")).items.filter((i: any) => !["resolved", "rejected"].includes(i.status));
  return items[0] as any | undefined;
}
async function completed() {
  const items = (await apiJson("/incidents")).items;
  for (const i of items) { const d = await apiJson(`/incidents/${i.id}/investigation`); if (d.status === "completed" && d.hypotheses?.[0]) return { id: i.id as string, inv: d }; }
  return null;
}
// Node geometry relative to the map canvas, so page scrolling or text above the map cannot register as the map moving.

/** MOCKED: present the incident as alerting now (the pulse is for a live or very recent incident; an old backlog item must NOT pulse, which is by design). */
async function asLive(page: Page, inc: any) {
  const live = (i: any) => (i.id === inc.id ? { ...i, activity: "live", first_detected_at: new Date().toISOString(), status: "open", needs_investigation: true, alerting_services: [inc.service] } : i);
  await page.route(/\/api\/v1\/incidents(\?.*)?$/, async (r) => { const j = await (await r.fetch()).json(); await r.fulfill({ json: { ...j, items: j.items.map(live) } }); });
  await page.route(new RegExp(`/api/v1/incidents/${inc.id}$`), async (r) => { const j = await (await r.fetch()).json(); await r.fulfill({ json: live(j) }); });
}
const boxes = async (page: Page) => page.evaluate(() => {
  const o = document.querySelector("[data-testid=dep-canvas]")!.getBoundingClientRect();
  return Object.fromEntries([...document.querySelectorAll("[data-testid=dep-node]")].map((e) => { const r = e.getBoundingClientRect(); return [e.getAttribute("data-service"), [Math.round(r.x - o.x), Math.round(r.y - o.y), Math.round(r.width), Math.round(r.height)]]; }));
});

test.describe("MOCKED: Overview attention state and map stability", () => {
  test("the alerting service pulses until the investigation starts, and the map does not move", async ({ page }) => {
    const inc = await openIncident(); test.skip(!inc, "no open incident");
    const real = await apiJson(`/incidents/${inc.id}/investigation`);
    let state = "not_started";
    await asLive(page, inc);
    await page.route(`**/api/v1/incidents/${inc.id}/investigation`, (r) => r.fulfill({ json: { ...real, status: state, hypotheses: [], claims: [], rounds: [], verification_summary: null } }));
    await page.goto(`/?i=${inc.id}`); await settle(page);
    const needs = page.getByTestId("needs-investigation");
    await expect(needs).toBeVisible();
    await expect(page.locator(`[data-testid=dep-node][data-service=${inc.service}]`)).toHaveAttribute("data-attention", "true");
    await expect(page.getByTestId("investigate-link")).toHaveClass(/cta-attention/);
    // zoom in once so zoom is non-default, then capture geometry
    await page.getByRole("button", { name: /zoom in/i }).first().click();
    const before = await boxes(page);
    state = "running";
    await page.reload(); await settle(page);
    await page.getByRole("button", { name: /zoom in/i }).first().click();
    await expect(page.getByTestId("needs-investigation")).toHaveCount(0);
    await expect(page.locator("[data-testid=dep-node][data-attention=true]")).toHaveCount(0);
    expect(await boxes(page)).toEqual(before);   // same positions, same sizes: only styling changed
  });
  test("reduced motion: the pulse is replaced by a static ring", async ({ page }) => {
    const inc = await openIncident(); test.skip(!inc, "no open incident");
    const real = await apiJson(`/incidents/${inc.id}/investigation`);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await asLive(page, inc);
    await page.route(`**/api/v1/incidents/${inc.id}/investigation`, (r) => r.fulfill({ json: { ...real, status: "not_started", hypotheses: [], claims: [], rounds: [], verification_summary: null } }));
    await page.goto(`/?i=${inc.id}`); await settle(page);
    const node = page.locator(`[data-testid=dep-node][data-service=${inc.service}]`);
    await expect(node).toHaveAttribute("data-attention", "true");
    expect(await node.evaluate((e) => getComputedStyle(e).animationName)).toBe("none");
    expect(await page.getByTestId("investigate-link").evaluate((e) => getComputedStyle(e).animationName)).toBe("none");
  });
});

test.describe("LIVE: case page", () => {
  test("the lifecycle rail lists the seven stages in order and the page holds one map", async ({ page }) => {
    const inc = await openIncident(); test.skip(!inc, "no open incident");
    await page.goto(`/incidents/${inc.id}`); await settle(page);
    const ids = await page.getByTestId("case-stage").evaluateAll((els) => els.map((e) => e.getAttribute("data-stage")));
    expect(ids).toEqual(["detected", "evidence", "investigation", "decision", "applied", "recovery", "resolved"]);
    await expect(page.getByTestId("dep-map")).toHaveCount(1);
    await expect(page.getByTestId("case-next")).not.toBeEmpty();
  });
  test("a completed report has a primary hypothesis, tiles that filter, and clickable evidence", async ({ page }) => {
    const c = await completed(); test.skip(!c, "no completed investigation");
    await page.goto(`/incidents/${c!.id}`); await settle(page);
    await expect(page.getByTestId("primary-hypothesis")).toBeVisible();
    await expect(page.getByTestId("diagnosis-status")).not.toBeEmpty();
    // the report opens as a short summary: the cause, one recommended action, and a way to the full report
    await expect(page.getByTestId("report-recommendation")).toBeVisible();
    await expect(page.getByTestId("report-tiles")).toHaveCount(0);
    await expect(page.getByTestId("sec-evidence")).toHaveCount(0);
    await page.getByTestId("toggle-detail").click();
    await expect(page.getByTestId("report-tiles").locator("button")).toHaveCount(8);
    await page.getByTestId("tile-gaps").click();
    await expect(page.getByTestId("sec-gaps")).toBeVisible();
    await expect(page.getByTestId("sec-evidence")).toBeHidden();
    await page.getByTestId("show-all-sections").click();
    await expect(page.getByTestId("sec-evidence")).toBeVisible();
  });
  test("clicking a service chip rings its node and moves nothing", async ({ page }) => {
    const c = await completed(); test.skip(!c || !c.inv.hypotheses[0].service, "no completed investigation naming a service");
    await page.goto(`/incidents/${c!.id}`); await settle(page);
    const before = await boxes(page);
    await page.getByTestId("primary-hypothesis").getByRole("button", { name: /./ }).first().click();
    await expect(page.locator("[data-testid=dep-node][data-focus=true]")).toHaveCount(1);
    expect(await boxes(page)).toEqual(before);
  });
});

test.describe("MOCKED: conversation composer", () => {
  test("suggestions only fill the box; nothing is sent until the engineer presses send", async ({ page }) => {
    const c = await completed(); test.skip(!c, "no completed investigation");
    const posts: any[] = [];
    await page.route(`**/api/v1/incidents/${c!.id}/investigation/messages`, (r) => { posts.push(r.request().postDataJSON()); return r.fulfill({ status: 202, json: { id: 1, kind: "context", started_round: false } }); });
    await page.goto(`/incidents/${c!.id}`); await settle(page);
    const box = page.getByTestId("composer-text");
    test.skip(!(await box.count()), "no composer (investigation on hold or still running)");
    await page.getByTestId("composer-suggestion").first().click();
    await expect(box).not.toHaveValue("");
    expect(posts).toHaveLength(0);
    await page.getByTestId("composer-context").click();
    await box.fill("A config change shipped ten minutes before the alert.");
    await page.getByTestId("composer-send").click();
    await expect.poll(() => posts.length).toBe(1);
    expect(posts[0]).toMatchObject({ kind: "context", text: "A config change shipped ten minutes before the alert." });
  });
});

test.describe("MOCKED: decision workspace", () => {
  async function withProposed(page: Page) {
    const c = await completed(); if (!c) return null;
    const rems = await apiJson(`/incidents/${c.id}/remediations`);
    if (!rems.length) return null;
    let status = "proposed";
    await page.route(new RegExp(`/api/v1/incidents/${c.id}/remediations$`), (r) => r.fulfill({ json: [{ ...rems[0], status, safety_verdict: "allowed", safety_reasons: [] }] }));
    await page.route(new RegExp(`/api/v1/incidents/${c.id}$`), (r) => r.fallback());
    const calls: any[] = [];
    await page.route(new RegExp(`/api/v1/incidents/${c.id}/remediations/\\d+/decision$`), (r) => { calls.push(r.request().postDataJSON()); if (calls.at(-1).decision === "approve") status = "approved"; return r.fulfill({ json: { ok: true } }); });
    return { id: c.id, calls };
  }
  test("approve says approval is not execution; reject needs a reason; nothing is marked executed", async ({ page }) => {
    const w = await withProposed(page); test.skip(!w, "no recommendation to decide on");
    await page.route(new RegExp(`/api/v1/incidents/${w!.id}$`), async (r) => { const j = await (await r.fetch()).json(); await r.fulfill({ json: { ...j, engineer_decision: "confirm" } }); });
    await page.goto(`/incidents/${w!.id}#engineer-review`); await settle(page);
    const approve = page.getByTestId("rem-approve"), reject = page.getByTestId("rem-reject");
    await expect(approve).toBeVisible(); await expect(reject).toBeVisible();
    await expect(page.getByTestId("rem-more")).toBeVisible(); await expect(page.getByTestId("rem-defer")).toBeVisible();
    if (await approve.isDisabled()) test.skip(true, "safety gate blocks this recommendation");
    await approve.click();
    await expect(page.getByTestId("rem-confirm")).toContainText(/does not run the change/i);
    await page.keyboard.press("Escape");
    await reject.click();
    const confirm = page.getByTestId("rem-reject-confirm");
    await expect(confirm).toBeDisabled();
    await page.getByTestId("rem-reject-reason").fill("Not the right fix");
    await expect(confirm).toBeEnabled();
    expect(w!.calls).toHaveLength(0);
  });
});

test.describe("MOCKED: insufficient evidence", () => {
  test("a weak result with unavailable sources shows the INSUFFICIENT EVIDENCE banner, not a failure", async ({ page }) => {
    const c = await completed(); test.skip(!c, "no completed investigation");
    const inv = c!.inv; const top = { ...inv.hypotheses[0], confidence: "low", status: "needs_more_evidence", supporting_evidence: [], contradicting_evidence: [] };
    await page.route(`**/api/v1/incidents/${c!.id}/investigation`, (r) => r.fulfill({ json: { ...inv, hypotheses: [top], claims: [], verification_summary: { ...(inv.verification_summary ?? {}), fact_claims: 0, verified: 0, contradicted: 0, invented_references: 0 } } }));
    // An engineer-confirmed diagnosis is shown as Confirmed, correctly; this test is about a diagnosis nobody has decided on.
    await page.route(new RegExp(`/api/v1/incidents/${c!.id}$`), async (r) => { const j = await (await r.fetch()).json(); await r.fulfill({ json: { ...j, engineer_decision: null } }); });
    const src = await apiJson(`/incidents/${c!.id}/evidence/sources`);
    await page.route(`**/api/v1/incidents/${c!.id}/evidence/sources`, (r) => r.fulfill({ json: { ...src, sources: src.sources.map((s: any, n: number) => n === 0 ? s : { ...s, status: "unavailable", state: "error", records: 0, status_text: "unavailable" }) } }));
    await page.goto(`/incidents/${c!.id}`); await settle(page);
    const b = page.getByTestId("insufficient-banner");
    await expect(b).toContainText(/insufficient evidence/i);
    await expect(b).toContainText(/root cause not established/i);
    await expect(b).toContainText(/not a failure/i);
    await expect(page.getByTestId("diagnosis-status")).toHaveText(/insufficient evidence/i);
  });
});
