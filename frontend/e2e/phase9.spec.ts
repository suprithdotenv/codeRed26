/* eslint-disable @typescript-eslint/no-explicit-any -- the checks read untyped JSON straight from the API */
import { test, expect, type Page } from "@playwright/test";
import { apiJson, settle } from "./helpers";

// Follow-up investigation and remediation approval.
// MOCKED: the investigation, follow-up and remediation responses are served by the test so each state can be reached (a round that
// wants evidence, a running step, the round limit, a refused request). They prove the PAGE's behaviour. The backend protocol is proven
// by backend/tests/test_follow_up.py (also mocked Gemini); live Gemini was not driven through a follow-up round (see the audit).

let tpl: any; let incId = "";
test.beforeAll(async () => {
  for (const i of (await apiJson("/incidents")).items) {
    const d = await apiJson(`/incidents/${i.id}/investigation`);
    if (d.status === "completed" && d.verification_summary) { tpl = d; incId = i.id; break; }
  }
});

const round = (n: number, requests: any[] = []) => ({ ...tpl.rounds[0], round: n, status: "completed", reasoning_status: "investigating", evidence_requests: requests });
const ask = (extra: any = {}) => ({ request: { source: "loki", service: "checkoutservice", contains: "deadline", reason: "see whether calls time out downstream" }, accepted: true, reason: "accepted", executed: false, ...extra });

async function mockFollowUp(page: Page, o: { used: number; can: boolean; pending?: any[]; rejected?: any[]; blocked?: string | null; rounds?: any[]; running?: boolean; postStatus?: number }) {
  const st = { used: o.used, running: !!o.running, posts: 0 };
  await page.route(`**/api/v1/incidents/${incId}/investigation`, (r) => r.fulfill({ json: { ...tpl, incident_id: incId, status: "completed", in_progress: st.running, rounds: o.rounds ?? [round(1, [ask()])] } }));
  await page.route(`**/api/v1/incidents/${incId}/investigation/follow-up`, async (r) => {
    if (r.request().method() === "POST") {
      st.posts++;
      if (o.postStatus && o.postStatus >= 400) return r.fulfill({ status: o.postStatus, json: { detail: "an investigation step is already running" } });
      st.running = true;
      return r.fulfill({ status: 202, json: { status: "started", next_round: st.used + 1, max_rounds: 3 } });
    }
    await r.fulfill({ json: { incident_id: incId, rounds_used: st.used, max_rounds: 3, can_continue: o.can, blocked_reason: o.blocked ?? null, after_round: st.used,
      pending: o.pending ?? [{ service: "checkoutservice", source: "loki", contains: "deadline", reason: "see whether calls time out downstream" }], rejected: o.rejected ?? [] } });
  });
  return st;
}

test.describe("MOCKED: Gemini follow-up on the incident page", () => {
  test.skip(() => !tpl, "needs one completed investigation to clone");

  test("shows what Gemini asks for and why, the round counter, and a fetch action", async ({ page }) => {
    await mockFollowUp(page, { used: 1, can: true });
    await page.goto(`/incidents/${incId}`); await settle(page);
    const fu = page.getByTestId("follow-up");
    await expect(fu.getByTestId("round-indicator")).toHaveText("Round 1 of 3");
    await expect(fu.getByTestId("pending-request")).toContainText("Loki logs containing “deadline”");
    await expect(fu.getByTestId("pending-request")).toContainText("Why: see whether calls time out downstream");
    await expect(fu.getByTestId("fetch-followup")).toBeEnabled();
    await expect(fu.getByTestId("round-item")).toContainText("Not fetched yet");     // never claims evidence was fetched before the backend confirms
  });

  test("clicking fetch posts once, shows Gemini is investigating with an animated ellipsis, and cannot be double-submitted", async ({ page }) => {
    const st = await mockFollowUp(page, { used: 1, can: true });
    await page.goto(`/incidents/${incId}`); await settle(page);
    await page.getByTestId("fetch-followup").dblclick();
    await expect(page.getByTestId("follow-up-running")).toContainText("Gemini is investigating");
    await expect(page.getByTestId("ellipsis")).toBeVisible();
    await expect(page.getByTestId("fetch-followup")).toHaveCount(0);
    expect(st.posts).toBe(1);
  });

  test("a finished follow-up shows the retrieved evidence IDs and the new round", async ({ page }) => {
    await mockFollowUp(page, { used: 2, can: true, rounds: [round(1, [ask({ executed: true, records: 3, evidence_ids: ["EV-101", "EV-102", "EV-103"] })]), round(2, [ask({ request: { source: "jaeger", service: "checkoutservice", reason: "look at slow spans downstream" } })])],
      pending: [{ service: "checkoutservice", source: "jaeger", errors_only: true, reason: "look at slow spans downstream" }] });
    await page.goto(`/incidents/${incId}`); await settle(page);
    await expect(page.getByTestId("round-indicator")).toHaveText("Round 2 of 3");
    await expect(page.getByTestId("round-item")).toHaveCount(2);
    await expect(page.getByTestId("round-item").first()).toContainText("Retrieved 3 record(s): EV-101, EV-102, EV-103");
  });

  test("at the round limit nothing more can be fetched and the reason is stated", async ({ page }) => {
    await mockFollowUp(page, { used: 3, can: false, blocked: "the round limit (3) has been reached", pending: [] });
    await page.goto(`/incidents/${incId}`); await settle(page);
    await expect(page.getByTestId("round-indicator")).toHaveText("Round 3 of 3");
    await expect(page.getByTestId("follow-up-closed")).toContainText("round limit (3)");
    await expect(page.getByTestId("fetch-followup")).toHaveCount(0);
  });

  test("a request the backend refused is shown as refused, not as fetched", async ({ page }) => {
    await mockFollowUp(page, { used: 1, can: false, blocked: "Gemini asked for no evidence the backend could accept", pending: [],
      rounds: [round(1, [ask({ accepted: false, reason: "source 'kubectl' is not allowed" })])], rejected: [{ request: {}, reason: "source 'kubectl' is not allowed" }] });
    await page.goto(`/incidents/${incId}`); await settle(page);
    await expect(page.getByTestId("round-item")).toContainText("Refused by the backend");
    await expect(page.getByTestId("follow-up")).toContainText("refused by the backend");
  });

  test("a rejected POST shows the error and offers a retry; the button is not left disabled", async ({ page }) => {
    await mockFollowUp(page, { used: 1, can: true, postStatus: 409 });
    await page.goto(`/incidents/${incId}`); await settle(page);
    await page.getByTestId("fetch-followup").click();
    await expect(page.getByTestId("follow-up-error")).toContainText("already running");
    await expect(page.getByTestId("fetch-followup")).toBeEnabled();
  });
});

const rem = (o: any = {}) => ({ id: 77, action: "Restart checkoutservice", rationale: "Rolling restart clears the stuck workers", supporting_evidence: ["EV-004", "EV-009"], risks: ["brief capacity drop"], expected_outcome: "error rate returns below 1%",
  command: "kubectl rollout restart deployment/checkoutservice -n online-boutique", dry_run: { would: "restart 1 deployment", current: { replicas: 1 }, checks: [{ check: "namespace", pass: true, detail: "ok" }] },
  safety_verdict: "allowed", safety_reasons: [], status: "proposed", source: "gemini", created_at: new Date().toISOString(), ...o });

test.describe("MOCKED: remediation approval workspace", () => {
  async function open(page: Page, detailOver: any = { engineer_decision: "confirm" }) {
    const posts: any[] = [];
    const detail = await apiJson(`/incidents/${incId || (await apiJson("/incidents")).items[0].id}`);
    const id = detail.id;
    await page.route(`**/api/v1/incidents/${id}`, (r) => r.fulfill({ json: { ...detail, ...detailOver } }));
    await page.route(`**/api/v1/incidents/${id}/remediations`, (r) => r.fulfill({ json: [rem()] }));
    await page.route(`**/api/v1/incidents/${id}/remediations/77/decision`, (r) => { posts.push(r.request().postDataJSON()); return r.fulfill({ json: rem({ status: posts.at(-1).decision === "approve" ? "approved" : posts.at(-1).decision === "reject" ? "rejected" : "proposed" }) }); });
    await page.goto(`/incidents/${id}?tab=response`); await settle(page);
    return posts;
  }

  test("shows the proposed change, current config, evidence, risks, rollback and the four stages", async ({ page }) => {
    await open(page);
    const c = page.getByTestId("remediation-card");
    for (const t of ["Restart checkoutservice", "Current configuration", "replicas", "EV-004, EV-009", "brief capacity drop", "error rate returns below 1%", "No rollback plan was provided"]) await expect(c).toContainText(t);
    await expect(c.getByTestId("rem-command")).toContainText("rollout restart deployment/checkoutservice");
    await expect(c.getByTestId("rem-stages").locator("li")).toHaveCount(4);
  });

  test("approval needs an explicit confirmation that states TRACE will not run it", async ({ page }) => {
    const posts = await open(page);
    await page.getByTestId("rem-approve").click();
    expect(posts).toHaveLength(0);                                              // clicking Approve only opens the confirmation
    await expect(page.getByTestId("rem-confirm")).toContainText("TRACE will not run this");
    await page.getByRole("button", { name: "Cancel" }).click();
    expect(posts).toHaveLength(0);
    await page.getByTestId("rem-approve").click();
    await page.getByTestId("rem-confirm-approve").click();
    await expect.poll(() => posts.length).toBe(1);
    expect(posts[0].decision).toBe("approve");
  });

  test("reject, defer and request-more-evidence record the matching decision without approving", async ({ page }) => {
    const posts = await open(page);
    await page.getByTestId("rem-defer").click();
    await expect.poll(() => posts.length).toBe(1);
    await page.getByTestId("rem-more").click();
    await expect.poll(() => posts.length).toBe(2);
    await page.getByTestId("rem-reject").click();
    await expect.poll(() => posts.length).toBe(3);
    expect(posts.map((p) => p.decision)).toEqual(["defer", "more_evidence", "reject"]);
  });

  test("approval is unavailable until the diagnosis is reviewed", async ({ page }) => {
    await open(page, { engineer_decision: null });
    await expect(page.getByTestId("rem-approve")).toBeDisabled();
    await expect(page.getByTestId("remediation-card")).toContainText("Confirm or correct the diagnosis first");
  });
});
