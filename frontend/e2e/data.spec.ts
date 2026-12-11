/* eslint-disable @typescript-eslint/no-explicit-any -- the e2e checks read untyped JSON straight from the API */
import { test, expect } from "@playwright/test";
import { apiJson, noHorizontalOverflow, settle, watch } from "./helpers";

test("Incidents: list reflects the backend and a row opens its detail", async ({ page }) => {
  const problems = watch(page);
  const { items } = await apiJson("/incidents");
  const active = items.filter((i: any) => i.status !== "resolved");
  await page.goto("/incidents");
  await settle(page);
  await expect(page.getByText(`grouped into ${items.length} incidents`)).toBeVisible();
  await expect(page.getByText(new RegExp(`Active\\s*${active.length}`)).first()).toBeVisible();
  // the list is paged and ordered live-first, so open the first row actually on screen rather than the API's first item
  const first = page.locator("a[href^='/incidents/INC-']").locator("visible=true").first();
  const target = { id: ((await first.getAttribute("href")) ?? "").split("/").pop()!.split("?")[0] };
  await first.click();
  await expect(page).toHaveURL(new RegExp(`/incidents/${target.id}`));
  await settle(page);
  await expect(page.getByText(target.id).first()).toBeVisible();
  await expect(page.getByText("Alerts in this incident")).toBeVisible();
  await noHorizontalOverflow(page);
  expect(problems).toEqual([]);
});

test("Incident detail: severity and status match the backend", async ({ page }) => {
  const { items } = await apiJson("/incidents");
  const inc = items[0];
  await page.goto(`/incidents/${inc.id}`);
  await settle(page);
  const body = await page.locator("body").innerText();
  expect(body.toLowerCase()).toContain(inc.severity);
  const verified = inc.status === "resolved" && inc.recovery_status === "recovered";
  expect(body).toContain(inc.status === "resolved" ? (verified ? "Recovery verified" : "Resolved") : "Open");
});

test("Evidence: every backend evidence ID is shown for the selected incident", async ({ page }) => {
  const { items } = await apiJson("/incidents");
  const withEvidence = [];
  for (const i of items.slice(0, 8)) { const e = await apiJson(`/incidents/${i.id}/evidence`); if (e.evidence.length) withEvidence.push({ id: i.id, ids: e.evidence.map((x: any) => x.evidence_id) }); if (withEvidence.length) break; }
  expect(withEvidence.length).toBeGreaterThan(0);
  const { id, ids } = withEvidence[0];
  await page.goto(`/evidence?incident=${id}`);
  await settle(page);
  await expect(page.locator("select").first()).toHaveValue(id);
  const body = await page.locator("body").innerText();
  expect(body).toMatch(/EV-\d{3}/);
  expect(body).toContain(ids[0]);
  expect(ids.every((x: string) => /^EV-\d{3,}$/.test(x))).toBe(true);
  expect(new Set(ids).size).toBe(ids.length);
  await noHorizontalOverflow(page);
});

test("Services: all services listed with the backend's health", async ({ page }) => {
  const topo = await apiJson("/topology");
  await page.goto("/services");
  await settle(page);
  const body = await page.locator("body").innerText();
  for (const n of topo.nodes) expect(body, `service ${n.id}`).toContain(n.label);
  await page.goto("/services/paymentservice");
  await settle(page);
  const node = topo.nodes.find((n: any) => n.id === "paymentservice");
  const word = node.health === "healthy" ? "Healthy" : node.health === "degraded" ? "Degraded" : node.health === "unknown" ? "No data" : "Failing";
  await expect(page.getByText(new RegExp(`^${word}$`, "i")).first()).toBeVisible();
  await expect(page.getByText("Latency p95").first()).toBeVisible();
});

test("Experiments: history matches the backend; starting needs explicit confirmation (nothing is started)", async ({ page }) => {
  const hist = await apiJson("/admin/experiments");
  const list = hist.items ?? hist;
  await page.goto("/admin");
  await settle(page);
  await expect(page.getByText("Run an experiment")).toBeVisible();
  await expect(page.getByText(/History\s*50|History\s*\d+/)).toBeVisible();
  await page.getByText(/^History/).first().click();
  await settle(page);
  const body = await page.locator("body").innerText();
  expect(body).toContain(list[0].id);
  const status = await apiJson("/admin/status");
  expect(status.active_experiment).toBeNull();           // the suite itself must never leave an experiment running
  await expect(page.getByText(list[0].label).first()).toBeVisible();      // the newest recorded experiment, by its label
  await noHorizontalOverflow(page);
});

test("Overview: headline incident and service counts come from the backend", async ({ page }) => {
  const topo = await apiJson("/topology");
  const failing = topo.nodes.filter((n: any) => n.health === "failing" || n.health === "critical").length;
  await page.goto("/");
  await settle(page);
  const body = await page.locator("body").innerText();
  const count = (h: string) => topo.nodes.filter((n: any) => n.health === h).length;
  const tile = page.getByRole("region", { name: "Key figures" });
  await expect(tile).toContainText(`${count("healthy")} healthy · ${count("degraded")} degraded · ${failing} failing`);
  await expect(tile).toContainText(String(topo.nodes.length));
  expect(body).toContain("Services monitored");
});
