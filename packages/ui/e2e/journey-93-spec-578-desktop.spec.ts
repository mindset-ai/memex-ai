import { test, expect, tenantPath, seedAc, seedIssue, seedOpenDecision, seedTask } from "./helpers/index.js";
import type { Page } from "@playwright/test";
import { seedOrgTenant, seedSpec, setDocStatus } from "./helpers/retained.js";
import { installAcEmission } from "./helpers/emit-ac.js";

// spec-578 t-12 — the PR-gate journey (std-28) for the desktop client (ac-17). The
// desktop gives a Spec its own two-column tab (spec-516), and spec-516 ac-1 asks that its
// column shows ALL of a Spec's information. The shell hides the web agent there
// (spec-516 dec-10), so the page has no assistant column or strip. Since the spec-page
// redesign the Spec reads as one document, so every kind of item is on the page itself,
// in full, at the desktop's narrowest Spec column.
//
// It runs at memex-clients' kSpecMinWidth (480px, lib/tabs/spec_layout.dart on develop).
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
  const task = await seedTask({ memexId: tenant.memexId, docId: spec.docId, title: "Build the export", status: "in_progress", servesAcIds: [ac.acId] });
  const issue = await seedIssue({ memexId: tenant.memexId, docId: spec.docId, title: "Rounding is off" });
  await setDocStatus({ memexId: tenant.memexId, docId: spec.docId, status: "build" });

  await poseAsDesktopShell(page);
  await page.setViewportSize(DESKTOP_SPEC_COLUMN);
  await page.goto(tenantPath(tenant.namespaceSlug, tenant.memexSlug, `/specs/${spec.handle}`));
  const sheet = page.getByTestId("spec-page");
  await expect(sheet).toBeVisible({ timeout: 15_000 });

  // No agent at all — not the panel, not its strip, not the tabs (spec-516 dec-10).
  // spec-585: the agent is a Mindset element now — assert ITS absence, not only the
  // legacy chat-input's (which no longer exists, so alone it would pass vacuously).
  await expect(page.getByTestId("chat-input")).toHaveCount(0);
  await expect(page.locator("mindset-agent")).toHaveCount(0);
  await expect(page.getByTestId("doc-chat-collapsed")).toHaveCount(0);
  await expect(page.getByRole("tablist", { name: "Left column" })).toHaveCount(0);
  await expect(page.getByTestId("ask-agent-button")).toHaveCount(0);

  // All of the Spec's information is on the page: the narrative, and every kind of item
  // in full, with the task's link to the criterion it serves.
  await expect(sheet).toContainText("Seen from the desktop.");
  await expect(page.locator(`#dec-${dec.seq}`)).toContainText("Pick a store");
  await expect(page.locator(`#ac-${ac.seq}`)).toContainText("Totals reconcile");
  await expect(page.locator(`#t-${task.seq}`)).toContainText("Build the export");
  await expect(page.locator(`#t-${task.seq}`).getByRole("link", { name: `ac-${ac.seq}` })).toBeVisible();
  await expect(page.locator(`#issue-${issue.seq}`)).toContainText("Rounding is off");

  // It fits the column: nothing scrolls sideways.
  const overflow = await sheet.evaluate((el) => el.scrollWidth - el.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
});
