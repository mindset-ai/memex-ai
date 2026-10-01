import { test, expect, tenantPath, bareUrl, seedAc, seedIssue, seedOpenDecision, switchToEditing } from "./helpers/index.js";
import type { Page } from "@playwright/test";
import { seedOrgTenant, seedSpec, setDocStatus } from "./helpers/retained.js";
import { installAcEmission } from "./helpers/emit-ac.js";

// spec-578 t-6 — the PR-gate journey (std-28) for acting from the map.
//
// An editor answers a decision, accepts an AC and resolves an issue from the map's
// detail panel. Then the switch goes OFF and the tabbed page shows the same three
// changes: the map wrote through the tabbed page's own APIs (ac-20), so neither page can
// tell which one made the change.
const SPEC = "mindset-prod/memex-building-itself/specs/spec-578";
const T1 = "an editor answers a decision, accepts an AC and resolves an issue from the map, and the tabbed page agrees";

installAcEmission(test, import.meta.url, {
  [T1]: [`${SPEC}/acs/ac-41`, `${SPEC}/acs/ac-20`, `${SPEC}/acs/ac-42`],
});

async function setSwitch(page: Page, on: boolean) {
  await page.goto(bareUrl("/settings/profile"));
  const toggle = page.getByRole("switch", { name: /new design/i });
  if ((await toggle.getAttribute("aria-checked")) !== String(on)) await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", String(on));
}

test(T1, async ({ page, resources }) => {
  const tenant = await seedOrgTenant({ slug: resources.slug("j84a") });
  const spec = await seedSpec({ memexId: tenant.memexId, title: "Map actions journey" });
  await setDocStatus({ memexId: tenant.memexId, docId: spec.docId, status: "build" });
  const d = await seedOpenDecision({
    memexId: tenant.memexId,
    docId: spec.docId,
    title: "Export granularity",
    options: [{ label: "Per invoice" }, { label: "Per line item" }],
  });
  const a = await seedAc({ memexId: tenant.memexId, docId: spec.docId, statement: "Reviewed by finance" });
  const i = await seedIssue({ memexId: tenant.memexId, docId: spec.docId, title: "Totals are off by a cent" });
  const specUrl = tenantPath(tenant.namespaceSlug, tenant.memexSlug, `/specs/${spec.handle}`);

  await setSwitch(page, true);
  await page.goto(specUrl);
  await expect(page.getByTestId("lens-build")).toBeVisible({ timeout: 15_000 });
  // Item actions are editor calls (spec-182 dec-4): take the editor posture from the new
  // page's own switch, as a reviewer would.
  await switchToEditing(page);
  const node = (handle: string) => page.locator(`[data-testid="map-node"][data-handle="${handle}"]`);

  // Answer the decision: picking an option persists on select.
  await node(`dec-${d.seq}`).click();
  await page.getByTestId("open-option-1").check();
  await expect(node(`dec-${d.seq}`)).toHaveAttribute("data-state", "settled", { timeout: 15_000 });

  // Accept the AC (the human action), then resolve the issue.
  await node(`ac-${a.seq}`).click();
  await expect(page.getByText(/set by tests from your coding agent/i)).toBeVisible();
  await page.getByTestId("ac-accept-button").click();
  await expect(node(`ac-${a.seq}`)).toHaveAttribute("data-state", "settled", { timeout: 15_000 });

  await node(`issue-${i.seq}`).click();
  await page.getByTestId("issue-resolve").click();
  await expect(node(`issue-${i.seq}`)).toHaveAttribute("data-state", "settled", { timeout: 15_000 });

  // The tabbed page reads the same records.
  await setSwitch(page, false);
  await page.goto(specUrl);
  // The label carries counts and goes singular ("Decision (1) & AC (1)").
  await page.getByRole("button", { name: /^Decisions? .*&/ }).click();
  await expect(page.locator(`[data-decision-seq="D-${d.seq}"]`)).toHaveAttribute("data-decision-status", "resolved", {
    timeout: 15_000,
  });
  await expect(page.getByTestId("ac-unaccept-button")).toBeVisible();
  await page.getByRole("button", { name: /^Agent Task/ }).click();
  await expect(page.getByText("Totals are off by a cent")).toBeVisible();
  await expect(page.getByTestId("issue-resolve")).toHaveCount(0);
});
