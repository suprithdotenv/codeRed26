/* eslint-disable @typescript-eslint/no-explicit-any -- the checks read untyped JSON straight from the API */
import { test, expect, type Page } from "@playwright/test";
import { apiJson, settle } from "./helpers";

// Dependency-map investigation-state logic.
// MOCKED tests serve controlled incident / investigation responses so each state can be reached on demand (a Gemini failure, an invalid answer,
// a running investigation). They prove the MAP's rules, never that Gemini works. LIVE tests use the real app, cluster and stored investigations.

type Inv = (id: string) => any;
const nodesOf = (page: Page) => page.getByTestId("dep-node").evaluateAll((els) => els.map((e) => [e.getAttribute("data-service"), e.getAttribute("data-role"), e.getAttribute("data-amber")]));
const roleMap = async (page: Page) => Object.fromEntries((await nodesOf(page)).map(([s, r]) => [s, r]));
const hotEdges = (page: Page) => page.locator("[data-testid=dep-edge][data-hot=true]").evaluateAll((els) => els.map((e) => e.getAttribute("data-edge")!).sort());

/** Two alerting incidents INC-901 and INC-902, cloned from real records, whose investigation answers the test controls. */
async function mockIncidents(page: Page, inv: Record<string, Inv>, opts: { delay?: Record<string, number>; activity?: "live" | "quiet" } = {}) {
  const list = (await apiJson("/incidents")).items; const real = list[0];
  const detail = await apiJson(`/incidents/${real.id}`);
  const src = await apiJson(`/incidents/${real.id}/evidence/sources`);
  const mk = (id: string, svc: string, n: number) => ({ ...real, id, service: svc, title: `${svc} failure`, activity: opts.activity ?? "live", dismissed_at: null, acknowledged_at: null, needs_investigation: (opts.activity ?? "live") === "live", status: "open", severity: "critical", first_detected_at: `2026-12-10T19:0${n}:00Z`, last_updated_at: `2026-12-10T19:0${n}:30Z` });
  const items = [mk("INC-901", "checkoutservice", 3), mk("INC-902", "cartservice", 1)];
  await page.route(/\/api\/v1\/incidents(\?.*)?$/, (r) => r.fulfill({ json: { ...(list.length ? { total: 2, raw_alerts: 0 } : {}), items } }));
  for (const it of items) {
    await page.route(`**/api/v1/incidents/${it.id}`, (r) => r.fulfill({ json: { ...detail, ...it } }));
    await page.route(`**/api/v1/incidents/${it.id}/evidence/sources`, (r) => r.fulfill({ json: { ...src, incident_id: it.id } }));
    await page.route(`**/api/v1/incidents/${it.id}/investigation`, async (r) => { const d = opts.delay?.[it.id]; if (d) await new Promise((x) => setTimeout(x, d)); await r.fulfill({ json: inv[it.id](it.id) }); });
  }
}

let tpl: any;
test.beforeAll(async () => {
  const items = (await apiJson("/incidents")).items;
  for (const i of items) { const d = await apiJson(`/incidents/${i.id}/investigation`); if (d.status === "completed" && d.verification_summary) { tpl = d; break; } }
});
const completed = (svc: string, affected: string[] = [], extra: any = {}): Inv => (id) => ({
  ...tpl, incident_id: id, status: "completed", uncertainties: [],
  hypotheses: [{ ...tpl.hypotheses[0], rank: 1, service: svc, confidence: "high", affected_services: affected, uncertainty: undefined, ...extra.h }],
  claims: tpl.claims.map((c: any) => ({ ...c, outcome: "VERIFIED" })), verification_summary: { ...tpl.verification_summary, invented_references: 0, contradicted: 0 }, ...extra.inv,
});
const notStarted: Inv = (id) => ({ ...tpl, incident_id: id, status: "not_started", hypotheses: [], claims: [], rounds: [], uncertainties: [], verification_summary: null });
const running: Inv = (id) => ({ ...tpl, incident_id: id, status: "running", hypotheses: [], claims: [], uncertainties: [], verification_summary: null });
const none = (r: Record<string, string>) => Object.values(r).every((v) => v === "none");

test.describe("MOCKED: the map's three states and the nine scenarios", () => {
  test.skip(() => !tpl, "needs one completed investigation to clone");

  test("1. fault injected, Gemini not started: topology and health only, no root cause, no red arrows", async ({ page }) => {
    await mockIncidents(page, { "INC-901": notStarted, "INC-902": notStarted });
    await page.goto("/"); await settle(page);
    await expect(page.getByTestId("main-incident")).toHaveAttribute("data-incident", "INC-901");
    expect(none(await roleMap(page))).toBe(true);
    expect(await hotEdges(page)).toEqual([]);
    await expect(page.getByTestId("dep-no-conclusion")).toBeVisible();
    await expect(page.getByTestId("dep-map")).not.toContainText(/Suspected origin|Confirmed root cause|Likely origin/);
    await expect(page.getByTestId("dep-node")).toHaveCount((await apiJson("/topology")).nodes.length);
  });

  test("2. investigation running: an investigating state, no premature root cause", async ({ page }) => {
    await mockIncidents(page, { "INC-901": running, "INC-902": notStarted });
    await page.goto("/"); await settle(page);
    await expect(page.getByTestId("dep-investigating")).toContainText("INC-901");
    expect(none(await roleMap(page))).toBe(true);
    expect(await hotEdges(page)).toEqual([]);
    await expect(page.getByTestId("dep-map")).not.toContainText(/Suspected origin|Confirmed root cause|Likely origin/);
  });

  test("3. Gemini identifies Checkout: highlighted only AFTER the successful response, with the right red arrow", async ({ page }) => {
    let done = false;
    await mockIncidents(page, { "INC-901": (id) => (done ? completed("checkoutservice", ["frontend"])(id) : running(id)), "INC-902": notStarted });
    await page.goto("/"); await settle(page);
    expect(none(await roleMap(page))).toBe(true);                                     // while running
    done = true;
    await expect(page.locator("[data-testid=dep-node][data-service=checkoutservice]")).toHaveAttribute("data-role", "origin", { timeout: 20_000 });
    expect((await roleMap(page)).frontend).toBe("affected");
    // only the call from the affected caller into the origin is red; the origin's own outgoing calls and every other edge are not
    expect(await hotEdges(page)).toEqual(["frontend>checkoutservice"]);
  });

  test("4. Gemini identifies Cart: Cart is highlighted instead, and Checkout is not", async ({ page }) => {
    await mockIncidents(page, { "INC-901": completed("cartservice", ["checkoutservice", "frontend"]), "INC-902": notStarted });
    await page.goto("/"); await settle(page);
    const r = await roleMap(page);
    expect(r.cartservice).toBe("origin"); expect(r.checkoutservice).toBe("affected"); expect(r.frontend).toBe("affected");
    expect(Object.entries(r).filter(([, v]) => v === "origin").map(([k]) => k)).toEqual(["cartservice"]);
    expect(await hotEdges(page)).toEqual(["checkoutservice>cartservice", "frontend>cartservice", "frontend>checkoutservice"]);
  });

  test("5. an uncertain answer is shown as a hypothesis with its uncertainty, not as a confirmed cause", async ({ page }) => {
    await mockIncidents(page, { "INC-901": completed("checkoutservice", [], { h: { confidence: "low", uncertainty: "Logs were empty." } }), "INC-902": notStarted });
    await page.goto("/"); await settle(page);
    await expect(page.getByTestId("dep-fault-path")).toContainText("a hypothesis, not confirmed");
    await expect(page.getByTestId("dep-uncertainty")).toContainText("Logs were empty.");
  });

  test("6. switching incident: the old highlighting disappears at once and is never shown for the other incident", async ({ page }) => {
    await mockIncidents(page, { "INC-901": completed("checkoutservice"), "INC-902": notStarted }, { delay: { "INC-902": 2500 } });
    await page.goto("/?i=INC-901"); await settle(page);
    await expect(page.locator("[data-testid=dep-node][data-role=origin]")).toHaveCount(1);
    await page.locator("[data-testid=incident-chip][data-incident=INC-902]").click();
    await expect(page.getByTestId("main-incident")).toHaveAttribute("data-incident", "INC-902");
    // while INC-902's own result is still loading (delayed 2.5 s) nothing is marked
    await expect(page.locator("[data-testid=dep-node][data-role=origin]")).toHaveCount(0);
    await expect(page.getByTestId("dep-no-conclusion")).toBeVisible();
    await page.waitForTimeout(3000);
    expect(none(await roleMap(page))).toBe(true);                                      // INC-902 is not investigated: normal topology
  });

  test("7. a new investigation starting clears the earlier findings until the new result is validated", async ({ page }) => {
    let state: "done" | "running" = "done";
    await mockIncidents(page, { "INC-901": (id) => (state === "done" ? completed("checkoutservice")(id) : running(id)), "INC-902": notStarted });
    await page.goto("/"); await settle(page);
    await expect(page.locator("[data-testid=dep-node][data-role=origin]")).toHaveCount(1);
    state = "running";
    await expect(page.locator("[data-testid=dep-node][data-role=origin]")).toHaveCount(0, { timeout: 20_000 });
    await expect(page.getByTestId("dep-investigating")).toBeVisible();
  });

  test("8. Gemini fails: the normal topology remains, with the failure stated", async ({ page }) => {
    await mockIncidents(page, { "INC-901": (id) => ({ ...tpl, incident_id: id, status: "unavailable", hypotheses: [], claims: [], uncertainties: [], verification_summary: null, rounds: [{ ...tpl.rounds[0], status: "ai_unavailable", error: "Gemini returned HTTP 503" }] }), "INC-902": notStarted });
    await page.goto("/"); await settle(page);
    await expect(page.getByTestId("dep-failed")).toContainText("Gemini returned HTTP 503");
    expect(none(await roleMap(page))).toBe(true);
    expect(await hotEdges(page)).toEqual([]);
  });

  for (const [name, mut, text] of [
    ["invented evidence IDs", {}, "does not exist"],
    ["a contradicted claim", {}, "contradicted"],
    ["a service that is not in the topology", { h: { service: "ghostservice" } }, "not a service in the real topology"],
  ] as const) {
    test(`9. validation fails (${name}): the findings are not drawn, a warning is shown`, async ({ page }) => {
      const make: Inv = (id) => {
        const base = completed("checkoutservice", ["frontend"], mut as any)(id);
        if (name === "invented evidence IDs") base.verification_summary = { ...base.verification_summary, invented_references: 2 };
        if (name === "a contradicted claim") base.claims = base.claims.map((c: any) => (c.hypothesis_rank === 1 ? { ...c, outcome: "CONTRADICTED" } : c)).concat(base.claims.length ? [] : [{ id: 1, hypothesis_rank: 1, type: "fact", text: "x", evidence_ids: [], outcome: "CONTRADICTED", checks: {} }]);
        return base;
      };
      await mockIncidents(page, { "INC-901": make, "INC-902": notStarted });
      await page.goto("/"); await settle(page);
      await expect(page.getByTestId("dep-warning")).toContainText(text);
      expect(none(await roleMap(page))).toBe(true);
      expect(await hotEdges(page)).toEqual([]);
    });
  }

  test("an affected service that does not exist is ignored with a warning; the valid ones are kept", async ({ page }) => {
    await mockIncidents(page, { "INC-901": completed("checkoutservice", ["frontend", "ghostservice"]), "INC-902": notStarted });
    await page.goto("/"); await settle(page);
    const r = await roleMap(page);
    expect(r.checkoutservice).toBe("origin"); expect(r.frontend).toBe("affected"); expect(Object.keys(r)).not.toContain("ghostservice");
    await expect(page.getByTestId("dep-warning")).toContainText("ghostservice");
  });

  test("a quiet incident's investigation is not drawn by default, only when the engineer selects it", async ({ page }) => {
    await mockIncidents(page, { "INC-901": completed("checkoutservice"), "INC-902": notStarted }, { activity: "quiet" });
    await page.goto("/"); await settle(page);
    expect(none(await roleMap(page))).toBe(true);
    await expect(page.getByTestId("main-incident")).toHaveCount(0);           // a quiet incident is not an alert: the alert area stays blank
    await page.goto("/?i=INC-901"); await settle(page);
    await expect(page.locator("[data-testid=dep-node][data-service=checkoutservice]")).toHaveAttribute("data-role", "origin");
    await expect(page.getByTestId("dep-quiet-note")).toBeVisible();
  });
});

test.describe("LIVE: the stale-default bug", () => {
  test("with the real data, the default Overview never paints an old incident's conclusion onto live health", async ({ page }) => {
    await page.goto("/"); await settle(page);
    const card = page.getByTestId("main-incident");
    const shown = (await card.count()) ? await card.getAttribute("data-incident") : null;   // the alert area is blank when nothing is alerting
    test.skip(!shown, "no open incident");
    const [inc, inv] = await Promise.all([apiJson(`/incidents/${shown}`), apiJson(`/incidents/${shown}/investigation`)]);
    const roles = await roleMap(page);
    if (inc.activity !== "live") {
      expect(none(roles), `${shown} is quiet, so nothing may be marked`).toBe(true);
      if (inv.status === "completed") {
        await page.goto(`/?i=${shown}`); await settle(page);
        const top = inv.hypotheses[0].service;
        const topo = await apiJson("/topology");
        if (top && topo.nodes.some((n: any) => n.id === top)) await expect(page.locator(`[data-testid=dep-node][data-service=${top}]`)).toHaveAttribute("data-role", "origin");
      }
    } else if (inv.status !== "completed") expect(none(roles)).toBe(true);
  });

  test("a result for another incident is never used: the Overview ignores a response carrying a different incident_id", async ({ page }) => {
    const items = (await apiJson("/incidents")).items.filter((i: any) => !["resolved", "rejected"].includes(i.status));
    let done: any = null;
    for (const i of items) { const d = await apiJson(`/incidents/${i.id}/investigation`); if (d.status === "completed") { done = { id: i.id, d }; break; } }
    test.skip(!done, "no completed investigation");
    await page.route(`**/incidents/${done.id}/investigation`, (r) => r.fulfill({ json: { ...done.d, incident_id: "INC-OTHER" } }));
    await page.goto(`/?i=${done.id}`); await settle(page);
    expect(none(await roleMap(page))).toBe(true);
  });
});
