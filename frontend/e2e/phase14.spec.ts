/* eslint-disable @typescript-eslint/no-explicit-any -- the checks read untyped JSON straight from the API */
import { test, expect, type Page } from "@playwright/test";
import { apiJson, settle } from "./helpers";

// Phase 14: live updates, predicted fault reach, whole-card shake, dismissal. The first test is LIVE (a real WebSocket through the web server).
// Everything else is MOCKED (it rewrites API responses). Nothing is injected, resolved or dismissed against the real system.

async function open() {   // any active incident: the mocks set their own dismissal state, so a real engineer's dismissals do not matter
  return (await apiJson("/incidents")).items.find((i: any) => !["resolved", "rejected"].includes(i.status)) as any | undefined;
}
async function present(page: Page, inc: any, patch: Record<string, unknown>) {
  const f = (i: any) => (i.id === inc.id ? { ...i, ...patch } : i);
  await page.route(/\/api\/v1\/incidents(\?.*)?$/, async (r) => { const j = await (await r.fetch()).json(); await r.fulfill({ json: { ...j, items: j.items.map(f) } }); });
  await page.route(new RegExp(`/api/v1/incidents/${inc.id}$`), async (r) => { const j = await (await r.fetch()).json(); await r.fulfill({ json: f(j) }); });
}
const LIVE = { activity: "live", status: "open", first_detected_at: new Date().toISOString(), needs_investigation: true, acknowledged_at: null, dismissed_at: null };

test("LIVE: one WebSocket connects through the web server and the Overview says it is live", async ({ page }) => {
  let sockets = 0;
  page.on("websocket", () => sockets++);
  await page.goto("/"); await settle(page);
  await expect(page.getByTestId("live-status")).toHaveAttribute("data-status", "live");
  await page.goto("/incidents"); await page.goto("/");
  await expect(page.getByTestId("live-status")).toHaveAttribute("data-status", "live");
  expect(sockets).toBeLessThanOrEqual(3);          // one per page load, never one per render
});

test("MOCKED: the whole incident card shakes while it needs attention, and stops when acknowledged", async ({ page }) => {
  const inc = await open(); test.skip(!inc, "no open incident");
  await present(page, inc, LIVE);
  await page.goto(`/?i=${inc.id}`); await settle(page);
  const card = page.getByTestId("main-incident");
  await expect(card).toHaveAttribute("data-shaking", "true");
  expect(await card.evaluate((e) => getComputedStyle(e).animationName)).toBe("card-attention");     // the outer card element itself
  expect(await page.getByTestId("dep-node").first().evaluate((e) => getComputedStyle(e.closest("main") ?? e).animationName)).not.toBe("card-attention");   // not the dashboard
  await page.unroute(/\/api\/v1\/incidents(\?.*)?$/); await page.unroute(new RegExp(`/api/v1/incidents/${inc.id}$`));
  await present(page, inc, { ...LIVE, acknowledged_at: new Date().toISOString() });
  await page.reload(); await settle(page);
  await expect(page.getByTestId("main-incident")).toHaveAttribute("data-shaking", "false");
});

test("MOCKED: reduced motion replaces the shake with a static outline", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const inc = await open(); test.skip(!inc, "no open incident");
  await present(page, inc, LIVE);
  await page.goto(`/?i=${inc.id}`); await settle(page);
  expect(await page.getByTestId("main-incident").evaluate((e) => getComputedStyle(e).animationName)).toBe("none");
});

test("MOCKED: the checkmark slides the whole card left, persists, and leaves the map and incident alone", async ({ page }) => {
  const inc = await open(); test.skip(!inc, "no open incident");
  let posted = 0, dismissed = false;
  await page.route(`**/api/v1/incidents/${inc.id}/dismiss`, (r) => { posted++; dismissed = true; return r.fulfill({ json: { incident_id: inc.id, status: "open" } }); });
  const f = (i: any) => (i.id === inc.id ? { ...i, ...LIVE, dismissed_at: dismissed ? new Date().toISOString() : null } : i);
  await page.route(/\/api\/v1\/incidents(\?.*)?$/, async (r) => { const j = await (await r.fetch()).json(); await r.fulfill({ json: { ...j, items: j.items.filter((i: any) => i.id === inc.id).map(f) } }); });
  await page.route(new RegExp(`/api/v1/incidents/${inc.id}$`), async (r) => { const j = await (await r.fetch()).json(); await r.fulfill({ json: f(j) }); });
  await page.goto("/"); await settle(page);
  const before = await page.getByTestId("dep-node").evaluateAll((els) => els.map((e) => `${e.getAttribute("data-service")}:${e.getAttribute("data-health")}`));
  const card = page.getByTestId("main-incident");
  await expect(card).toHaveAttribute("data-incident", inc.id);
  await page.getByTestId("dismiss-incident").click();
  await expect(card).toHaveClass(/card-dismiss/);                                   // the entire card is what slides
  await expect(page.getByTestId("main-incident")).toHaveCount(0, { timeout: 5000 });   // the alert area is blank: no older incident is promoted into the gap
  expect(posted).toBe(1);
  const after = await page.getByTestId("dep-node").evaluateAll((els) => els.map((e) => `${e.getAttribute("data-service")}:${e.getAttribute("data-health")}`));
  expect(after).toEqual(before);                                                    // services keep their state
  await page.reload(); await settle(page);
  await expect(page.getByTestId("main-incident")).toHaveCount(0);   // still blank after a reload
  await page.goto(`/incidents/${inc.id}`); await expect(page.getByText(inc.id).first()).toBeVisible();   // and still reachable
});

test("MOCKED: predicted fault reach marks only callers of the faulted service, never as health", async ({ page }) => {
  const topo = await apiJson("/topology");
  const src = "productcatalogservice";
  const callers = topo.nodes.find((n: any) => n.id === src).callers as string[];
  test.skip(!callers.length, "no callers");
  const steps = callers.map((c) => ({ service: c, depth: 1, via: src, reach_at: new Date(Date.now() - 1000).toISOString(), reached: true }));
  await page.route("**/api/v1/live/state", (r) => r.fulfill({ json: { last_seq: 1, propagation: { experiment_id: "EXP-X", source: src, scenario: "x", experiment_status: "running", kind: "predicted_impact", phase: "propagating", injected_at: new Date().toISOString(), steps, reached: steps.length, total: steps.length + 3, incident_ids: [], note: "" } } }));
  await page.goto("/"); await settle(page);
  await expect(page.getByTestId("impact-banner")).toContainText("A prediction from the call graph");
  await expect(page.locator(`[data-testid=dep-node][data-service=${src}]`)).toHaveAttribute("data-impact", "source");
  for (const c of callers) await expect(page.locator(`[data-testid=dep-node][data-service=${c}]`)).toHaveAttribute("data-impact", "reached");
  const untouched = await page.locator('[data-testid=dep-node][data-impact="none"]').count();
  expect(untouched).toBeGreaterThan(0);                                             // unrelated services are not marked
  const real = new Map(topo.nodes.map((n: any) => [n.id, n.health]));
  for (const c of callers) expect(await page.locator(`[data-testid=dep-node][data-service=${c}]`).getAttribute("data-health")).toBe(real.get(c));   // prediction never changes health
});

test("MOCKED: after a dropped connection the client reconnects and re-reads server state, without duplicating anything", async ({ page }) => {
  let connects = 0;
  await page.routeWebSocket(/\/api\/v1\/ws/, (ws) => {
    connects++;
    ws.send(JSON.stringify({ event_type: "hello", last_seq: 5, resync: false }));
    ws.send(JSON.stringify({ seq: 6, event_type: "incident.updated", incident_id: "INC-X" }));
    ws.send(JSON.stringify({ seq: 6, event_type: "incident.updated", incident_id: "INC-X" }));   // a replay: must be ignored
    if (connects === 1) setTimeout(() => ws.close({ code: 1006 }), 600);
  });
  let incidentReads = 0;
  page.on("request", (r) => { if (/\/api\/v1\/incidents(\?.*)?$/.test(r.url())) incidentReads++; });
  await page.goto("/"); await settle(page);
  await expect.poll(() => connects, { timeout: 15000 }).toBeGreaterThanOrEqual(2);
  await expect(page.getByTestId("live-status")).toHaveAttribute("data-status", "live");
  await expect.poll(() => incidentReads, { timeout: 8000 }).toBeGreaterThan(1);       // it re-read the list after reconnecting
  expect(await page.getByTestId("main-incident").count()).toBeLessThanOrEqual(1);   // never a duplicated card (none when every active incident is dismissed)
});
