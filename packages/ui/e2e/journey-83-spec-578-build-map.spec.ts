import { test, expect, tenantPath, bareUrl, seedAc, seedIssue, seedOpenDecision, seedTask } from "./helpers/index.js";
import type { Page } from "@playwright/test";
import { seedOrgTenant, seedSpec, setDocStatus } from "./helpers/retained.js";
import { installAcEmission } from "./helpers/emit-ac.js";

// spec-578 t-5 — the PR-gate journey (std-28) for the build map.
//
// Seeded through the real services (decision → AC parent link, task → AC link via
// servesAcs), then read through the real page with the new design on:
//   * the four columns, each with its header figure (ac-14, ac-27),
//   * focusing a task lights exactly what it links to (ac-15, ac-3),
//   * the list view carries the same items and links, and an item opens in full
//     beside the map (ac-5, ac-2),
//   * browsing the map writes nothing.
const SPEC = "mindset-prod/memex-building-itself/specs/spec-578";
const T1 = "the build map shows the Spec's items in four columns, lights an item's links, and opens one in full";

installAcEmission(test, import.meta.url, {
  [T1]: [`${SPEC}/acs/ac-14`, `${SPEC}/acs/ac-15`, `${SPEC}/acs/ac-3`, `${SPEC}/acs/ac-5`, `${SPEC}/acs/ac-2`],
});

async function setSwitch(page: Page, on: boolean) {
  await page.goto(bareUrl("/settings/profile"));
  const toggle = page.getByRole("switch", { name: /new design/i });
  if ((await toggle.getAttribute("aria-checked")) !== String(on)) await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", String(on));
}

test(T1, async ({ page, resources }) => {
  const tenant = await seedOrgTenant({ slug: resources.slug("j83a") });
  const spec = await seedSpec({ memexId: tenant.memexId, title: "Build map journey" });
  await setDocStatus({ memexId: tenant.memexId, docId: spec.docId, status: "build" });
  const d = await seedOpenDecision({
    memexId: tenant.memexId,
    docId: spec.docId,
    title: "Export granularity",
    options: [{ label: "Per invoice" }, { label: "Per line item" }],
  });
  const a1 = await seedAc({
    memexId: tenant.memexId,
    docId: spec.docId,
    kind: "implementation",
    statement: "Exports reconcile to the ledger",
    parentDecisionId: d.decisionId,
  });
  const a2 = await seedAc({ memexId: tenant.memexId, docId: spec.docId, statement: "Exports are fast" });
  const t = await seedTask({
    memexId: tenant.memexId,
    docId: spec.docId,
    title: "Build the exporter",
    status: "in_progress",
    servesAcIds: [a1.acId],
  });
  const i = await seedIssue({ memexId: tenant.memexId, docId: spec.docId, title: "Export crashes on empty set" });

  await setSwitch(page, true);
  await page.goto(tenantPath(tenant.namespaceSlug, tenant.memexSlug, `/specs/${spec.handle}`));
  await expect(page.getByTestId("lens-build")).toBeVisible({ timeout: 15_000 });

  // ac-14 / ac-27: four columns, each carrying its figure.
  for (const kind of ["decision", "ac", "task", "issue"]) {
    await expect(page.getByTestId(`meter-${kind}`)).toBeVisible();
  }
  await expect(page.getByTestId("meter-task")).toHaveText("0% complete");
  const node = (handle: string) => page.locator(`[data-testid="map-node"][data-handle="${handle}"]`);
  for (const h of [`dec-${d.seq}`, `ac-${a1.seq}`, `ac-${a2.seq}`, `t-${t.seq}`, `issue-${i.seq}`]) {
    await expect(node(h)).toBeVisible();
  }

  const writes: string[] = [];
  const appHost = new URL(bareUrl("/")).hostname;
  page.on("request", (req) => {
    const u = req.url();
    if (req.method() !== "GET" && new URL(u).hostname === appHost && !/\/presence|\/telemetry/.test(u)) {
      writes.push(`${req.method()} ${u}`);
    }
  });

  // ac-15 / ac-3: focusing the task lights the AC it serves, and only that.
  await node(`t-${t.seq}`).focus();
  await expect(node(`ac-${a1.seq}`)).toHaveAttribute("data-linked", "true");
  await expect(node(`ac-${a2.seq}`)).toHaveAttribute("data-dimmed", "true");
  await expect(node(`issue-${i.seq}`)).toHaveAttribute("data-dimmed", "true");
  // The decision→AC and AC→task links are drawn.
  await expect(page.locator('path[data-link-kind="decision-ac"]')).toHaveCount(1);
  await expect(page.locator('path[data-link-kind="ac-task"]')).toHaveCount(1);

  // ac-2: an item opens in full beside the map.
  await node(`ac-${a1.seq}`).click();
  const detail = page.getByRole("region", { name: `ac-${a1.seq}` });
  await expect(detail).toContainText("Exports reconcile to the ledger");
  await expect(detail).toContainText(`dec-${d.seq}`);
  await expect(detail).toContainText(`t-${t.seq}`);

  // ac-5: the list view carries the same items.
  await page.getByRole("button", { name: /list view/i }).click();
  const list = page.getByRole("list", { name: /spec items/i });
  await expect(list.getByRole("listitem")).toHaveCount(5);

  expect(writes).toEqual([]);
});
