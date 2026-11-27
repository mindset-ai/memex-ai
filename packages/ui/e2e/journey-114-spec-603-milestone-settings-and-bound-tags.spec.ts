import type { Page } from "@playwright/test";
import { test, expect, tenantPath, emitAcEvents } from "./helpers/index.js";
import { seedOrgTenant, seedSpec, seedTags } from "./helpers/retained.js";
import { getMilestone, seedMilestone, setMilestonesEnabled } from "./helpers/milestones.js";

// Journey 114 (spec-603 t-6; spec-590 issue-14) — the settings and Manage tags flows that
// keep a milestone's tag binding intact, which no journey covered before (std-28). One
// continuous run, every act through the UI, each waiting for the server's answer:
//
//   1. Manage tags: a milestone's tag cannot be deleted — the dialog names the milestone
//      and offers Open ms-N, never a Delete (spec-599 dec-3).
//   2. Manage tags: renaming it out of the milestone tag group is blocked with the same
//      notice; renaming it within the group goes through, and the milestone keeps it.
//   3. Memex settings, the tag group's Change…: a group where a tag of the same name
//      already exists is refused by the check ("Update these first", Apply disabled); a
//      clean group checks Ready and Apply moves the milestone's tag into it.
//   4. Memex settings: Milestones is switched off from the UI, and leaves the nav.
//
// Seeding goes over the env-gated test surface only [per std-28 cl-5]. The tenant is
// per-test (std-37); every name is made up (std-31). Navigation is path-based [per std-2].

const AC5 = "mindset-prod/memex-building-itself/specs/spec-603/acs/ac-5";

const T1 =
  "a milestone's tag can't be deleted or renamed out of its group, the tag group changes only after a clean check, and Milestones is switched off from settings";

const ACS_BY_TEST: Record<string, string[]> = { [T1]: [AC5] };

test.afterEach(async ({}, testInfo) => {
  if (testInfo.status === "skipped") return;
  const acRefs = ACS_BY_TEST[testInfo.title] ?? [];
  if (acRefs.length === 0) return;
  await emitAcEvents(
    acRefs,
    testInfo.status === "passed" ? "pass" : "fail",
    `packages/ui/e2e/journey-114-spec-603-milestone-settings-and-bound-tags.spec.ts::${testInfo.title}`,
    testInfo.duration,
  );
});

test.use({ viewport: { width: 1600, height: 1000 } });
test.describe.configure({ timeout: 180_000 });

const FIRST_OPEN_MS = 30_000;
const WRITE_MS = 15_000;

const tagRow = (page: Page, label: string) =>
  page.getByTestId("tag-row").filter({ has: page.getByRole("button", { name: `Rename ${label}`, exact: true }) });

const nav = (page: Page) => page.getByRole("navigation").first();

// ══════════════════════════════════════════════════════════════════════════════

test(T1, async ({ page, resources }) => {
  const tenant = await seedOrgTenant({ slug: resources.slug("j114") });
  await setMilestonesEnabled(tenant.memexId, true);
  const value = `harbour-${resources.uniq}`.toLowerCase();
  const spec = await seedSpec({ memexId: tenant.memexId, title: "Harbour dashboard" });
  const ms = await seedMilestone({
    memexId: tenant.memexId,
    title: "Harbour launch",
    tag: { kind: "new", value },
    specDocIds: [spec.docId],
  });
  // A tag of the same value already sits in the "release" group: moving the milestone
  // tag group to "release" would collide with it.
  const other = await seedSpec({ memexId: tenant.memexId, title: "Release notes" });
  const renamed = `${value}-v2`;
  await seedTags({ memexId: tenant.memexId, docId: other.docId, tags: [`release::${renamed}`] });

  const tagsPath = tenantPath(tenant.namespaceSlug, tenant.memexSlug, "/specs/tags");
  const settingsPath = tenantPath(tenant.namespaceSlug, tenant.memexSlug, "/settings?tab=features");
  const bound = `milestone::${value}`;

  // ── 1. A milestone's tag can't be deleted ──────────────────────────────────
  await page.goto(tagsPath);
  await expect(tagRow(page, bound), "the bound tag is listed").toBeVisible({ timeout: FIRST_OPEN_MS });
  await tagRow(page, bound).getByRole("button", { name: `Delete ${bound}`, exact: true }).click();
  {
    // spec-599 dec-3: the refusal names the milestone and offers no Delete at all.
    const d = page.getByTestId("tag-milestone-dialog");
    await expect(d).toBeVisible({ timeout: WRITE_MS });
    await expect(page.getByRole("dialog", { name: `${bound} is ${ms.handle}'s tag` })).toBeVisible();
    await expect(d).toContainText(
      "A milestone's tag is archived with its milestone, and can't be archived or deleted on its own.",
    );
    await expect(d.getByRole("button", { name: `Open ${ms.handle}` })).toBeVisible();
    await expect(d.getByRole("button", { name: /Delete/ }), "nothing to delete with").toHaveCount(0);
    await d.getByTestId("tag-dialog-cancel").click();
    await expect(d).toBeHidden();
  }

  // ── 2. Renamed out of its group: blocked; within it: goes through ──────────
  await tagRow(page, bound).getByRole("button", { name: `Rename ${bound}`, exact: true }).click();
  {
    const d = page.getByTestId("tag-rename-dialog");
    await expect(d).toBeVisible({ timeout: WRITE_MS });
    const input = d.getByTestId("tag-dialog-input");
    await input.fill(`priority::${value}`);
    await expect(d.getByTestId("tag-milestone-binding"), "the notice says why").toContainText(
      "so it can't leave the milestone tag group",
    );
    await expect(d.getByTestId("tag-dialog-confirm"), "out of the group: disabled").toBeDisabled();
    await input.fill(`milestone::${renamed}`);
    await expect(d.getByTestId("tag-dialog-confirm"), "within the group: allowed").toBeEnabled();
    await d.getByTestId("tag-dialog-confirm").click();
    await expect(d).toBeHidden({ timeout: WRITE_MS });
  }
  await expect(tagRow(page, `milestone::${renamed}`), "the renamed tag is listed").toBeVisible({ timeout: WRITE_MS });
  await expect
    .poll(async () => (await getMilestone(tenant.memexId, ms.handle))?.tag.value, { message: "the milestone keeps its tag" })
    .toBe(renamed);

  // ── 3. Change the tag group: a clashing group is refused, a clean one applies ─
  await page.goto(settingsPath);
  const section = page.getByTestId("milestones-settings");
  await expect(section).toContainText("On · everyone in this Memex sees Milestones", { timeout: FIRST_OPEN_MS });
  await expect(page.getByTestId("milestones-tag-group")).toHaveValue("milestone");
  await section.getByRole("button", { name: "Change…" }).click();
  {
    const d = page.getByTestId("milestones-group-dialog");
    await expect(d).toBeVisible({ timeout: WRITE_MS });
    const groupInput = d.getByLabel("New tag group");
    const status = d.getByTestId("milestones-check-status");
    const apply = d.getByRole("button", { name: "Apply", exact: true });

    await groupInput.fill("release");
    await d.getByRole("button", { name: "Check", exact: true }).click();
    await expect(status, "the clash is listed").toContainText("Update these first", { timeout: WRITE_MS });
    await expect(status).toContainText(`release::${renamed}`);
    await expect(apply, "nothing applies over a clash").toBeDisabled();

    await groupInput.fill("launch");
    await d.getByRole("button", { name: "Check", exact: true }).click();
    await expect(status, "a clean group checks Ready").toContainText(/Ready|Renames 1 tag/, { timeout: WRITE_MS });
    await expect(apply).toBeEnabled();
    await apply.click();
    await expect(d).toBeHidden({ timeout: WRITE_MS });
  }
  await expect(page.getByTestId("milestones-tag-group")).toHaveValue("launch", { timeout: WRITE_MS });
  await expect
    .poll(async () => (await getMilestone(tenant.memexId, ms.handle))?.tag.scope, { message: "the tag moved group" })
    .toBe("launch");

  // ── 4. Switch Milestones off from the UI ───────────────────────────────────
  await expect(nav(page).getByRole("link", { name: "Milestones" })).toBeVisible();
  const toggle = page.getByTestId("milestones-switch");
  await expect(toggle).toHaveAttribute("aria-checked", "true");
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", "false", { timeout: WRITE_MS });
  await expect(section).toContainText("Off · nobody in this Memex sees Milestones");
  await expect(nav(page).getByRole("link", { name: "Milestones" }), "it leaves the nav").toHaveCount(0);
});
