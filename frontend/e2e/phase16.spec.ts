/* eslint-disable @typescript-eslint/no-explicit-any -- the checks read untyped JSON straight from the API */
import { test, expect } from "@playwright/test";
import { apiJson, settle } from "./helpers";

// Phase 16: the Services pie follows real health, the report is a short summary, recommendations always say something usable, and an alert can be closed.
// MOCKED tests rewrite API responses; nothing is resolved or executed against the real system.

async function completed() {
  for (const i of (await apiJson("/incidents")).items) { const d = await apiJson(`/incidents/${i.id}/investigation`); if (d.status === "completed" && d.hypotheses?.[0]) return { id: i.id as string, inv: d }; }
  return null;
}

test("MOCKED: the pie colours a service by its own health, never by where it sits in an incident's call graph", async ({ page }) => {
  const topo = await apiJson("/topology");
  const nodes = topo.nodes.map((n: any, k: number) => k === 0
    ? { ...n, health: "healthy", is_suspected_origin: true, is_downstream_affected: false, is_alerting: false }        // a structural guess on a healthy service
    : k === 1 ? { ...n, health: "healthy", is_suspected_origin: false, is_downstream_affected: true, is_alerting: false }   // an inferred caller
      : k === 2 ? { ...n, health: "degraded", is_alerting: true } : { ...n, health: "healthy", is_suspected_origin: false, is_downstream_affected: false });
  await page.route("**/api/v1/topology", (r) => r.fulfill({ json: { ...topo, nodes } }));
  await page.goto("/services"); await settle(page);
  const kind = (id: string) => page.locator(`g.pie-slice[data-slice="${id}"]`).first().getAttribute("data-kind");
  expect(await kind(nodes[0].id)).toBe("healthy");
  expect(await kind(nodes[1].id)).toBe("healthy");
  expect(await kind(nodes[2].id)).toBe("degraded");
  await expect(page.locator('g.pie-slice[data-kind="failing"]')).toHaveCount(0);
  await expect(page.getByText("Needs attention (1)")).toBeVisible();                       // matches the Degraded and Failing tiles
});

test("the report opens as a short summary with one recommended action and a way to the detailed report", async ({ page }) => {
  const c = await completed(); test.skip(!c, "no completed investigation");
  await page.goto(`/incidents/${c!.id}`); await settle(page);
  const rep = page.getByTestId("inv-report");
  await expect(rep.getByTestId("report-headline")).toBeVisible();
  await expect(rep.getByTestId("report-recommendation")).toBeVisible();
  await expect(rep.getByTestId("report-tiles")).toHaveCount(0);
  await expect(rep.getByTestId("toggle-detail")).toHaveText("View the detailed report");
  await rep.getByTestId("toggle-detail").click();
  await expect(rep.getByTestId("toggle-detail")).toHaveText("Hide the detailed report");
  await expect(rep.getByTestId("report-tiles")).toBeVisible();
  await rep.getByTestId("toggle-detail").click();
  await expect(rep.getByTestId("report-tiles")).toHaveCount(0);
});

test("MOCKED: a recommendation with no command is guidance the engineer can approve, with nothing to execute", async ({ page }) => {
  const c = await completed(); test.skip(!c, "no completed investigation");
  const adv = { id: 9001, action: "Review the readiness probe settings", rationale: "Probes time out under load.", supporting_evidence: [], risks: [], expected_outcome: "Fewer restarts.", command: null,
    dry_run: { mode: "advisory: no command, the engineer carries this out", checks: [] }, safety_verdict: "advisory", safety_reasons: [], status: "approved", source: "gemini", created_at: new Date().toISOString(), executes_automatically: false };
  await page.route(`**/api/v1/incidents/${c!.id}/remediations`, (r) => r.request().method() === "GET" ? r.fulfill({ json: [adv] }) : r.fallback());
  await page.goto(`/incidents/${c!.id}`); await settle(page);
  await expect(page.getByTestId("reco-action")).toHaveText("Review the readiness probe settings");
  await expect(page.getByText("Guidance: no command to run")).toBeVisible();
  await expect(page.getByTestId("exec-panel")).toHaveCount(0);                              // nothing for TRACE to run
  await expect(page.getByTestId("rem-blocked")).toHaveCount(0);                             // and nothing "blocked"
});

test("MOCKED: Close this alert asks for confirmation and resolves the incident", async ({ page }) => {
  const c = await completed(); test.skip(!c, "no completed investigation");
  let body: any = null;
  const open = async (r: any) => { const j = await (await r.fetch()).json(); await r.fulfill({ json: { ...j, status: "open", dismissed_at: null } }); };
  await page.route(new RegExp(`/api/v1/incidents/${c!.id}$`), open);
  await page.route(`**/api/v1/incidents/${c!.id}/resolve`, (r) => { body = JSON.parse(r.request().postData() || "{}"); return r.fulfill({ json: { incident_id: c!.id, status: "resolved" } }); });
  await page.goto(`/incidents/${c!.id}`); await settle(page);
  await page.getByTestId("close-alert").getByRole("button", { name: "Close this alert" }).click();
  await expect(page.getByTestId("resolve-dialog")).toBeVisible();
  await expect(page.getByTestId("resolve-note")).not.toHaveValue("");                         // prefilled, so one click is enough
  await page.getByTestId("resolve-confirm").click();
  await expect.poll(() => body).not.toBeNull();
  expect(body.note.length).toBeGreaterThan(4);
});
