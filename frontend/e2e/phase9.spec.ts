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
      can_request_more: !o.blocked?.includes("round limit"), scope_services: ["checkoutservice", "paymentservice"], metrics: ["error_rate", "latency_p95"], window: null,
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
    await expect(fu.getByTestId("pending-request")).toContainText("see whether calls time out downstream");
    await expect(fu.getByTestId("follow-up-request")).toContainText("requesting more evidence, not giving a final diagnosis");
    await expect(fu.getByTestId("fetch-followup")).toBeEnabled();
    await expect(fu.getByTestId("round-item")).toContainText("Not fetched yet");     // never claims evidence was fetched before the backend confirms
  });

  test("clicking fetch posts once, shows Gemini is investigating with an animated ellipsis, and cannot be double-submitted", async ({ page }) => {
    const st = await mockFollowUp(page, { used: 1, can: true });
    await page.goto(`/incidents/${incId}`); await settle(page);
    await page.getByTestId("fetch-followup").click();
    await expect(page.getByTestId("fetch-plan")).toContainText("Loki logs containing “deadline”");       // exactly what will be queried is shown first
    expect(st.posts).toBe(0);                                                                           // opening the dialog sent nothing
    await page.getByTestId("confirm-fetch").dblclick();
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
    await page.getByTestId("confirm-fetch").click();
    await expect(page.getByTestId("follow-up-error")).toContainText("already running");
    await expect(page.getByTestId("fetch-followup")).toBeEnabled();
  });

  test("the engineer can request different evidence: the plan is shown, a reason is required, and the request is sent", async ({ page }) => {
    const st = await mockFollowUp(page, { used: 1, can: true });
    const sent: any[] = [];
    await page.route(`**/api/v1/incidents/${incId}/investigation/request-evidence`, (r) => { sent.push(r.request().postDataJSON()); return r.fulfill({ status: 202, json: { status: "started", accepted: [{}], refused: [] } }); });
    await page.goto(`/incidents/${incId}`); await settle(page);
    await page.getByTestId("request-different").click();
    await expect(page.getByTestId("mr-submit")).toBeDisabled();                       // no reason yet
    await page.getByTestId("mr-source-jaeger").click();
    await page.getByTestId("mr-reason").fill("check slow spans on the checkout path");
    await expect(page.getByTestId("mr-plan")).toContainText("Jaeger traces");
    await page.getByTestId("mr-submit").click();
    await expect.poll(() => sent.length).toBe(1);
    expect(sent[0].requests[0]).toMatchObject({ source: "jaeger", reason: "check slow spans on the checkout path" });
    expect(st.posts).toBe(0);
  });

  test("the round timeline shows each round, what was retrieved between rounds, and a failed round", async ({ page }) => {
    await mockFollowUp(page, { used: 2, can: false, blocked: "Gemini concluded", pending: [], rounds: [round(1, [ask({ executed: true, records: 2, evidence_ids: ["EV-201", "EV-202"] })]), round(2, []), { ...round(3), status: "ai_unavailable", error: "AI investigation unavailable: HTTP 503", hypotheses: [] }] });
    await page.goto(`/incidents/${incId}`); await settle(page);
    await expect(page.getByTestId("round-item")).toHaveCount(2);
    await expect(page.getByTestId("round-fetched")).toContainText("Evidence retrieved after round 1: 2 record(s), EV-201, EV-202");
    await expect(page.getByTestId("round-failed")).toContainText("HTTP 503");
    await expect(page.getByTestId("stage")).toHaveText("Investigation complete");
  });
});

const rem = (o: any = {}) => ({ id: 77, action: "Restart checkoutservice", rationale: "Rolling restart clears the stuck workers", supporting_evidence: ["EV-004", "EV-009"], risks: ["brief capacity drop"], expected_outcome: "error rate returns below 1%",
  command: "kubectl rollout restart deployment/checkoutservice -n online-boutique", dry_run: { would: "restart 1 deployment", current: { replicas: 1 }, checks: [{ check: "namespace", pass: true, detail: "ok" }] },
  safety_verdict: "allowed", safety_reasons: [], status: "proposed", source: "gemini", created_at: new Date().toISOString(), ...o });

test.describe("MOCKED: remediation approval workspace", () => {
  async function open(page: Page, detailOver: any = { engineer_decision: "confirm" }) {
    const posts: any[] = []; const decs: any[] = []; let cur = rem();
    const detail = await apiJson(`/incidents/${incId || (await apiJson("/incidents")).items[0].id}`);
    const id = detail.id;
    await page.route(`**/api/v1/incidents/${id}`, (r) => r.fulfill({ json: { ...detail, ...detailOver } }));
    await page.route(`**/api/v1/incidents/${id}/remediations`, (r) => r.fulfill({ json: [cur] }));
    await page.route(`**/api/v1/incidents/${id}/decisions`, (r) => r.fulfill({ json: decs }));
    await page.route(`**/api/v1/incidents/${id}/remediations/77/decision`, (r) => {
      const b = r.request().postDataJSON(); posts.push(b);
      decs.push({ id: decs.length + 1, kind: "remediation", decision: b.decision, note: b.note ?? null, corrected_cause: null, actor: "engineer", created_at: new Date().toISOString() });
      cur = rem({ status: b.decision === "approve" ? "approved" : b.decision === "reject" ? "rejected" : "proposed" });
      return r.fulfill({ json: cur });
    });
    await page.goto(`/incidents/${id}`); await settle(page);
    return posts;
  }

  test("shows the proposed change, current config, evidence, risks, rollback and the four stages", async ({ page }) => {
    await open(page);
    const c = page.getByTestId("remediation-card");
    for (const t of ["Restart checkoutservice", "Restart (potentially disruptive)", "Current versus proposed", "Deployment/checkoutservice", "EV-004", "EV-009", "brief capacity drop", "error rate returns below 1%", "nothing to undo", "Preconditions"]) await expect(c).toContainText(t);
    await expect(c.getByTestId("rem-compare")).toContainText("replaced one by one");
    await expect(c.getByTestId("rem-command")).toContainText("rollout restart deployment/checkoutservice");
    await expect(c.getByTestId("rem-stages").locator("li")).toHaveCount(5);
  });

  test("approval needs an explicit confirmation that states TRACE will not run it", async ({ page }) => {
    const posts = await open(page);
    await page.getByTestId("rem-approve").click();
    expect(posts).toHaveLength(0);                                              // clicking Approve only opens the confirmation
    await expect(page.getByTestId("rem-confirm")).toContainText("does not run the change");
    await page.getByRole("button", { name: "Cancel" }).click();
    expect(posts).toHaveLength(0);
    await page.getByTestId("rem-approve").click();
    await page.getByTestId("rem-confirm-approve").click();
    await expect.poll(() => posts.length).toBe(1);
    expect(posts[0].decision).toBe("approve");
  });

  test("defer records at once; reject needs a reason and shows it; request-more-evidence opens the evidence request", async ({ page }) => {
    const posts = await open(page);
    await page.getByTestId("rem-defer").click();
    await expect.poll(() => posts.length).toBe(1);
    await page.getByTestId("rem-reject").click();
    await expect(page.getByTestId("rem-reject-confirm")).toBeDisabled();                  // a reason is required
    await page.getByTestId("rem-reject-reason").fill("too risky during peak traffic");
    await page.getByTestId("rem-reject-confirm").click();
    await expect.poll(() => posts.length).toBe(2);
    expect(posts.map((p) => p.decision)).toEqual(["defer", "reject"]);
    expect(posts[1].note).toBe("too risky during peak traffic");
    await expect(page.getByTestId("remediation-card")).toHaveAttribute("data-status", "rejected");
    await expect(page.getByTestId("rem-decision-record")).toContainText("too risky during peak traffic");   // decision maker, time and reason are shown
    await expect(page.getByTestId("rem-decision-record")).toContainText("engineer");
    await expect(page.getByTestId("rem-approve")).toHaveCount(0);                                        // a closed recommendation offers no decision buttons
  });

  test("request more evidence opens the evidence dialog and records the decision once the request is sent", async ({ page }) => {
    const posts = await open(page);
    const sent: any[] = [];
    await page.route(/\/investigation\/request-evidence$/, (r) => { sent.push(1); return r.fulfill({ status: 202, json: { status: "started", accepted: [{}], refused: [] } }); });
    await page.route(/\/investigation\/follow-up$/, (r) => r.fulfill({ json: { incident_id: "x", rounds_used: 1, max_rounds: 3, can_continue: false, can_request_more: true, hold: null, blocked_reason: null, after_round: 1, pending: [], rejected: [], scope_services: ["checkoutservice"], metrics: ["error_rate"], window: null } }));
    await page.reload(); await settle(page);
    await page.getByTestId("rem-more").click();
    await page.getByTestId("mr-reason").fill("need the downstream logs for this window");
    await page.getByTestId("mr-submit").click();
    await expect.poll(() => sent.length).toBe(1);
    await expect.poll(() => posts.map((p) => p.decision)).toContain("more_evidence");
  });

  test("approval is unavailable until the diagnosis is reviewed", async ({ page }) => {
    await open(page, { engineer_decision: null });
    await expect(page.getByTestId("rem-approve")).toBeDisabled();
    await expect(page.getByTestId("remediation-card")).toContainText("Confirm or correct the diagnosis first");
  });
});
