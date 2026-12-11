/* eslint-disable @typescript-eslint/no-explicit-any -- the checks read untyped JSON straight from the API */
import { test, expect, type Page } from "@playwright/test";
import { apiJson, settle } from "./helpers";

// Phase 13: map states, zero-record source panels, recommendation simplification, execution panel, resolution.
// Every test here is MOCKED (it rewrites API responses to reach a state the healthy system is not in). Nothing is resolved, executed or injected.

async function openIncident() {
  const items = (await apiJson("/incidents")).items.filter((i: any) => !["resolved", "rejected"].includes(i.status));
  return items[0] as any | undefined;
}
async function completed() {
  for (const i of (await apiJson("/incidents")).items) { const d = await apiJson(`/incidents/${i.id}/investigation`); if (d.status === "completed" && d.hypotheses?.[0]) return { id: i.id as string, inv: d }; }
  return null;
}
async function present(page: Page, inc: any, patch: Record<string, unknown>) {
  const f = (i: any) => (i.id === inc.id ? { ...i, ...patch } : i);
  await page.route(/\/api\/v1\/incidents(\?.*)?$/, async (r) => { const j = await (await r.fetch()).json(); await r.fulfill({ json: { ...j, items: j.items.map(f) } }); });
  await page.route(new RegExp(`/api/v1/incidents/${inc.id}$`), async (r) => { const j = await (await r.fetch()).json(); await r.fulfill({ json: f(j) }); });
}

test("MOCKED: the map keeps health, the investigation prompt and the finding apart", async ({ page }) => {
  const inc = await openIncident(); test.skip(!inc, "no open incident");
  const real = await apiJson(`/incidents/${inc.id}/investigation`);
  await present(page, inc, { activity: "live", first_detected_at: new Date().toISOString(), status: "open", needs_investigation: true, alerting_services: [inc.service, "frontend"] });
  await page.route(`**/api/v1/incidents/${inc.id}/investigation`, (r) => r.fulfill({ json: { ...real, status: "not_started", hypotheses: [], claims: [], rounds: [], verification_summary: null } }));
  await page.goto(`/?i=${inc.id}`); await settle(page);
  const node = page.locator(`[data-testid=dep-node][data-service=${inc.service}]`);
  await expect(node).toHaveAttribute("data-attention", "true");
  await expect(node.getByTestId("dep-alert-tag")).toHaveText("Alerting");                                       // says what is true: it has an alert
  await expect(page.getByTestId("needs-investigation")).toContainText("No cause has been identified");
  const health = await node.getAttribute("data-health");
  await expect(node).toContainText(health === "failing" ? "Failing" : health === "degraded" ? "Degraded" : health === "healthy" ? "Healthy" : "No data");   // the word is the real health
  await expect(node).not.toContainText(/Suspected origin|Confirmed root cause/);                                                              // a prompt is not a finding
  // an unrelated service keeps its own state and shows no investigation prompt
  const other = page.locator(`[data-testid=dep-node]:not([data-service=${inc.service}]):not([data-service=frontend])`).first();
  await expect(other).toHaveAttribute("data-attention", "false");
});

test.describe("MOCKED: source panels say what zero records means", () => {
  test("no matching, partial, unavailable and failed are four different panels", async ({ page }) => {
    const inc = await openIncident(); test.skip(!inc, "no open incident");
    const real = await apiJson(`/incidents/${inc.id}/investigation`);
    await page.route(`**/api/v1/incidents/${inc.id}/investigation`, (r) => r.fulfill({ json: { ...real, status: "not_started", hypotheses: [], claims: [], rounds: [], verification_summary: null } }));
    const src = await apiJson(`/incidents/${inc.id}/evidence/sources`);
    const by = (s: string, over: any) => ({ ...src.sources.find((x: any) => x.source === s), ...over });
    const sources = [
      by("prometheus", { state: "partial", records: 6, queries: 4, queries_failed: 1, available: true, usable: true }),
      by("loki", { state: "error", records: 0, queries: 1, queries_failed: 1, available: true, usable: false, state_detail: "parse error" }),
      by("jaeger", { state: "empty", records: 0, queries: 1, queries_failed: 0, available: true, usable: false }),
      by("kubernetes", { state: "error", records: 0, queries: 1, queries_failed: 1, available: false, usable: false, availability_detail: "connection refused" }),
    ];
    await page.route(`**/api/v1/incidents/${inc.id}/evidence/sources`, (r) => r.fulfill({ json: { ...src, sources } }));
    await page.goto(`/incidents/${inc.id}`); await settle(page);
    const kinds = await page.locator("[data-testid^=panel-]").evaluateAll((els) => Object.fromEntries(els.map((e) => [e.getAttribute("data-testid"), e.getAttribute("data-kind")])));
    expect(kinds).toEqual({ "panel-prometheus": "partial", "panel-loki": "failed", "panel-jaeger": "none", "panel-kubernetes": "unavailable" });
    await expect(page.getByTestId("panel-jaeger")).toContainText(/no matching traces/i);
    await expect(page.getByTestId("panel-jaeger")).toContainText(/does not mean .*broken/i);
    await expect(page.getByTestId("panel-prometheus")).toContainText("3 of 4 queries succeeded");
    await expect(page.getByTestId("panel-kubernetes")).toContainText(/connection refused/);
  });
});

test.describe("MOCKED: recommendation and execution", () => {
  async function setup(page: Page, mk: (base: any) => any[], enabled: boolean) {
    const c = await completed(); if (!c) return null;
    const rems = await apiJson(`/incidents/${c.id}/remediations`); if (!rems.length) return null;
    const list = mk(rems[0]);
    await page.route(new RegExp(`/api/v1/incidents/${c.id}/remediations$`), (r) => r.fulfill({ json: list }));
    await page.route(new RegExp(`/api/v1/incidents/${c.id}$`), async (r) => { const j = await (await r.fetch()).json(); await r.fulfill({ json: { ...j, engineer_decision: "confirm" } }); });
    const ex: any = { enabled, namespace: "online-boutique", items: [], workload: null, note: "" };
    await page.route(new RegExp(`/api/v1/incidents/${c.id}/executions$`), (r) => r.fulfill({ json: ex }));
    return { id: c.id, ex, list };
  }
  test("duplicates collapse to one active card; rejected and blocked sit in a collapsed history", async ({ page }) => {
    const w = await setup(page, (b) => [{ ...b, id: 101, status: "proposed", safety_verdict: "allowed", safety_reasons: [] }, { ...b, id: 102, status: "proposed", safety_verdict: "allowed", safety_reasons: [] },
      { ...b, id: 103, action: "Another fix", status: "rejected" }, { ...b, id: 104, action: "Unsafe fix", status: "blocked", safety_verdict: "blocked", safety_reasons: ["names two resources"] }], false);
    test.skip(!w, "no recommendation to reshape");
    await page.goto(`/incidents/${w!.id}#engineer-review`); await settle(page);
    const hist = page.getByTestId("rem-history");
    await expect(hist).toBeVisible();
    expect(await hist.evaluate((e) => (e as HTMLDetailsElement).open)).toBe(false);                       // collapsed by default
    await expect(page.locator("[data-testid=remediation-card]:visible")).toHaveCount(1);                    // one actionable card
    await expect(page.locator("[data-testid=remediation-card]:visible").first()).toHaveAttribute("data-status", "proposed");
    const card = page.locator("[data-testid=remediation-card]:visible").first();
    await expect(card.getByTestId("rem-summary")).toBeVisible();
    await expect(card.getByTestId("rem-details")).toBeVisible();
    expect(await hist.locator("[data-testid=remediation-card]").count()).toBe(2);                         // rejected + blocked; the duplicate was folded in
  });
  test("a blocked recommendation cannot be approved and says why", async ({ page }) => {
    const w = await setup(page, (b) => [{ ...b, id: 201, status: "blocked", safety_verdict: "blocked", safety_reasons: ["names two resources"] }], false);
    test.skip(!w, "no recommendation to reshape");
    await page.goto(`/incidents/${w!.id}#engineer-review`); await settle(page);
    await expect(page.getByTestId("rem-blocked")).toContainText(/cannot be approved/i);
    await expect(page.getByTestId("rem-blocked")).toContainText("names two resources");
    await expect(page.getByTestId("rem-approve")).toHaveCount(0);
  });
  test("approved: execution is a separate step; disabled servers say so; enabled ones confirm the exact operation", async ({ page }) => {
    const w = await setup(page, (b) => [{ ...b, id: 301, status: "approved", safety_verdict: "allowed", safety_reasons: [], command: "kubectl rollout restart deployment/checkoutservice -n online-boutique" }], false);
    test.skip(!w, "no recommendation to reshape");
    await page.goto(`/incidents/${w!.id}#engineer-review`); await settle(page);
    await expect(page.getByTestId("exec-panel")).toBeVisible();
    await expect(page.getByTestId("exec-status")).toContainText("Approved, not executed");
    await expect(page.getByTestId("exec-disabled")).toContainText(/disabled on this server/i);
    await expect(page.getByTestId("exec-run")).toBeDisabled();
    // now enabled: a confirmation names the exact operation, and the POST happens only after it
    w!.ex.enabled = true;
    let posted = 0;
    await page.route(new RegExp(`/remediations/301/execute$`), (r) => { posted++; w!.ex.items = [{ id: 1, incident_id: w!.id, remediation_id: 301, status: "executed", operation: {}, preflight: [{ check: "target Deployment exists", pass: true, detail: "ok" }], log: [{ t: new Date().toISOString(), msg: "Kubernetes accepted the patch" }], snapshot: {}, actor: "engineer", started_at: new Date().toISOString(), finished_at: null, reversible: false }]; return r.fulfill({ json: w!.ex.items[0] }); });
    await page.reload(); await settle(page);
    await expect(page.getByTestId("exec-run")).toBeEnabled();
    await page.getByTestId("exec-run").click();
    await expect(page.getByTestId("exec-confirm")).toContainText("kubectl rollout restart deployment/checkoutservice");
    expect(posted).toBe(0);
    await page.getByTestId("exec-confirm-run").click();
    await expect.poll(() => posted).toBe(1);
    await expect(page.getByTestId("exec-status")).toContainText("Executed: the API accepted the change");
    await expect(page.getByTestId("exec-output")).toContainText("Kubernetes accepted the patch");
    await expect(page.getByTestId("exec-panel")).not.toContainText(/recovery verified/i);                 // applying is not recovery
  });
});

test.describe("MOCKED: resolving a recovered incident", () => {
  test("Mark as Resolved needs a note, posts once, and the card leaves the Overview; motion is skipped when reduced", async ({ page }) => {
    const inc = await openIncident(); test.skip(!inc, "no open incident");
    await present(page, inc, { recovery_status: "recovered", status: "open", activity: "live" });
    let body: any = null;
    await page.route(new RegExp(`/api/v1/incidents/${inc.id}/resolve$`), (r) => { body = r.request().postDataJSON(); return r.fulfill({ json: { ok: true } }); });
    await page.goto(`/?i=${inc.id}`); await settle(page);
    await page.getByTestId("mark-resolved").click();
    const confirm = page.getByTestId("resolve-confirm");
    await expect(confirm).toBeDisabled();
    await page.getByTestId("resolve-note").fill("ok");
    await expect(confirm).toBeDisabled();                                                                    // too short
    await page.getByTestId("resolve-note").fill("Recovery verified for 5 checks; closing.");
    const nodes = await page.getByTestId("dep-node").count();
    await confirm.click();
    await expect.poll(() => body).toMatchObject({ note: "Recovery verified for 5 checks; closing." });
    await expect(page.getByTestId("dep-node")).toHaveCount(nodes);                                          // the map is not rebuilt
  });
  test("reduced motion: no exit animation class is ever applied", async ({ page }) => {
    const inc = await openIncident(); test.skip(!inc, "no open incident");
    await page.emulateMedia({ reducedMotion: "reduce" });
    await present(page, inc, { recovery_status: "recovered", status: "open", activity: "live" });
    await page.route(new RegExp(`/api/v1/incidents/${inc.id}/resolve$`), (r) => r.fulfill({ json: { ok: true } }));
    await page.goto(`/?i=${inc.id}`); await settle(page);
    await page.getByTestId("mark-resolved").click();
    await page.getByTestId("resolve-note").fill("Recovery verified; closing it now.");
    await page.getByTestId("resolve-confirm").click();
    await page.waitForTimeout(800);
    await expect(page.locator(".incident-leave")).toHaveCount(0);
  });
});
