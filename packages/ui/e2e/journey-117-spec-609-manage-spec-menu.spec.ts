import { test, expect, tenantPath } from "./helpers/index.js";
import { seedOrgTenant, seedSpec } from "./helpers/retained.js";
import { installAcEmission } from "./helpers/emit-ac.js";

// spec-609 — the PR-gate journey (std-28) for the Spec page's actions menu. spec-645:
// it is the page's one ⋯ menu, at the right end of the byline; it carries every Spec
// action and archives through the spec-521 dialog (a reason, never a bare confirm),
// landing back on the board.
const SPEC = "mindset-prod/memex-building-itself/specs/spec-609";
const T1 = "on the new Spec page, Manage spec lists the Spec actions and archives the Spec with a reason";

installAcEmission(test, import.meta.url, {
  [T1]: [`${SPEC}/acs/ac-1`, `${SPEC}/acs/ac-2`, `${SPEC}/acs/ac-4`],
});

test(T1, async ({ page, resources }) => {
  // spec-647: the Specs page opens as a list; this journey drives the board, the remembered toggle.
  await page.addInitScript(() => window.localStorage.setItem("memex:specs:view", "board"));
  const tenant = await seedOrgTenant({ slug: resources.slug("j117") });
  const spec = await seedSpec({ memexId: tenant.memexId, title: "Manage menu journey" });
  const REASON = "absorbed into another Spec";

  await page.goto(tenantPath(tenant.namespaceSlug, tenant.memexSlug, `/specs/${spec.handle}`));
  await expect(page.getByTestId("spec-page")).toBeVisible({ timeout: 15_000 });

  // ac-1: at the right end of the byline.
  const byline = page.getByTestId("spec-byline");
  const manage = byline.getByRole("button", { name: "Actions for Manage menu journey" });
  await expect(manage).toBeVisible();
  await expect(byline.getByRole("button", { name: /you are (reviewing|editing)/i })).toHaveCount(0);

  // ac-2: every Spec action (a new Spec, in Specify, has nothing to move back to).
  // spec-664 added "Mark as draft" (a label beside the phase); spec-697 removed "Spec
  // Coding Agent" (the page's copy-prompt buttons hand the Spec over in one line).
  await manage.click();
  await expect(page.getByRole("menuitem")).toHaveText([
    "Rename", "Share", "Download MD", "Flag as sensitive", "Mark as draft", "Pause…", "Stats",
    "Create new version", "Move to another memex", "Archive",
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
});
