import type { Locator, Page } from "@playwright/test";
import { test, expect, tenantPath, emitAcEvents } from "./helpers/index.js";
import { seedOrgTenant, seedSpec } from "./helpers/retained.js";
import {
  getMilestone,
  seedMilestone,
  seedMilestonePerson,
  setMilestonesEnabled,
  startMilestone,
} from "./helpers/milestones.js";

// Journey 113 (spec-603 t-6; spec-590 issue-14) — the milestone page's header and Plan
// view edits no journey covered before (std-28). One continuous run, every act through
// the UI, each one waiting for the page to show the server's answer:
//
//   1. Change the owner, then add an assignee and remove one, through the people pickers.
//   2. Change the target date, then clear it (Plan offers Clear).
//   3. Remove a reference.
//   4. Move here: a Spec already in another milestone is found by search and moved in,
//      with a reason; it leaves the other milestone.
//   5. Once started, the target can still be changed but Clear is no longer offered.
//
// Seeding goes over the env-gated test surface only [per std-28 cl-5]. The tenant is
// per-test (std-37); every name is made up (std-31). Navigation is path-based [per std-2].

const AC5 = "mindset-prod/memex-building-itself/specs/spec-603/acs/ac-5";

const T1 =
  "the header's owner, assignees and target, a reference removed, and a Spec moved here from another milestone with a reason";

const ACS_BY_TEST: Record<string, string[]> = { [T1]: [AC5] };

test.afterEach(async ({}, testInfo) => {
  if (testInfo.status === "skipped") return;
  const acRefs = ACS_BY_TEST[testInfo.title] ?? [];
  if (acRefs.length === 0) return;
  await emitAcEvents(
    acRefs,
    testInfo.status === "passed" ? "pass" : "fail",
    `packages/ui/e2e/journey-113-spec-603-milestone-header-and-plan.spec.ts::${testInfo.title}`,
    testInfo.duration,
  );
});

test.use({ viewport: { width: 1600, height: 1000 } });
test.describe.configure({ timeout: 180_000 });

const FIRST_OPEN_MS = 30_000;
const WRITE_MS = 15_000;

const MOVE_REASON = "The export work belongs with the launch, not the cleanup";

/** Resolves on the next response to `method` on a path ending with `pathEnd`. */
const saved = (page: Page, method: string, pathEnd: string) =>
  page.waitForResponse(
    (r) => r.request().method() === method && new URL(r.url()).pathname.endsWith(pathEnd),
    { timeout: WRITE_MS },
  );

/** A `YYYY-MM-DD` calendar date `days` after today in GMT (targets are GMT dates). */
function gmtDatePlus(days: number): string {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + days)).toISOString().slice(0, 10);
}

/** Pick `name` in the people picker inside `scope` (its filter, then its option). */
async function pick(scope: Locator, name: string): Promise<void> {
  const filter = scope.getByRole("textbox", { name: "Filter people" });
  if (await filter.isVisible().catch(() => false)) await filter.fill(name.split(" ")[0]!);
  await scope.getByRole("option", { name, exact: true }).click();
}

/** Open the Target date dialog from the header (its button reads Set / Change). */
async function targetDialog(page: Page): Promise<Locator> {
  await page.getByRole("button", { name: /^(Set|Change) target date$/ }).click();
  const d = page.getByRole("dialog", { name: "Target date" });
  await expect(d).toBeVisible({ timeout: WRITE_MS });
  return d;
}

// ══════════════════════════════════════════════════════════════════════════════

test(T1, async ({ page, resources }) => {
  const tenant = await seedOrgTenant({ slug: resources.slug("j113") });
  await setMilestonesEnabled(tenant.memexId, true);
  const person = (label: string, name: string) =>
    seedMilestonePerson({ orgId: tenant.orgId, uniq: resources.uniq, label, name });
  const avery = await person("avery", "Avery Lantern");
  const rowan = await person("rowan", "Rowan Quill");
  const sage = await person("sage", "Sage Harbor");

  const firstTarget = gmtDatePlus(30);
  const keptRef = { kind: "link" as const, label: "Launch checklist", url: "https://example.com/launch-checklist" };
  const goneRef = { kind: "document" as const, label: "Old pricing memo", url: "https://example.com/old-pricing" };
  const own = await seedSpec({ memexId: tenant.memexId, title: "Checkout copy review" });
  const elsewhere = await seedSpec({ memexId: tenant.memexId, title: "Receipt export to spreadsheet" });

  const ms = await seedMilestone({
    memexId: tenant.memexId,
    title: "Harbour launch",
    tag: { kind: "new", value: `harbour-${resources.uniq}` },
    ownerEmail: avery.email,
    assigneeEmails: [rowan.email],
    targetDate: firstTarget,
    needSection: { content: "Shops close their books by hand each month." },
    references: [keptRef, goneRef],
    specDocIds: [own.docId],
  });
  const other = await seedMilestone({
    memexId: tenant.memexId,
    title: "Spring cleanup",
    tag: { kind: "new", value: `cleanup-${resources.uniq}` },
    specDocIds: [elsewhere.docId],
  });
  const msPath = tenantPath(tenant.namespaceSlug, tenant.memexSlug, `/milestones/${ms.handle}`);

  await page.goto(msPath);
  const header = page.getByTestId("milestone-header");
  await expect(header, "the page opens").toBeVisible({ timeout: FIRST_OPEN_MS });

  // ── 1. Owner, then assignees ────────────────────────────────────────────────
  const owner = page.getByTestId("milestone-header-owner");
  await expect(owner).toContainText(avery.name);
  {
    const write = saved(page, "PATCH", `/milestones/${ms.handle}`);
    await owner.getByRole("button", { name: "Change owner" }).click();
    await pick(owner, sage.name);
    expect((await write).ok(), "the owner change saved").toBe(true);
  }
  await expect(owner, "the new owner is shown").toContainText(sage.name, { timeout: WRITE_MS });
  await expect(owner).not.toContainText(avery.name);

  const assignees = page.getByTestId("milestone-header-assignees");
  await expect(assignees).toContainText(rowan.name);
  {
    const write = saved(page, "PATCH", `/milestones/${ms.handle}`);
    await assignees.getByRole("button", { name: "Edit assignees" }).click();
    await pick(assignees, avery.name);
    expect((await write).ok(), "adding an assignee saved").toBe(true);
    await page.keyboard.press("Escape");
  }
  await expect(assignees).toContainText(avery.name, { timeout: WRITE_MS });
  {
    const write = saved(page, "PATCH", `/milestones/${ms.handle}`);
    await assignees.getByRole("button", { name: `Remove ${rowan.name}` }).click();
    expect((await write).ok(), "removing an assignee saved").toBe(true);
  }
  await expect(assignees).not.toContainText(rowan.name, { timeout: WRITE_MS });
  await expect(assignees).toContainText(avery.name);

  // ── 2. Target: change it, then clear it (Plan offers Clear) ─────────────────
  const newTarget = gmtDatePlus(45);
  {
    const d = await targetDialog(page);
    await d.getByLabel("Target date").fill(newTarget);
    const write = saved(page, "PATCH", `/milestones/${ms.handle}`);
    await d.getByRole("button", { name: "Save", exact: true }).click();
    expect((await write).ok(), "the target change saved").toBe(true);
    await expect(d).toBeHidden({ timeout: WRITE_MS });
  }
  await expect.poll(async () => (await getMilestone(tenant.memexId, ms.handle))?.targetDate).toBe(newTarget);
  {
    const d = await targetDialog(page);
    const write = saved(page, "PATCH", `/milestones/${ms.handle}`);
    await d.getByRole("button", { name: "Clear target date", exact: true }).click();
    expect((await write).ok(), "clearing the target saved").toBe(true);
    await expect(d).toBeHidden({ timeout: WRITE_MS });
  }
  await expect(page.getByRole("button", { name: "Set target date" }), "no target now").toBeVisible({ timeout: WRITE_MS });
  await expect.poll(async () => (await getMilestone(tenant.memexId, ms.handle))?.targetDate).toBeNull();

  // ── 3. Remove a reference ───────────────────────────────────────────────────
  const references = page.getByTestId("milestone-references");
  await expect(references).toContainText(goneRef.label);
  {
    const write = saved(page, "PATCH", `/milestones/${ms.handle}`);
    await references.getByRole("button", { name: `Remove reference ${goneRef.label}` }).click();
    expect((await write).ok(), "removing the reference saved").toBe(true);
  }
  await expect(references).not.toContainText(goneRef.label, { timeout: WRITE_MS });
  await expect(references, "the other reference stays").toContainText(keptRef.label);

  // ── 4. Move here, with a reason ─────────────────────────────────────────────
  await page.getByRole("searchbox", { name: "Search Specs to add" }).fill("Receipt export");
  const result = page.locator(`[data-testid="milestone-spec-search-result"][data-handle="${elsewhere.handle}"]`);
  await expect(result, "the Spec in the other milestone is found").toBeVisible({ timeout: WRITE_MS });
  await result.getByRole("button", { name: `Move ${elsewhere.handle} here`, exact: true }).click();
  {
    const d = page.getByTestId("milestone-move-here-dialog");
    await expect(d).toBeVisible({ timeout: WRITE_MS });
    await expect(d, "it names the milestone it leaves").toContainText(other.handle);
    await d.getByLabel("Reason", { exact: true }).fill(MOVE_REASON);
    await d.getByRole("button", { name: "Move here", exact: true }).click();
    await expect(d).toBeHidden({ timeout: WRITE_MS });
  }
  await expect(
    page.locator(`[data-testid="milestone-spec"][data-handle="${elsewhere.handle}"]`),
    "the moved Spec is listed here",
  ).toBeVisible({ timeout: WRITE_MS });
  await expect
    .poll(async () => (await getMilestone(tenant.memexId, other.handle))?.specs.map((x) => x.handle) ?? null, {
      message: "it left the other milestone",
    })
    .not.toContain(elsewhere.handle);

  // ── 5. Started: the target can change, but Clear is no longer offered ───────
  {
    const d = await targetDialog(page);
    await d.getByLabel("Target date").fill(firstTarget);
    const write = saved(page, "PATCH", `/milestones/${ms.handle}`);
    await d.getByRole("button", { name: "Save", exact: true }).click();
    expect((await write).ok()).toBe(true);
    await expect(d).toBeHidden({ timeout: WRITE_MS });
  }
  await startMilestone({ memexId: tenant.memexId, handle: ms.handle });
  await page.reload();
  await expect(header).toBeVisible({ timeout: FIRST_OPEN_MS });
  {
    const d = await targetDialog(page);
    await expect(d.getByRole("button", { name: "Clear target date" }), "no Clear once started").toHaveCount(0);
    const later = gmtDatePlus(60);
    await d.getByLabel("Target date").fill(later);
    const write = saved(page, "PATCH", `/milestones/${ms.handle}`);
    await d.getByRole("button", { name: "Save", exact: true }).click();
    expect((await write).ok(), "a started milestone's target can still change").toBe(true);
    await expect(d).toBeHidden({ timeout: WRITE_MS });
    await expect.poll(async () => (await getMilestone(tenant.memexId, ms.handle))?.targetDate).toBe(later);
  }
});
