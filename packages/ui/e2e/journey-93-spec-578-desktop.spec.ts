import { test, expect, tenantPath, seedAc, seedIssue, seedOpenDecision, seedTask } from "./helpers/index.js";
import type { Page } from "@playwright/test";
import { seedOrgTenant, seedSpec, setDocStatus } from "./helpers/retained.js";
import { installAcEmission } from "./helpers/emit-ac.js";

// spec-578 t-12 — the PR-gate journey (std-28) for the desktop client with the new
// design on (ac-17). The desktop gives a Spec its own two-column tab (spec-516), and
// spec-516 ac-1 asks that its column shows ALL of a Spec's information. With the
// switch on there, the shell still hides the web agent (spec-516 dec-10), so the new
// page has no left column: every kind of item is on the map, a node's detail opens
// beside the map (no column to host it), and every lens is reachable.
//
// It runs at the desktop's narrowest Spec column: memex-clients' kSpecMinWidth (480px,
// lib/tabs/spec_layout.dart on develop). There the map's columns stack and hide their
// link curves, so the links are read from the list view (#764 review Q1).
const SPEC = "mindset-prod/memex-building-itself/specs/spec-578";
const T1 = "in the desktop client, the Spec page still shows all of a Spec's information, with no agent";

installAcEmission(test, import.meta.url, { [T1]: [`${SPEC}/acs/ac-17`] });

/** memex-clients kSpecMinWidth: the Spec column never gets narrower than this. */
const DESKTOP_SPEC_COLUMN = { width: 480, height: 900 };

/** The same window.flutter_inappwebview shim journey-67 plants (isDesktopShell()). */
async function poseAsDesktopShell(page: Page) {
  await page.addInitScript(() => {
    (window as unknown as { flutter_inappwebview: unknown }).flutter_inappwebview = { callHandler: () => ({ ok: true }) };
  });
}

test(T1, async ({ page, resources }) => {
  const tenant = await seedOrgTenant({ slug: resources.slug("j93a") });
  const spec = await seedSpec({ memexId: tenant.memexId, title: "Desktop journey", purpose: "Seen from the desktop." });
  const dec = await seedOpenDecision({ memexId: tenant.memexId, docId: spec.docId, title: "Pick a store", options: [{ label: "A" }, { label: "B" }] });
  const ac = await seedAc({ memexId: tenant.memexId, docId: spec.docId, statement: "Totals reconcile", parentDecisionId: dec.decisionId });
  const task = await seedTask({ memexId: tenant.memexId, docId: spec.docId, title: "Build the export", status: "in_progress" });
  const issue = await seedIssue({ memexId: tenant.memexId, docId: spec.docId, title: "Rounding is off" });
  await setDocStatus({ memexId: tenant.memexId, docId: spec.docId, status: "build" });

  await poseAsDesktopShell(page);
  await page.setViewportSize(DESKTOP_SPEC_COLUMN);
  await page.goto(tenantPath(tenant.namespaceSlug, tenant.memexSlug, `/specs/${spec.handle}`));
  await expect(page.getByTestId("lens-build")).toBeVisible({ timeout: 15_000 });

  // No agent at all — not the panel, not its strip, not the tabs (spec-516 dec-10).
  // spec-585: the agent is a Mindset element now — assert ITS absence, not only the
  // legacy chat-input's (which no longer exists, so alone it would pass vacuously).
  await expect(page.getByTestId("chat-input")).toHaveCount(0);
  await expect(page.locator("mindset-agent")).toHaveCount(0);
  await expect(page.getByTestId("doc-chat-collapsed")).toHaveCount(0);
  await expect(page.getByRole("tablist", { name: "Left column" })).toHaveCount(0);

  // Every kind of item is listed, and there is no Ask (no agent here).
  await expect(page.getByTestId("ask-agent-button")).toHaveCount(0);
  const node = (h: string) => page.locator(`[data-testid="map-node"][data-handle="${h}"]`);
  for (const h of [`dec-${dec.seq}`, `ac-${ac.seq}`, `t-${task.seq}`, `issue-${issue.seq}`]) await expect(node(h)).toBeVisible();

  // An item's detail opens inline — there is no column to host it — with its links.
  await node(`ac-${ac.seq}`).click();
  const detail = page.getByRole("region", { name: `ac-${ac.seq}` });
  await expect(detail).toBeVisible();
  await expect(detail.getByTestId("item-links")).toContainText(`dec-${dec.seq}`);
  await expect(page.getByTestId("left-detail")).toHaveCount(0);

  // Every lens is reachable and shows its content.
  const level = (name: RegExp) => page.getByRole("navigation", { name: /phase levels/i }).getByRole("button", { name });
  await level(/specify/i).click();
  await expect(page.getByTestId("specify-lens")).toContainText("Seen from the desktop.");
  await level(/verify/i).click();
  await expect(page.getByTestId("verify-lens")).toBeVisible();
  await level(/done/i).click();
  await expect(page.getByTestId("done-lens")).toBeVisible();
});
