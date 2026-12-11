/* eslint-disable @typescript-eslint/no-explicit-any -- the checks build untyped API payloads */
import { test, expect, type Page } from "@playwright/test";
import { settle } from "./helpers";

// Phase 15: the fault-injection progress view. MOCKED: every test replaces /live/state to stand in for a backend state. No fault is injected.
// A real run is a separate, explicitly approved step.

const ids = ["prepare", "inject", "telemetry", "alert", "incident", "publish"];
const labels: Record<string, string> = { prepare: "Preparing experiment", inject: "Injecting fault into the selected service", telemetry: "Waiting for telemetry", alert: "Detecting the alert", incident: "Creating or updating the TRACE incident", publish: "Publishing the live incident update" };
function injection(done: number, extra: Record<string, unknown> = {}) {
  const now = Date.now();
  return {
    experiment_id: "EXP-900", scenario: "cpu_stress", target: "paymentservice", duration_s: 120, status: "running", rollback_status: "not_started", recovery_status: "pending",
    error: null, result: null, created_at: new Date(now - 45_000).toISOString(), started_at: new Date(now - 40_000).toISOString(), ended_at: null, elapsed_s: 45, waiting_for_alert_s: 40,
    stages: ids.map((id, k) => ({ id, label: labels[id], state: k < done ? "done" : k === done ? "current" : "pending" })), outcome: "running", can_stop: true, can_rollback: false, reason: null, incident: null, ...extra,
  };
}
async function serve(page: Page, inj: any) {
  await page.route("**/api/v1/live/state", (r) => r.fulfill({ json: { last_seq: 1, propagation: null, injection: inj } }));
}

test("MOCKED: the progress view shows target, fault, duration, status, elapsed and the current real stage", async ({ page }) => {
  await serve(page, injection(2));
  await page.goto("/admin"); await settle(page);
  const view = page.getByTestId("inject-panel");
  await expect(view).toContainText("EXP-900"); await expect(view).toContainText("paymentservice"); await expect(view).toContainText("CPU stress"); await expect(view).toContainText("2:00");
  await expect(view.getByTestId("inject-status")).toHaveText("running");
  await expect(view.getByTestId("inject-elapsed")).toHaveText(/0:[0-9]{2}/);
  await expect(view.locator('[data-stage=inject]')).toHaveAttribute("data-state", "done");
  await expect(view.locator('[data-stage=telemetry]')).toHaveAttribute("data-state", "current");
  await expect(view.locator('[data-stage=incident]')).toHaveAttribute("data-state", "pending");
  await expect(view.getByTestId("inject-waiting")).toContainText("nothing is shown as detected until one does");     // a waiting state, not a pretend success
  await expect(view.getByTestId("inject-incident")).toHaveCount(0);                                                // no incident is assumed
  await expect(view.getByTestId("inject-stop")).toBeVisible();
});

test("MOCKED: it recovers from the backend after navigating away and back, and follows the engineer to other pages", async ({ page }) => {
  await serve(page, injection(3));
  await page.goto("/"); await settle(page);
  await expect(page.getByTestId("inject-dock")).toBeVisible();
  await expect(page.getByTestId("inject-dock").locator('[data-stage=alert]')).toHaveAttribute("data-state", "current");
  await page.goto("/incidents"); await expect(page.getByTestId("inject-dock")).toBeVisible();
  await page.reload(); await settle(page);                                                                        // a page refresh mid-run
  await expect(page.getByTestId("inject-dock").locator('[data-stage=alert]')).toHaveAttribute("data-state", "current");
  await page.goto("/admin"); await expect(page.getByTestId("inject-dock")).toHaveCount(0);                         // the Experiments page shows the full view instead
  await expect(page.getByTestId("inject-panel")).toBeVisible();
});

test("MOCKED: the real incident arrives: id, service, severity, alert name and actions appear", async ({ page }) => {
  const inc = { id: "INC-900", title: "Alert on Payment", severity: "high", service: "paymentservice", alerting_services: ["paymentservice"], alert: { metric: "error_rate", service: "paymentservice", trigger: "critical_rule", name: "TraceHighErrorRate", delay_s: 17.2 } };
  await serve(page, injection(6, { outcome: "detected", incident: inc, waiting_for_alert_s: null }));
  await page.goto("/admin"); await settle(page);
  const box = page.getByTestId("inject-incident");
  await expect(box).toContainText("INC-900"); await expect(box).toContainText("high"); await expect(box).toContainText("TraceHighErrorRate"); await expect(box).toContainText("paymentservice");
  await expect(page.getByTestId("inject-headline")).toHaveText("Incident detected");
  await expect(box.getByRole("link", { name: "Investigate" })).toHaveAttribute("href", "/incidents/INC-900#investigation");
  await expect(box.getByRole("link", { name: "View on Overview" })).toBeVisible();
});

test("MOCKED: a failed injection shows the real error and a rollback action; a run that never alerted says so", async ({ page }) => {
  await serve(page, injection(1, { status: "failed", outcome: "failed", error: "injection failed: the Kubernetes API refused the patch", can_stop: false, can_rollback: true, started_at: null,
    stages: ids.map((id, k) => ({ id, label: labels[id], state: k === 0 ? "done" : k === 1 ? "failed" : "pending" })) }));
  await page.goto("/admin"); await settle(page);
  await expect(page.getByTestId("inject-error")).toContainText("the Kubernetes API refused the patch");
  await expect(page.getByTestId("inject-rollback")).toBeVisible();
  await expect(page.locator('[data-stage=inject]')).toHaveAttribute("data-state", "failed");
  await page.unroute("**/api/v1/live/state");
  await serve(page, injection(2, { status: "completed", outcome: "no_detection", can_stop: false, waiting_for_alert_s: null, ended_at: new Date().toISOString(), reason: "No detector alert on the target or its direct callers was raised.",
    stages: ids.map((id, k) => ({ id, label: labels[id], state: k < 2 ? "done" : k === 2 ? "failed" : "pending" })) }));
  await page.reload(); await settle(page);
  await expect(page.getByTestId("inject-headline")).toHaveText("No alert was raised");
  await expect(page.getByTestId("inject-nodetect")).toContainText("No detector alert");
});
