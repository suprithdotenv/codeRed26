/* eslint-disable @typescript-eslint/no-explicit-any -- the checks read untyped JSON straight from the API */
import { test, expect } from "@playwright/test";
import { apiJson, noHorizontalOverflow, settle, watch } from "./helpers";

// Phase 7: horizontal dependency map, investigation workspace, shake, separate Experiments workspace.
// LIVE tests use the real app, cluster, API and the Gemini results already stored for real incidents.
// MOCKED tests feed the page fixed API responses to reach states the healthy system is not in (a new alert arriving, a running investigation,
// a missing key). A MOCKED test is never evidence that an integration works.

/** The first OPEN incident (the Overview only shows open ones) whose investigation is in `status`. */
/** `validated`: only an investigation TRACE accepts (nothing contradicted, no invented references, a named service); the map draws nothing for a rejected one, by design. */
async function incidentWith(status: string, validated = false) {
  const items = (await apiJson("/incidents")).items.filter((i: any) => !["resolved", "rejected"].includes(i.status));
  for (const i of items) {
    const d = await apiJson(`/incidents/${i.id}/investigation`);
    if (d.status !== status) continue;
    const v = d.verification_summary; const top = d.hypotheses?.[0];
    if (validated && (!top?.service || !v || v.contradicted > 0 || v.invented_references > 0)) continue;
    return { id: i.id as string, inv: d };
  }
  return null;
}

test.describe("LIVE: horizontal dependency map", () => {
  test("flows left to right, matches the API topology, nodes never overlap", async ({ page }) => {
    const problems = watch(page);
    await page.goto("/"); await settle(page);
    await expect(page.getByTestId("dep-map")).toBeVisible();
    const topo = await apiJson("/topology");
    await expect(page.getByTestId("dep-node")).toHaveCount(topo.nodes.length);
    await expect(page.getByTestId("dep-edge")).toHaveCount(topo.edges.length);
    const boxes: Record<string, { x: number; y: number; width: number; height: number }> = {};
    for (const n of topo.nodes) boxes[n.id] = (await page.locator(`[data-testid=dep-node][data-service=${n.id}]`).boundingBox())!;
    for (const e of topo.edges) expect(boxes[e.source].x, `${e.source} left of ${e.target}`).toBeLessThan(boxes[e.target].x);
    const ids = Object.keys(boxes);
    for (let a = 0; a < ids.length; a++) for (let b = a + 1; b < ids.length; b++) {
      const p = boxes[ids[a]], q = boxes[ids[b]];
      const overlap = p.x < q.x + q.width && q.x < p.x + p.width && p.y < q.y + q.height && q.y < p.y + p.height;
      expect(overlap, `${ids[a]} overlaps ${ids[b]}`).toBe(false);
    }
    await noHorizontalOverflow(page);
    expect(problems).toEqual([]);
  });

  test("zoom in/out, fit and drag-to-pan work", async ({ page }) => {
    await page.goto("/"); await settle(page);
    const map = page.getByTestId("dep-map"), canvas = page.getByTestId("dep-canvas");
    const z0 = Number(await map.getAttribute("data-zoom"));
    await page.getByTestId("zoom-in").click();
    expect(Number(await map.getAttribute("data-zoom"))).toBeGreaterThan(z0);
    await page.getByTestId("zoom-out").click(); await page.getByTestId("zoom-out").click();
    expect(Number(await map.getAttribute("data-zoom"))).toBeLessThan(z0);
    const before = await canvas.boundingBox();
    const m = (await map.boundingBox())!;
    await page.mouse.move(m.x + 30, m.y + m.height - 20); await page.mouse.down(); await page.mouse.move(m.x + 90, m.y + m.height - 60, { steps: 5 }); await page.mouse.up();
    const after = await canvas.boundingBox();
    expect(Math.abs(after!.x - before!.x) + Math.abs(after!.y - before!.y)).toBeGreaterThan(20);
    await page.getByTestId("zoom-fit").click();
    // Fit shows the whole graph: inside the map box, and never larger than the starting zoom (a narrow screen starts at a readable zoom instead of fully fitted)
    expect(Number(await map.getAttribute("data-zoom"))).toBeLessThanOrEqual(z0 + 0.01);
    const cb = (await canvas.boundingBox())!, mb = (await map.boundingBox())!;
    expect(cb.x).toBeGreaterThanOrEqual(mb.x - 1); expect(cb.x + cb.width).toBeLessThanOrEqual(mb.x + mb.width + 1);
    expect(cb.y).toBeGreaterThanOrEqual(mb.y - 1); expect(cb.y + cb.height).toBeLessThanOrEqual(mb.y + mb.height + 1);
  });

  test("node positions inside the map do not move across several polls", async ({ page }) => {
    await page.goto("/"); await settle(page);
    const snap = () => page.getByTestId("dep-node").evaluateAll((els) => { const c = document.querySelector("[data-testid=dep-canvas]")!.getBoundingClientRect(); return els.map((e) => { const r = e.getBoundingClientRect(); return [e.getAttribute("data-service"), Math.round(r.x - c.x), Math.round(r.y - c.y)]; }); });
    const first = await snap();
    let seen = 0; page.on("response", (r) => { if (r.url().endsWith("/topology")) seen++; });
    await page.waitForTimeout(34_000);
    expect(seen).toBeGreaterThanOrEqual(2);
    expect(await snap()).toEqual(first);
  });

  test("before Gemini has investigated, no service is marked as origin or affected", async ({ page }) => {
    const ni = await incidentWith("not_started"); test.skip(!ni, "no incident without an investigation");
    await page.goto(`/?i=${ni!.id}`); await settle(page);
    await expect(page.getByTestId("main-incident")).toHaveAttribute("data-incident", ni!.id);
    const roles = await page.getByTestId("dep-node").evaluateAll((els) => els.map((e) => e.getAttribute("data-role")));
    expect(roles.every((r) => r === "none")).toBe(true);
    await expect(page.getByTestId("dep-no-conclusion")).toBeVisible();
    await expect(page.getByTestId("main-conclusion")).toHaveCount(0);
    await expect(page.getByTestId("dep-map")).not.toContainText(/Suspected origin|Confirmed root cause|Likely origin/);
    expect(await page.locator("[data-testid=dep-edge][data-hot=true]").count()).toBe(0);
  });

  test("after a completed Gemini investigation the origin and affected services come from its answer, and red arrows join only marked services", async ({ page }) => {
    const done = await incidentWith("completed", true); test.skip(!done, "no validated completed investigation");
    const top = done!.inv.hypotheses[0];
    const topo = await apiJson("/topology"); const ids = new Set(topo.nodes.map((n: any) => n.id));
    await page.goto(`/?i=${done!.id}`); await settle(page);
    if (top.service && ids.has(top.service)) {
      await expect(page.locator(`[data-testid=dep-node][data-service=${top.service}]`)).toHaveAttribute("data-role", "origin");
      await expect(page.getByTestId("dep-fault-path")).toContainText("Gemini");
    }
    for (const a of top.affected_services ?? []) if (ids.has(a) && a !== top.service) await expect(page.locator(`[data-testid=dep-node][data-service=${a}]`)).toHaveAttribute("data-role", "affected");
    const marked = new Set(await page.locator("[data-testid=dep-node]:not([data-role=none])").evaluateAll((els) => els.map((e) => e.getAttribute("data-service")!)));
    const hot = await page.locator("[data-testid=dep-edge][data-hot=true]").evaluateAll((els) => els.map((e) => e.getAttribute("data-edge")!));
    for (const k of hot) { const [s, t] = k.split(">"); expect(marked.has(s) && marked.has(t), k).toBe(true); }
    // never hard-coded: exactly one origin and it is what the API says
    expect(await page.locator("[data-testid=dep-node][data-role=origin]").count()).toBe(top.service && ids.has(top.service) ? 1 : 0);
  });

  test("MOCKED: an uncertain Gemini answer is shown as a hypothesis with its uncertainty", async ({ page }) => {
    const done = await incidentWith("completed", true); test.skip(!done, "no validated completed investigation");
    const inv = { ...done!.inv, hypotheses: [{ ...done!.inv.hypotheses[0], uncertainty: "Logs were empty." }, ...done!.inv.hypotheses.slice(1)] };
    await page.route(`**/incidents/${done!.id}/investigation`, (r) => r.fulfill({ json: inv }));
    await page.goto(`/?i=${done!.id}`); await settle(page);
    await expect(page.getByTestId("dep-uncertainty")).toContainText("Logs were empty");
    await expect(page.getByTestId("dep-fault-path")).toContainText("not confirmed");
  });
});

test.describe("alert shake", () => {
  const base = { kind: "alert", severity: "critical", incident_id: "INC-900", detail: "mocked" };
  async function mockOverview(page: any, lists: any[][]) {
    const real = await apiJson("/overview"); let n = 0;
    await page.route("**/api/v1/overview", (r: any) => r.fulfill({ json: { ...real, recent_activity: lists[Math.min(n++, lists.length - 1)] } }));
  }
  const a1 = { ...base, at: "2026-12-10T10:00:00Z", title: "svc-a · error_rate" };
  const a2 = { ...base, at: "2026-12-10T10:05:00Z", title: "svc-b · error_rate", incident_id: "INC-901" };

  test("MOCKED: the first load shakes nothing; a NEW alert shakes once, only that box, then stops; an unchanged poll does not restart it", async ({ page }) => {
    await mockOverview(page, [[a1], [a1], [a2, a1], [a2, a1]]);
    await page.goto("/"); await settle(page);
    const items = page.getByTestId("recent-alert");
    await expect(items).toHaveCount(1);
    await expect(items.first()).toHaveAttribute("data-new", "false");
    await expect(page.locator("[data-testid=recent-alert].alert-shake")).toHaveCount(0);
    // the 3rd response (second poll) carries the new alert
    await expect(page.locator("[data-testid=recent-alert][data-new=true]")).toHaveCount(1, { timeout: 40_000 });
    await expect(page.locator("[data-testid=recent-alert][data-new=true]")).toContainText("svc-b");
    await expect(page.locator("[data-testid=recent-alert].alert-shake")).toHaveCount(1);
    expect(await page.locator("main").evaluate((m) => m.classList.contains("alert-shake"))).toBe(false);   // not the whole page
    await expect(page.locator("[data-testid=recent-alert][data-new=true]")).toHaveCount(0, { timeout: 4_000 });   // stops after about a second
    await page.waitForTimeout(16_000);                                                                               // another poll, same ids
    await expect(page.locator("[data-testid=recent-alert][data-new=true]")).toHaveCount(0);
  });

  test("MOCKED: reduced motion removes the animation", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await mockOverview(page, [[a1], [a2, a1]]);
    await page.goto("/"); await settle(page);
    await expect(page.locator("[data-testid=recent-alert][data-new=true]")).toHaveCount(1, { timeout: 40_000 });
    const name = await page.locator("[data-testid=recent-alert][data-new=true]").evaluate((e) => getComputedStyle(e).animationName);
    expect(name).toBe("none");
  });
});

test.describe("LIVE: incident page investigation workspace", () => {
  test("the investigation is on the same page, there is no Investigation tab, and the summary shows the incident facts", async ({ page }) => {
    const ni = await incidentWith("not_started"); test.skip(!ni, "no incident without an investigation");
    await page.goto(`/incidents/${ni!.id}`); await settle(page);
    await expect(page.getByTestId("incident-summary")).toBeVisible();
    await expect(page.getByTestId("inv-workspace")).toBeVisible();
    await expect(page.getByRole("tab", { name: /^Investigation/ })).toHaveCount(0);
    await expect(page.getByTestId("evidence-selector")).toBeVisible();
    await expect(page.getByTestId("send-evidence")).toContainText("Investigate with Gemini");
    await expect(page.getByTestId("inv-root-cause")).toHaveCount(0);      // no conclusion before an investigation
    await expect(page.getByTestId("no-conclusion-yet")).toBeVisible();
    const src = await apiJson(`/incidents/${ni!.id}/evidence/sources`);
    for (const s of src.sources) await expect(page.getByTestId("summary-sources")).toContainText(s.records > 0 ? String(s.records) : (s.status_text ?? "no matching records").replace(/^No matching records$/, "no matching records"));
  });

  test("MOCKED: choosing only Logs sends exactly that source to the backend", async ({ page }) => {
    const ni = await incidentWith("not_started"); test.skip(!ni, "no incident without an investigation");
    let body: any = null;
    await page.route(`**/incidents/${ni!.id}/investigate`, (r) => { body = JSON.parse(r.request().postData() || "{}"); return r.fulfill({ status: 409, json: { detail: "intercepted by the test" } }); });
    await page.goto(`/incidents/${ni!.id}`); await settle(page);
    const src = await apiJson(`/incidents/${ni!.id}/evidence/sources`);
    const one = src.sources.find((s: any) => s.records > 0 && s.usable)?.source as string; test.skip(!one, "no source with records");
    await page.getByTestId("clear-all").click();
    await page.getByTestId(`check-${one}`).check();
    await page.getByTestId("send-evidence").click();
    await expect.poll(() => body).not.toBeNull();
    expect(body).toEqual({ sources: [one] });
  });

  test("MOCKED: a running investigation shows real stages, no percentage, and Gemini as the current step", async ({ page }) => {
    const done = await incidentWith("completed"); test.skip(!done, "no completed investigation");
    const round = { ...done!.inv.rounds[done!.inv.rounds.length - 1], status: "running", sources: ["kubernetes"], evidence_sent: 5 };
    await page.route(`**/incidents/${done!.id}/investigation`, (r) => r.fulfill({ json: { ...done!.inv, status: "running", hypotheses: [], claims: [], rounds: [round] } }));
    await page.goto(`/incidents/${done!.id}`); await settle(page);
    const p = page.getByTestId("inv-progress");
    await expect(p).toBeVisible();
    await expect(p.getByTestId("inv-stage")).toHaveCount(6);
    await expect(p.locator("[data-stage='4']")).toHaveAttribute("data-state", "current");
    await expect(p.locator("[data-stage='5']")).toHaveAttribute("data-state", "waiting");
    await expect(p.locator("[data-stage='6']")).toHaveAttribute("data-state", "waiting");
    expect(await p.innerText()).not.toMatch(/\d+\s?%/);
  });

  test("MOCKED: a failed investigation shows the error, not a result", async ({ page }) => {
    const done = await incidentWith("completed"); test.skip(!done, "no completed investigation");
    const round = { ...done!.inv.rounds[done!.inv.rounds.length - 1], status: "ai_unavailable", error: "Gemini returned HTTP 503" };
    await page.route(`**/incidents/${done!.id}/investigation`, (r) => r.fulfill({ json: { ...done!.inv, status: "unavailable", hypotheses: [], claims: [], rounds: [round] } }));
    await page.goto(`/incidents/${done!.id}`); await settle(page);
    await expect(page.getByText("The AI investigation could not run")).toBeVisible();
    await expect(page.getByText("Gemini returned HTTP 503").first()).toBeVisible();
    await expect(page.getByTestId("inv-root-cause")).toHaveCount(0);
  });

  test("a completed investigation renders the report: sections A to I, evidence tabs and a verdict that matches the data", async ({ page }) => {
    const done = await incidentWith("completed"); test.skip(!done, "no completed investigation");
    const top = done!.inv.hypotheses[0];
    await page.goto(`/incidents/${done!.id}`); await settle(page);
    await page.getByTestId("toggle-detail").click();        // the report opens as a summary; these sections are the detailed report
    await expect(page.getByTestId("inv-root-cause")).toContainText(top.cause);
    await expect(page.getByTestId("rc-confidence")).toContainText(new RegExp(top.confidence, "i"));
    await expect(page.getByTestId("inv-root-cause")).toContainText(/Hypothesis, not confirmed|Confirmed by an engineer|Cause not established|Inconclusive|Contradicted by evidence/);
    await expect(page.getByTestId("impact")).toBeVisible();
    await expect(page.getByTestId("report-headline")).toHaveText(top.cause);
    for (const t of ["sec-summary", "inv-root-cause", "sec-evidence", "sec-propagation", "impact", "sec-alternatives", "sec-gaps", "sec-actions", "sec-recovery"]) await expect(page.getByTestId(t)).toBeVisible();
    await expect(page.getByTestId("at-a-glance")).toContainText("What happened");
    await expect(page.getByTestId("report-rounds")).toContainText(`of 3`);
    const ev = (await apiJson(`/incidents/${done!.id}/evidence`)).evidence as any[];
    const idx = new Map(ev.map((e) => [e.evidence_id, e]));
    const cited = new Set<string>(done!.inv.hypotheses.flatMap((h: any) => [...h.supporting_evidence, ...h.contradicting_evidence]));
    done!.inv.claims.forEach((c: any) => c.evidence_ids.forEach((e: string) => cited.add(e)));
    for (const [tab, src] of [["Metrics", "prometheus"], ["Logs", "loki"], ["Traces", "jaeger"], ["Kubernetes events", "kubernetes"]] as const) {
      const want = [...cited].filter((e) => idx.get(e)?.source === src);
      await page.getByRole("tab", { name: new RegExp(`^${tab}`) }).click();
      await expect(page.getByTestId("inv-evidence")).toHaveCount(want.length);
      for (const e of want) await expect(page.getByTestId("inv-evidence-list")).toContainText(e);
    }
    await expect(page.getByRole("link", { name: "Open the engineer review" })).toBeVisible();
  });

  test("MOCKED: a missing Gemini key shows BLOCKED and Investigate is disabled", async ({ page }) => {
    const ni = await incidentWith("not_started"); test.skip(!ni, "no incident without an investigation");
    const src = await apiJson(`/incidents/${ni!.id}/evidence/sources`);
    await page.route(`**/incidents/${ni!.id}/evidence/sources`, (r) => r.fulfill({ json: { ...src, gemini: { available: false, detail: "TRACE_GEMINI_API_KEY is not set", model: null } } }));
    await page.goto(`/incidents/${ni!.id}`); await settle(page);
    await expect(page.getByTestId("gemini-blocked")).toContainText("BLOCKED");
    await expect(page.getByTestId("send-evidence")).toBeDisabled();
  });
});

test.describe("LIVE: Overview is lean", () => {
  test("shows health, incident, map and recent alerts; links to the removed panels' new homes", async ({ page }) => {
    await page.goto("/"); await settle(page);
    await expect(page.getByRole("region", { name: "Key figures" })).toBeVisible();
    await expect(page.getByTestId("main-incident")).toBeVisible();
    await expect(page.getByText("Recent alerts", { exact: true })).toBeVisible();
    await page.goto("/monitoring"); await settle(page);
    for (const t of ["Detection activity", "Recovery activity"]) await expect(page.getByText(t, { exact: true }).first()).toBeVisible();
    await page.goto("/system"); await settle(page);
    await expect(page.getByText("Telemetry sources", { exact: true }).first()).toBeVisible();
  });
});

test.describe("LIVE: Experiments workspace", () => {
  test("Experiments is not one of the investigation categories; it is its own entry in the sidebar", async ({ page, viewport }) => {
    test.skip((viewport?.width ?? 0) < 1024, "the sidebar is a drawer below lg; the page itself is covered below");
    await page.goto("/"); await settle(page);
    const nav = page.getByRole("complementary", { name: "Sidebar" });
    await expect(nav.getByRole("link", { name: "Experiments" })).toHaveCount(1);
    for (const c of ["Observe", "Investigate", "System"]) await expect(nav.getByRole("button", { name: c, exact: true })).toHaveCount(1);
    await expect(nav.getByRole("button", { name: "Experiment", exact: true })).toHaveCount(0);
    await nav.getByRole("link", { name: "Experiments" }).click();
    await expect(page).toHaveURL(/\/admin/);
  });

  test("the Experiments page uses cards and sliders, not dropdowns", async ({ page }) => {
    await page.goto("/admin"); await settle(page);
    await expect(page.getByTestId("scenario-card")).toHaveCount(5);
    await page.getByRole("radio", { name: /Network latency/ }).click();
    await expect(page.getByTestId("scenario-config")).toBeVisible();
    await expect(page.getByTestId("target-card").first()).toBeVisible();
    await expect(page.getByTestId("scenario-config").locator("select")).toHaveCount(0);
    await page.locator("[data-testid=target-card][data-target=frontend]").click();
    await page.getByTestId("duration-preset").nth(1).click();
    await expect(page.getByTestId("config-summary")).toContainText("frontend");
    await expect(page.getByTestId("config-summary")).toContainText("Network latency");
    await expect(page.getByRole("button", { name: "Review and inject" })).toBeEnabled();
  });

  test("history is preserved", async ({ page }) => {
    const hist = await apiJson("/admin/experiments");
    await page.goto("/admin?tab=history"); await settle(page);
    await expect(page.getByRole("tab", { name: /^History/ })).toContainText(String(hist.items.length));
  });
});
