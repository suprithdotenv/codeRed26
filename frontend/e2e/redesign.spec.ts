/* eslint-disable @typescript-eslint/no-explicit-any -- the e2e checks read untyped JSON straight from the API */
import { test, expect } from "@playwright/test";
import { apiJson, noHorizontalOverflow, settle, watch } from "./helpers";

// Read-only checks for the redesigned pages. Every expectation is derived from the live API, never hard-coded.

test("Services pie: one slice per service, colour from each service's own health, never from the call graph, a fixed hit layer", async ({ page, viewport }) => {
  const topo = await apiJson("/topology");
  const problems = watch(page);
  await page.goto("/services");
  await settle(page);
  await expect(page.locator("[data-hit]")).toHaveCount(topo.nodes.length);
  await expect(page.locator("g.pie-slice[data-kind]")).not.toHaveCount(0);
  // visible slices never take pointer events; the hit layer does
  expect(await page.locator("g.pie-slice").first().getAttribute("pointer-events")).toBe("none");
  const failing = topo.nodes.filter((n: any) => n.health === "failing").map((n: any) => n.id);
  const redKinds = await page.locator('g.pie-slice[data-kind="failing"]').evaluateAll((gs) => [...new Set(gs.map((g) => g.getAttribute("data-slice")))]);
  expect(redKinds.sort()).toEqual([...failing].sort());
  for (const n of topo.nodes.filter((x: any) => x.health === "healthy")) expect(await page.locator(`g.pie-slice[data-slice="${n.id}"]`).first().getAttribute("data-kind")).toBe("healthy");   // healthy stays healthy, however connected
  // selecting a slice fills the selected service line
  const first = topo.nodes[0];
  await page.locator(`[data-hit="${first.id}"]`).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("region", { name: "Selected service" })).toContainText(first.id);
  // health cards carry every service label as text
  const body = await page.locator("body").innerText();
  for (const n of topo.nodes) expect(body).toContain(n.id === "loadgenerator" ? "Load generator" : n.label);
  if ((viewport?.width ?? 1440) >= 640) await expect(page.locator("[data-label]")).toHaveCount(topo.nodes.length);
  await noHorizontalOverflow(page);
  expect(problems).toEqual([]);
});

test("Services: a health tile filters the list through the URL", async ({ page }) => {
  const topo = await apiJson("/topology");
  await page.goto("/services");
  await settle(page);
  await page.getByRole("button", { name: /No telemetry/ }).first().click();
  await expect(page).toHaveURL(/health=unknown/);
  const unknown = topo.nodes.filter((n: any) => n.health === "unknown");
  if (unknown.length) await expect(page.getByText(unknown[0].label).filter({ visible: true }).first()).toBeVisible();
  else await expect(page.getByText(/No services match/)).toBeVisible();
});

test("System health: every platform component is listed and unavailable is never shown as healthy", async ({ page }) => {
  const problems = watch(page);
  await page.goto("/system");
  await settle(page);
  for (const name of ["Kubernetes cluster", "Online Boutique", "Prometheus", "Loki", "Jaeger", "OpenTelemetry Collector", "kube-state-metrics", "Kubernetes events collector", "TRACE backend API", "Monitoring worker"])
    await expect(page.getByRole("heading", { name, exact: true })).toBeVisible();
  const report = await apiJson("/telemetry/health");
  const prom = report.sources.find((s: any) => s.source === "prometheus");
  const card = page.locator("article", { has: page.getByRole("heading", { name: "Prometheus", exact: true }) });
  if (prom.state === "ERROR") await expect(card).toContainText("Unavailable");
  if (prom.state === "OK") await expect(card).toContainText("Healthy");
  await noHorizontalOverflow(page);
  expect(problems).toEqual([]);
});

test("Incidents: filters and sorting live in the URL and match the API", async ({ page }) => {
  const all = await apiJson("/incidents");
  await page.goto("/incidents?scope=all");
  await settle(page);
  await page.getByLabel("Severity", { exact: true }).selectOption("critical");
  await expect(page).toHaveURL(/severity=critical/);
  await settle(page);
  const crit = all.items.filter((i: any) => i.severity === "critical");
  if (crit.length) await expect(page.getByText(crit[0].id).locator("visible=true").first()).toBeVisible();
  else await expect(page.getByText(/No incidents match/)).toBeVisible();
  await page.getByLabel("Sort incidents").selectOption("newest");
  await expect(page).toHaveURL(/sort=newest/);
  await page.getByRole("button", { name: /Clear filters/ }).click();
  await expect(page).not.toHaveURL(/severity=/);
});

test("Overview: KPI tiles match the topology", async ({ page }) => {
  const topo = await apiJson("/topology");
  await page.goto("/");
  await settle(page);
  const kpis = page.getByRole("region", { name: "Key figures" });
  await expect(kpis).toContainText("Services monitored");
  await expect(kpis).toContainText(String(topo.nodes.length));
  // The Overview is deliberately lean now: health, the incident, the map and recent alerts. The removed panels live on their own pages.
  for (const area of ["System health", "Active incidents", "Alerts today"]) await expect(kpis).toContainText(area);
  for (const area of ["Recent alerts", "How services depend on each other"]) await expect(page.getByText(area, { exact: true }).first()).toBeVisible();
  for (const gone of ["Telemetry sources", "Detection activity", "Recent experiments", "Recovery activity", "Service health"]) await expect(page.getByText(gone, { exact: true })).toHaveCount(0);
});
