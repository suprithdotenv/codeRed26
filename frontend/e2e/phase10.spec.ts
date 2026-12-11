/* eslint-disable @typescript-eslint/no-explicit-any -- the checks read untyped JSON straight from the API */
import { test, expect, type Page } from "@playwright/test";
import { apiJson, settle } from "./helpers";

// Engineer workflow (acknowledge, assign, resolve, reopen) and investigation controls (retry, defer, resume, stop).
// MOCKED: the page is served controlled responses so no real incident is changed. The backend rules are covered by backend/tests/test_follow_up.py.

async function openIncident(page: Page, over: any = {}) {
  const real = (await apiJson("/incidents")).items.find((x: any) => !["resolved", "rejected"].includes(x.status));
  const detail = await apiJson(`/incidents/${real.id}`);
  const state = { ...detail, status: "open", acknowledged_at: null, acknowledged_by: null, assignee: null, resolution_note: null, ...over };
  const posts: any[] = [];
  await page.route(`**/api/v1/incidents/${real.id}`, (r) => r.fulfill({ json: state }));
  for (const a of ["acknowledge", "assign", "resolve", "reopen"]) {
    await page.route(`**/api/v1/incidents/${real.id}/${a}`, (r) => {
      const body = r.request().postDataJSON(); posts.push({ a, ...body });
      if (a === "acknowledge") Object.assign(state, { acknowledged_at: new Date().toISOString(), acknowledged_by: "engineer" });
      if (a === "assign") state.assignee = body.assignee || null;
      if (a === "resolve") Object.assign(state, { status: "resolved", resolution_note: body.note });
      if (a === "reopen") Object.assign(state, { status: "open", resolution_note: null });
      return r.fulfill({ json: { incident_id: real.id } });
    });
  }
  await page.goto(`/incidents/${real.id}`); await settle(page);
  return posts;
}

test.describe("MOCKED: incident handling", () => {
  test("acknowledge and assign update the page and send the right requests", async ({ page }) => {
    const posts = await openIncident(page);
    await expect(page.getByTestId("incident-workflow")).toContainText("Not acknowledged");
    await page.getByTestId("wf-ack").click();
    await expect(page.getByTestId("ack-by")).toHaveText("engineer");
    await page.getByTestId("wf-assignee").fill("dana");
    await page.getByTestId("wf-assign").click();
    await expect(page.getByTestId("assignee")).toHaveText("dana");
    expect(posts.map((p) => p.a)).toEqual(["acknowledge", "assign"]);
    expect(posts[1].assignee).toBe("dana");
  });

  test("resolving needs a written reason, then reopen is offered", async ({ page }) => {
    const posts = await openIncident(page);
    await page.getByTestId("wf-resolve-open").click();
    await expect(page.getByTestId("wf-resolve")).toBeDisabled();
    await page.getByTestId("wf-resolve-note").fill("rolled back the bad config");
    await page.getByTestId("wf-resolve").click();
    await expect(page.getByTestId("resolution-note")).toHaveText("rolled back the bad config");
    await expect(page.getByTestId("wf-reopen")).toBeVisible();
    await page.getByTestId("wf-reopen").click();
    await expect(page.getByTestId("wf-resolve-open")).toBeVisible();
    expect(posts.map((p) => p.a)).toEqual(["resolve", "reopen"]);
  });

  test("a backend refusal is shown and the buttons stay usable", async ({ page }) => {
    await openIncident(page);
    await page.route(/\/acknowledge$/, (r) => r.fulfill({ status: 409, json: { detail: "the incident is resolved; reopen it first" } }));
    await page.getByTestId("wf-ack").click();
    await expect(page.getByTestId("wf-error")).toContainText("reopen it first");
    await expect(page.getByTestId("wf-ack")).toBeEnabled();
  });
});

test.describe("MOCKED: investigation controls", () => {
  let tpl: any; let id = "";
  test.beforeAll(async () => {
    for (const i of (await apiJson("/incidents")).items) { const d = await apiJson(`/incidents/${i.id}/investigation`); if (d.status === "completed") { tpl = d; id = i.id; break; } }
  });
  const fu = (o: any) => ({ incident_id: id, rounds_used: 1, max_rounds: 3, can_continue: false, can_retry: false, hold: null, blocked_reason: null, after_round: 1, pending: [], rejected: [], ...o });
  async function mock(page: Page, f: any) {
    const holds: string[] = []; let posts = 0; let cur = f;
    await page.route(`**/api/v1/incidents/${id}/investigation`, (r) => r.fulfill({ json: { ...tpl, incident_id: id, status: "completed", in_progress: false } }));
    await page.route(`**/api/v1/incidents/${id}/investigation/follow-up`, (r) => { if (r.request().method() === "POST") { posts++; return r.fulfill({ status: 202, json: { status: "started" } }); } return r.fulfill({ json: cur }); });
    await page.route(`**/api/v1/incidents/${id}/investigation/hold`, (r) => { const a = r.request().postDataJSON().action; holds.push(a); cur = fu({ can_continue: a === "resume", hold: a === "resume" ? null : a === "defer" ? "deferred" : "stopped", pending: cur.pending, blocked_reason: a === "resume" ? null : "held" }); return r.fulfill({ json: { investigation_hold: cur.hold } }); });
    return { holds, posts: () => posts };
  }
  const pending = [{ service: "checkoutservice", source: "loki", contains: "deadline", reason: "see whether calls time out downstream" }];

  test("defer, resume and stop send the matching action and change what is offered", async ({ page }) => {
    test.skip(!tpl, "needs a completed investigation");
    const m = await mock(page, fu({ can_continue: true, pending }));
    await page.goto(`/incidents/${id}`); await settle(page);
    await page.getByTestId("hold-defer").click();
    await expect(page.getByTestId("follow-up")).toContainText("Deferred: nothing will be fetched until you resume.");
    await expect(page.getByTestId("fetch-followup")).toHaveCount(0);
    await page.getByTestId("hold-resume").click();
    await expect(page.getByTestId("fetch-followup")).toBeVisible();
    await page.getByTestId("hold-stop").click();
    await expect(page.getByTestId("follow-up")).toContainText("Stopped by you");
    expect(m.holds).toEqual(["defer", "resume", "stop"]);
  });

  test("when Gemini failed after the evidence was fetched, Retry is offered and posts once", async ({ page }) => {
    test.skip(!tpl, "needs a completed investigation");
    const m = await mock(page, fu({ can_retry: true, blocked_reason: "Gemini did not answer the last follow-up; the evidence was fetched and is kept. Retry asks Gemini again." }));
    await page.goto(`/incidents/${id}`); await settle(page);
    await expect(page.getByTestId("follow-up-retry")).toContainText("evidence was fetched and is kept");
    await page.getByTestId("retry-followup").click();
    await expect.poll(() => m.posts()).toBe(1);
  });
});
