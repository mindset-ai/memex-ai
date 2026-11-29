import { test, expect, tenantPath, seedAc, seedIssue, seedOpenDecision } from "./helpers/index.js";
import { seedOrgTenant, seedSpec, setDocStatus } from "./helpers/retained.js";
import { installAcEmission } from "./helpers/emit-ac.js";

// spec-578 t-6 — the PR-gate journey (std-28) for acting from the map.
//
// A writer answers a decision, accepts an AC and resolves an issue from the Build view's
// detail drawer; a reload reads the same three changes back from the server (ac-20).
const SPEC = "mindset-prod/memex-building-itself/specs/spec-578";
const T1 = "a writer answers a decision, accepts an AC and resolves an issue from the Build view, and a reload agrees";

installAcEmission(test, import.meta.url, {
  [T1]: [`${SPEC}/acs/ac-41`, `${SPEC}/acs/ac-20`, `${SPEC}/acs/ac-42`],
});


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

  await page.goto(specUrl);
  await expect(page.getByTestId("lens-build")).toBeVisible({ timeout: 15_000 });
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

  // A reload reads the same records: all three are settled, folded until asked for.
  await page.reload();
  await expect(page.getByTestId("lens-build")).toBeVisible({ timeout: 15_000 });
  for (const group of ["decision", "ac", "issue"]) {
    await page.getByTestId("build-groups").locator(`[data-group="${group}"]`).getByRole("button", { name: /^Show \d+ settled$/ }).click();
  }
  for (const h of [`dec-${d.seq}`, `ac-${a.seq}`, `issue-${i.seq}`]) await expect(node(h)).toHaveAttribute("data-state", "settled");
});
