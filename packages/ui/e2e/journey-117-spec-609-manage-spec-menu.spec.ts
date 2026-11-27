import { test, expect, tenantPath, bareUrl } from "./helpers/index.js";
import type { Page } from "@playwright/test";
import { seedOrgTenant, seedSpec } from "./helpers/retained.js";
import { installAcEmission } from "./helpers/emit-ac.js";

// spec-609 — the PR-gate journey (std-28) for the new Spec page's "Manage spec" menu.
// The new design shipped without the tabbed page's Spec actions, so a Spec could not be
// archived (or renamed, versioned, moved…) from its own page. The menu sits right of the
// phase and posture selects, carries the tabbed page's items, and archives through the
// spec-521 dialog (a reason, never a bare confirm), landing back on the board.
const SPEC = "mindset-prod/memex-building-itself/specs/spec-609";
const T1 = "on the new Spec page, Manage spec lists the Spec actions and archives the Spec with a reason";

installAcEmission(test, import.meta.url, {
  [T1]: [`${SPEC}/acs/ac-1`, `${SPEC}/acs/ac-2`, `${SPEC}/acs/ac-4`],
});

async function setSwitch(page: Page, on: boolean) {
  await page.goto(bareUrl("/settings/profile"));
  const toggle = page.getByRole("switch", { name: /new design/i });
  if ((await toggle.getAttribute("aria-checked")) !== String(on)) await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", String(on));
}

test(T1, async ({ page, resources }) => {
  // spec-647: the Specs page opens as a list; this journey drives the board, the remembered toggle.
  await page.addInitScript(() => window.localStorage.setItem("memex:specs:view", "board"));
  const tenant = await seedOrgTenant({ slug: resources.slug("j117") });
  const spec = await seedSpec({ memexId: tenant.memexId, title: "Manage menu journey" });
  const REASON = "absorbed into another Spec";

  await setSwitch(page, true);
  await page.goto(tenantPath(tenant.namespaceSlug, tenant.memexSlug, `/specs/${spec.handle}`));
  await expect(page.getByTestId("spec-map-page")).toBeVisible({ timeout: 15_000 });

  // ac-1: on the Spec bar's right end, after the posture select.
  const byline = page.getByTestId("spec-byline");
  const manage = byline.getByRole("button", { name: "Manage spec" });
  await expect(manage).toBeVisible();
  const posture = byline.getByRole("button", { name: /you are (reviewing|editing)/i });
  const [postureBox, manageBox] = [await posture.boundingBox(), await manage.boundingBox()];
  expect(manageBox!.x).toBeGreaterThan(postureBox!.x);

  // ac-2: the tabbed page's actions, in its order.
  await manage.click();
  await expect(page.getByRole("menuitem")).toHaveText([
    "Rename", "Share", "Download MD", "Spec Coding Agent", "Create new version", "Move to another memex", "Archive",
  ]);

  // ac-4: Archive asks why, archives, and returns to the board.
  await page.getByRole("menuitem", { name: "Archive" }).click();
  await expect(page.getByRole("dialog", { name: "Archive spec" })).toBeVisible();
  await page.getByLabel(/Reason/i).fill(REASON);
  await page.getByRole("button", { name: "Archive", exact: true }).click();

  await expect(page.getByTestId("kanban-board")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId("spec-card").filter({ hasText: "Manage menu journey" })).toHaveCount(0);

  await page.goto(tenantPath(tenant.namespaceSlug, tenant.memexSlug, "/specs/archive"));
  const row = page.getByRole("row").filter({ hasText: "Manage menu journey" });
  await expect(row).toBeVisible({ timeout: 10_000 });
  await expect(row).toContainText(REASON);

  await setSwitch(page, false);
});
