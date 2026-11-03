import type { Locator, Page } from "@playwright/test";
import { test, expect, tenantPath, emitAcEvents } from "./helpers/index.js";
import { seedOrgTenant, seedSpec } from "./helpers/retained.js";
import { getMilestone, listMilestones, seedMilestone, setMilestonesEnabled } from "./helpers/milestones.js";
import { seedDoneMilestone } from "./helpers/milestone-signoff.js";

// Journey 119 (spec-599 t-6) — archiving and restoring a milestone, end to end (std-28;
// dec-4, dec-5). One continuous run, every act through the UI, each waiting for the page to
// show the server's answer, and the outcomes re-read through the test surface:
//
//   1. On a Done milestone's page, Archive from the header's ⋯ menu: a blank reason is
//      refused, then with a reason the page turns read-only under the Archived banner (no ⋯
//      menu, no Reopen milestone, no Pause or Unpause).
//   2. It leaves the Done tab; the Archived tab ("Archived · 1") lists it with its stage
//      pips, the archive line and Restore. On Manage Tags its tag sits in the collapsed
//      Archived section as "Archived with ms-N".
//   3. Open it from the Archived tab and Restore from the banner, with a reason: the page is
//      live again, it is back on the Done tab, and its tag is a live row on Manage Tags.
//   4. A milestone that isn't Done is archived from its Priorities row's ⋯ menu and restored
//      from the Archived tab: it comes back In progress, at the bottom of Priorities.
//
// Seeding goes over the env-gated test surface only [per std-28 cl-5]. The tenant is
// per-test (std-37); every name is made up (std-31). Navigation is path-based [per std-2].

const SPEC_599 = "mindset-prod/memex-building-itself/specs/spec-599/acs";
const AC1 = `${SPEC_599}/ac-1`;
const AC4 = `${SPEC_599}/ac-4`;
const AC9 = `${SPEC_599}/ac-9`;

const T1 =
  "a Done milestone is archived from its page and restored from its read-only page, and a started one is archived from its row and restored from the Archived tab";

const ACS_BY_TEST: Record<string, string[]> = { [T1]: [AC1, AC4, AC9] };

// Hand-rolled as journeys 100 to 118 do; pass and fail both emit, a skipped test nothing.
test.afterEach(async ({}, testInfo) => {
  if (testInfo.status === "skipped") return;
  const acRefs = ACS_BY_TEST[testInfo.title] ?? [];
  if (acRefs.length === 0) return;
  await emitAcEvents(
    acRefs,
    testInfo.status === "passed" ? "pass" : "fail",
    `packages/ui/e2e/journey-119-spec-599-archive-restore-milestone.spec.ts::${testInfo.title}`,
    testInfo.duration,
  );
});

test.use({ viewport: { width: 1600, height: 1000 } });
test.describe.configure({ timeout: 180_000 });

const FIRST_OPEN_MS = 30_000;
const WRITE_MS = 15_000;

const ARCHIVE_REASON = "The launch shipped; the team no longer tracks it here";
const RESTORE_REASON = "The quarterly review reads it again";
const ROW_ARCHIVE_REASON = "Paused for the season; out of the way for now";
const ROW_RESTORE_REASON = "The season is back";

// ── Page helpers ────────────────────────────────────────────────────────────

const tab = (page: Page, key: "priorities" | "done" | "archived"): Locator => page.getByTestId(`milestones-tab-${key}`);
const doneRow = (page: Page, handle: string): Locator =>
  page.locator(`[data-testid="done-milestone-row"][data-handle="${handle}"]`);
const archivedRow = (page: Page, handle: string): Locator =>
  page.locator(`[data-testid="archived-milestone-row"][data-handle="${handle}"]`);
const priorityRows = (page: Page): Locator => page.getByTestId("milestones-list").getByTestId("milestone-row");

/** Fill the Archive or Restore dialog's Reason and submit it; wait for it to close. */
async function giveReason(dialog: Locator, reason: string, action: "Archive milestone" | "Restore milestone"): Promise<void> {
  await dialog.getByLabel("Reason", { exact: true }).fill(reason);
  await dialog.getByRole("button", { name: action, exact: true }).click();
  await expect(dialog).toBeHidden({ timeout: WRITE_MS });
}

interface ArchiveView {
  archived: unknown | null;
  stage: string;
}

/** The milestone as the test surface reads it, archived or live (the read includes archived ones). */
async function readMilestone(memexId: string, handle: string): Promise<ArchiveView | null> {
  return (await getMilestone(memexId, handle)) as unknown as ArchiveView | null;
}

// ══════════════════════════════════════════════════════════════════════════════

test(T1, async ({ page, resources }) => {
  const tenant = await seedOrgTenant({ slug: resources.slug("j119") });
  const { memexId, namespaceSlug: ns, memexSlug: mx } = tenant;
  await setMilestonesEnabled(memexId, true);
  const done = await seedDoneMilestone({ memexId });
  expect(done.warnings).toEqual([]);
  const ms = done.milestone;
  const first = await seedSpec({ memexId, title: "Quill route planner" });
  const second = await seedSpec({ memexId, title: "Quill depot survey" });
  const started = await seedMilestone({
    memexId,
    title: "Quill depots",
    tag: { kind: "new", value: `quill-${resources.uniq}` },
    targetDate: "2031-06-12",
    specDocIds: [first.docId],
    start: true,
  });
  const other = await seedMilestone({
    memexId,
    title: "Quill routes",
    tag: { kind: "new", value: `routes-${resources.uniq}` },
    targetDate: "2031-07-01",
    specDocIds: [second.docId],
  });
  const msPath = tenantPath(ns, mx, `/milestones/${ms.handle}`);
  const listPath = (t?: string) => tenantPath(ns, mx, t ? `/milestones?tab=${t}` : "/milestones");
  const tagsPath = tenantPath(ns, mx, "/specs/tags");
  const liveTagRow = page
    .getByTestId("tag-row")
    .filter({ has: page.getByRole("button", { name: `Rename ${ms.tag.label}`, exact: true }) });

  // ── 1. Archive the Done milestone from its header's ⋯ menu ─────────────────
  await test.step("1. archive from the page header: a reason is required, then the page is read-only", async () => {
    await page.goto(msPath);
    const header = page.getByTestId("milestone-header");
    await expect(header, "the page opens").toBeVisible({ timeout: FIRST_OPEN_MS });
    await expect(page.getByRole("button", { name: "Reopen milestone" }), "a live Done page offers Reopen").toBeVisible();
    await header.getByRole("button", { name: "Milestone actions", exact: true }).click();
    await header.getByRole("menuitem", { name: "Archive", exact: true }).click();
    const dialog = page.getByTestId("milestone-archive-dialog");
    await expect(dialog).toBeVisible({ timeout: WRITE_MS });
    await expect(page.getByRole("dialog", { name: `Archive ${ms.handle}: ${ms.title}` })).toBeVisible();
    await expect(dialog.getByTestId("milestone-archive-text")).toContainText("is archived with it");

    await dialog.getByRole("button", { name: "Archive milestone", exact: true }).click();
    await expect(dialog.getByRole("alert"), "a blank reason is refused").toHaveText("Give a reason.");
    await expect(dialog).toBeVisible();
    expect((await readMilestone(memexId, ms.handle))?.archived ?? null, "nothing was archived").toBeNull();

    await giveReason(dialog, ARCHIVE_REASON, "Archive milestone");
    const banner = page.getByTestId("milestone-archived-banner");
    await expect(banner, "the Archived banner").toBeVisible({ timeout: WRITE_MS });
    await expect(banner).toContainText("Archived");
    await expect(banner).toContainText(ARCHIVE_REASON);
    await expect(banner.getByTestId("milestone-restore-button")).toBeVisible();
    // Read-only: no write control is offered.
    await expect(page.getByRole("button", { name: "Milestone actions" }), "no ⋯ menu").toHaveCount(0);
    await expect(page.getByRole("button", { name: "Reopen milestone" }), "no Reopen").toHaveCount(0);
    await expect(page.getByTestId("milestone-pause-button")).toHaveCount(0);
    await expect(page.getByTestId("milestone-unpause-button"), "not paused, so no Unpause").toHaveCount(0);
    expect((await readMilestone(memexId, ms.handle))?.archived, "the server says archived").toBeTruthy();
  });

  // ── 2. The lists: gone from Done, on the Archived tab; its tag archived with it ──
  await test.step("2. it leaves the Done tab for the Archived tab, and its tag is archived with it", async () => {
    await page.goto(listPath("done"));
    await expect(page.getByTestId("done-milestones-empty"), "its only Done milestone is gone").toBeVisible({
      timeout: FIRST_OPEN_MS,
    });
    await expect(doneRow(page, ms.handle), "not on the Done tab").toHaveCount(0);
    await expect(tab(page, "archived")).toHaveText("Archived · 1", { timeout: WRITE_MS });
    await tab(page, "archived").click();
    const row = archivedRow(page, ms.handle);
    await expect(row, "on the Archived tab").toBeVisible({ timeout: WRITE_MS });
    await expect(row).toContainText(ms.title);
    await expect(row.getByTestId("milestone-stage-pips"), "stage pips, as on Priorities").toHaveCount(1);
    await expect(row.getByTestId("milestone-row-stage")).toHaveText("Done");
    await expect(row.getByTestId("archived-milestone-line")).toContainText(ARCHIVE_REASON);
    await expect(row.getByRole("button", { name: `Restore ${ms.title}`, exact: true })).toBeVisible();
    expect((await listMilestones(memexId)).map((m) => m.handle), "not on Priorities").not.toContain(ms.handle);

    await page.goto(tagsPath);
    await expect(page.getByTestId("manage-tags-new")).toBeVisible({ timeout: FIRST_OPEN_MS });
    await expect(liveTagRow, "its tag left the live tags").toHaveCount(0);
    await page.getByRole("button", { name: /^Archived \(\d+\)$/ }).click();
    const archivedTag = page.getByTestId("archived-tag-row").filter({ hasText: `Archived with ${ms.handle}` });
    await expect(archivedTag, "archived with its milestone").toHaveCount(1);
    await expect(archivedTag).toContainText(ms.tag.value);
  });

  // ── 3. Open it from the Archived tab; Restore from the banner ──────────────
  await test.step("3. restore from the read-only page's banner: live again, on the Done tab, its tag live", async () => {
    await page.goto(listPath("archived"));
    await archivedRow(page, ms.handle).getByRole("link", { name: ms.title }).click();
    await expect(page).toHaveURL(new RegExp(`/${ns}/${mx}/milestones/${ms.handle}$`), { timeout: WRITE_MS });
    const banner = page.getByTestId("milestone-archived-banner");
    await expect(banner).toBeVisible({ timeout: FIRST_OPEN_MS });
    await expect(page.getByTestId("milestone-done-view"), "the Done record, read-only").toBeVisible();
    await expect(page.getByRole("button", { name: "Reopen milestone" })).toHaveCount(0);
    await banner.getByTestId("milestone-restore-button").click();
    const dialog = page.getByTestId("milestone-restore-dialog");
    await expect(dialog).toBeVisible({ timeout: WRITE_MS });
    await expect(page.getByRole("dialog", { name: `Restore ${ms.handle}: ${ms.title}` })).toBeVisible();
    await giveReason(dialog, RESTORE_REASON, "Restore milestone");
    await expect(banner, "the banner goes").toHaveCount(0, { timeout: WRITE_MS });
    await expect(page.getByRole("button", { name: "Milestone actions" }), "the ⋯ menu is back").toBeVisible();
    await expect(page.getByRole("button", { name: "Reopen milestone" })).toBeVisible();
    expect((await readMilestone(memexId, ms.handle))?.archived ?? null).toBeNull();

    await page.goto(listPath("done"));
    await expect(doneRow(page, ms.handle), "back on the Done tab").toBeVisible({ timeout: FIRST_OPEN_MS });
    await expect(tab(page, "archived")).toHaveText("Archived · 0", { timeout: WRITE_MS });

    await page.goto(tagsPath);
    await expect(page.getByTestId("manage-tags-new")).toBeVisible({ timeout: FIRST_OPEN_MS });
    await expect(liveTagRow, "its tag is live again").toHaveCount(1, { timeout: WRITE_MS });
    await expect(page.getByTestId("archived-tag-row").filter({ hasText: `Archived with ${ms.handle}` })).toHaveCount(0);
  });

  // ── 4. A started milestone: archive from its row, restore from the Archived tab ─
  await test.step("4. a started milestone archived from its row comes back In progress, at the bottom of Priorities", async () => {
    await page.goto(listPath());
    await expect(priorityRows(page)).toHaveCount(2, { timeout: FIRST_OPEN_MS });
    const row = page.locator(`[data-testid="milestone-row"][data-handle="${started.handle}"]`);
    await row.getByRole("button", { name: "Actions for Quill depots", exact: true }).click();
    await row.getByRole("menuitem", { name: "Archive", exact: true }).click();
    const dialog = page.getByTestId("milestone-archive-dialog");
    await expect(dialog).toBeVisible({ timeout: WRITE_MS });
    await expect(dialog.getByTestId("milestone-archive-not-done"), "it says which Specs aren't Done").toBeVisible();
    await giveReason(dialog, ROW_ARCHIVE_REASON, "Archive milestone");
    await expect(row, "it left Priorities").toHaveCount(0, { timeout: WRITE_MS });
    await expect(priorityRows(page)).toHaveCount(1);

    await tab(page, "archived").click();
    const archived = archivedRow(page, started.handle);
    await expect(archived).toBeVisible({ timeout: WRITE_MS });
    await expect(archived.getByTestId("milestone-row-stage")).toHaveText("In progress");
    await archived.getByRole("button", { name: "Restore Quill depots", exact: true }).click();
    const restore = page.getByTestId("milestone-restore-dialog");
    await expect(restore).toBeVisible({ timeout: WRITE_MS });
    await expect(restore.getByTestId("milestone-restore-text")).toContainText("at the bottom of the Milestones list");
    await giveReason(restore, ROW_RESTORE_REASON, "Restore milestone");
    await expect(archived, "it left the Archived tab").toHaveCount(0, { timeout: WRITE_MS });

    await tab(page, "priorities").click();
    await expect(priorityRows(page)).toHaveCount(2, { timeout: WRITE_MS });
    await expect(priorityRows(page).last(), "at the bottom of Priorities").toHaveAttribute("data-handle", started.handle);
    const ranked = await listMilestones(memexId);
    expect(ranked.map((m) => m.handle)).toEqual([other.handle, started.handle]);
    expect(ranked.find((m) => m.handle === started.handle)?.stage).toBe("in_progress");
  });
});
