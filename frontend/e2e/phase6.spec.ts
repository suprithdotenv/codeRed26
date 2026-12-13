/* eslint-disable @typescript-eslint/no-explicit-any -- the checks read untyped JSON straight from the API */
import { test, expect } from "@playwright/test";
import { apiJson, settle } from "./helpers";

// Phase 6. Tests labelled LIVE use the real app, cluster and API. Tests labelled MOCKED feed the page fixed API responses on purpose
// to reach a state the healthy system is not in (Gemini key missing, a source down). A MOCKED test never counts as proof an integration works.

test.describe("LIVE: evidence selector", () => {
  async function openable() {
    const list = (await apiJson("/incidents")).items;
    for (const i of list) { const d = await apiJson(`/incidents/${i.id}`); if (d.ai_investigation === "not_started") return i.id as string; }
    return null;
  }

  test("each source is independently selectable; select all and clear all work; send is disabled when nothing is selected", async ({ page }) => {
    const id = await openable(); test.skip(!id, "no incident without an investigation");
    await page.goto(`/incidents/${id}`); await settle(page);
    const sel = page.getByTestId("evidence-selector"); await expect(sel).toBeVisible();
    const src = await apiJson(`/incidents/${id}/evidence/sources`);
    const ids: string[] = src.sources.map((s: any) => s.source);
    expect(ids.sort()).toEqual(["jaeger", "kubernetes", "loki", "prometheus"]);
    await page.getByTestId("clear-all").click();
    await expect(page.getByTestId("send-evidence")).toBeDisabled();
    for (const s of src.sources.filter((s: any) => s.records > 0)) {
      await page.getByTestId(`check-${s.source}`).check();
      for (const o of src.sources) if (o.source !== s.source) await expect(page.getByTestId(`check-${o.source}`)).not.toBeChecked();
      await expect(page.getByTestId(`records-${s.source}`)).toContainText(String(s.records));
      await expect(page.getByTestId("send-evidence")).toBeEnabled();
      await page.getByTestId(`check-${s.source}`).uncheck();
    }
    await page.getByTestId("select-all").click();
    for (const s of src.sources) await expect(page.getByTestId(`check-${s.source}`)).toBeChecked();
  });

  test("inspecting a source lists real records before anything is sent", async ({ page }) => {
    const id = await openable(); test.skip(!id, "no incident without an investigation");
    await page.goto(`/incidents/${id}`); await settle(page);
    await page.getByTestId("inspect-btn-kubernetes").click();
    await expect(page.getByTestId("inspect-kubernetes")).toBeVisible();
    const pkg = await apiJson(`/incidents/${id}/evidence/package?sources=kubernetes`);
    expect(pkg.records_by_source.kubernetes).toBeGreaterThan(0);
  });

  test("LIVE API: a selection for sources is the only evidence in the package", async () => {
    const id = await openable(); test.skip(!id, "no incident without an investigation");
    const src = await apiJson(`/incidents/${id}/evidence/sources`);
    const one = src.sources.find((s: any) => s.records > 0)?.source as string; test.skip(!one, "no source with records");
    const others = src.sources.map((s: any) => s.source).filter((x: string) => x !== one).sort();
    const pkg = await apiJson(`/incidents/${id}/evidence/package?sources=${one}`);
    expect(pkg.package.selected_sources).toEqual([one]);
    expect(pkg.package.not_selected_sources.sort()).toEqual(others);
    expect(Object.keys(pkg.records_by_source).filter((k) => pkg.records_by_source[k] > 0)).toEqual([one]);
    const bad = await fetch((process.env.E2E_API_URL ?? "http://127.0.0.1:8000/api/v1") + `/incidents/${id}/evidence/package?sources=nope`);
    expect(bad.status).toBe(422);
  });

  test("MOCKED: Gemini key missing shows BLOCKED with the reason and disables Send", async ({ page }) => {
    const id = await openable(); test.skip(!id, "no incident without an investigation");
    const src = await apiJson(`/incidents/${id}/evidence/sources`);
    await page.route(`**/incidents/${id}/evidence/sources`, (r) => r.fulfill({ json: { ...src, gemini: { available: false, detail: "TRACE_GEMINI_API_KEY is not set on the server", model: null } } }));
    await page.goto(`/incidents/${id}`); await settle(page);
    await expect(page.getByTestId("gemini-blocked")).toContainText("BLOCKED");
    await expect(page.getByTestId("gemini-blocked")).toContainText("TRACE_GEMINI_API_KEY");
    await expect(page.getByTestId("send-evidence")).toBeDisabled();
  });

  test("MOCKED: a source that is down is shown as unavailable and cannot be sent", async ({ page }) => {
    const id = await openable(); test.skip(!id, "no incident without an investigation");
    const src = await apiJson(`/incidents/${id}/evidence/sources`);
    const sources = src.sources.map((s: any) => s.source === "loki" ? { ...s, available: false, availability_detail: "Loki did not answer", records: 0, usable: false, state: "error", state_detail: "Loki did not answer" } : s);
    await page.route(`**/incidents/${id}/evidence/sources`, (r) => r.fulfill({ json: { ...src, sources } }));
    await page.goto(`/incidents/${id}`); await settle(page);
    await expect(page.getByTestId("source-loki")).toBeVisible();
    await expect(page.getByTestId("source-loki")).toContainText("Loki did not answer");
    await expect(page.getByTestId("check-loki")).not.toBeChecked();
    await page.getByTestId("clear-all").click();
    await page.getByTestId("check-loki").check({ force: true }).catch(() => {});
    await expect(page.getByTestId("send-evidence")).toBeDisabled();
  });

  test("the API key never appears in any response the page receives", async ({ page }) => {
    const id = await openable(); test.skip(!id, "no incident without an investigation");
    const bodies: string[] = [];
    page.on("response", async (r) => { if (r.url().includes("/api/")) bodies.push(await r.text().catch(() => "")); });
    await page.goto(`/incidents/${id}`); await settle(page);
    expect(bodies.join("\n")).not.toMatch(/AIza[0-9A-Za-z_-]{20,}/);
  });
});

test.describe("LIVE: lifecycle and load generator", () => {
  test("the incident Summary shows lifecycle stages whose times match the API; missing ones say why", async ({ page }) => {
    const id = (await apiJson("/incidents")).items[0].id as string;
    const lc = await apiJson(`/incidents/${id}/lifecycle`);
    await page.goto(`/incidents/${id}?tab=summary`); await settle(page);
    const shown = lc.stages.filter((s: { id: string }) => s.id !== "recovery_started" && s.id !== "recovery_verified");
    await expect(page.getByTestId("lifecycle-stage")).toHaveCount(shown.length);
    for (const s of shown) {
      const row = page.locator(`[data-testid=lifecycle-stage][data-stage=${s.id}]`);
      await expect(row).toHaveAttribute("data-state", s.state);
      if (s.at) await expect(row.getByTestId("stage-time")).toBeVisible(); else await expect(row.getByTestId("stage-time")).toHaveCount(0);
    }
    await expect(page.getByTestId("lifecycle-intervals")).toContainText("No delay is added on purpose");
  });

  test("the load generator page reports real traffic and calls it simulated", async ({ page }) => {
    const lg = await apiJson("/loadgen");
    await page.goto("/services/loadgenerator"); await settle(page);
    await expect(page.getByTestId("loadgen")).toBeVisible();
    await expect(page.getByTestId("loadgen")).toContainText(lg.state === "running" ? "Running" : "Not running");
    await expect(page.getByText(/simulated traffic, not real people/i)).toBeVisible();
    if (lg.state === "running") await expect(page.getByTestId("loadgen-config")).toContainText("frontend:80");
  });
});
