import type { Page } from "@playwright/test";
import { test, expect, tenantPath, emitAcEvents } from "./helpers/index.js";
import { seedOrgTenant, seedSpec } from "./helpers/retained.js";
import { getMilestone, listMilestones, seedMilestone, setMilestonesEnabled } from "./helpers/milestones.js";

// Journey 112 (spec-593 t-6) — a change after Start needs a reason (std-28; Design & UX
// § Milestones list, § Milestone page banner, § Scope changes list; dec-4, dec-6).
//
//   1. On a started milestone's Spec, remove the milestone's tag with the Spec page's tag
//      picker: nothing asks at the moment of the change (no dialog, no notice).
//   2. The Milestones list's row says "1 change needs a reason".
//   3. The milestone page shows the banner; "Show them" moves to Scope changes.
//   4. Its filter is on, "Needs a reason (1)": the one entry, "Reason needed", the Spec's
//      handle linking to its page.
//   5. Add reason with a reason.
//   6. The banner goes, the filter falls back to all changes, and the row's count clears.
//
// Every write waits for the server's answer and is re-read through the test surface (the
// pending count and the history row's reason), so an optimistic render alone can never
// pass. Seeding goes over the env-gated test surface only [per std-28 cl-5]; the tenant is
// per-test (std-37), every name is made up (std-31), navigation is path-based [per std-2].

const AC18 = "mindset-prod/memex-building-itself/specs/spec-593/acs/ac-18";

const T1 =
  "a Spec untagged after Start shows as one change needing a reason on the list and the page, and adding a reason clears it";

const ACS_BY_TEST: Record<string, string[]> = { [T1]: [AC18] };

// Hand-rolled as journeys 100 to 111 do: installAcEmission's structural test type does
// not accept the fixture-extended `test` under --strict, and this file type-checks strict.
// Pass and fail both emit; a skipped test emits nothing.
test.afterEach(async ({}, testInfo) => {
  if (testInfo.status === "skipped") return;
  const acRefs = ACS_BY_TEST[testInfo.title] ?? [];
  if (acRefs.length === 0) return;
  await emitAcEvents(
    acRefs,
    testInfo.status === "passed" ? "pass" : "fail",
    `packages/ui/e2e/journey-112-spec-593-reason-needed.spec.ts::${testInfo.title}`,
    testInfo.duration,
  );
});

test.use({ viewport: { width: 1400, height: 1000 } });
// Six steps, each waiting on real round trips.
test.describe.configure({ timeout: 150_000 });

const FIRST_OPEN_MS = 30_000;
const PAGE_MS = 15_000;
const WRITE_MS = 15_000;

const TITLE = "Harbor relaunch";
const TAG_VALUE = "harbor-relaunch";
const REASON = "The alerts wait for the depot survey; they join the next release.";

// ── The milestone as the server reads it (spec-593 t-1 / t-3's fields) ─────

interface ReasonsView {
  pendingReasonCount: number;
  pendingReasons: Array<{ kind: string; specHandle: string }>;
  specs: Array<{ handle: string }>;
  history: {
    events: Array<{ kind: string; specHandle: string | null; reason: string | null; reasonAddedChannel: string | null }>;
  };
}

async function readMilestone(memexId: string, handle: string): Promise<ReasonsView> {
  const m = await getMilestone(memexId, handle);
  if (!m) throw new Error(`readMilestone: ${handle} not found`);
  return m as unknown as ReasonsView;
}

/** The list's count for one milestone, read through the test surface. */
async function listedCount(memexId: string, handle: string): Promise<number | undefined> {
  const m = (await listMilestones(memexId)).find((x) => x.handle === handle);
  return (m as unknown as { pendingReasonCount?: number } | undefined)?.pendingReasonCount;
}

// ── Page helpers ────────────────────────────────────────────────────────────

const row = (page: Page, handle: string) => page.locator(`[data-testid="milestone-row"][data-handle="${handle}"]`);

async function openMilestonesList(page: Page, ns: string, mx: string): Promise<void> {
  await page.goto(tenantPath(ns, mx, "/milestones"));
  await expect(page.getByTestId("milestones-list"), "the ranked list").toBeVisible({ timeout: PAGE_MS });
}

// ══════════════════════════════════════════════════════════════════════════════

test(T1, async ({ page, resources }) => {
  // ── Seeding: a started milestone with three Specs ──────────────────────────
  const tenant = await seedOrgTenant({ slug: resources.slug("j112") });
  const { memexId, namespaceSlug: ns, memexSlug: mx } = tenant;
  await setMilestonesEnabled(memexId, true);
  const intake = await seedSpec({ memexId, title: "Harbor intake form" });
  const exportSpec = await seedSpec({ memexId, title: "Harbor export" });
  const alerts = await seedSpec({ memexId, title: "Harbor alerts" });
  const ms = await seedMilestone({
    memexId,
    title: TITLE,
    tag: { kind: "new", value: TAG_VALUE },
    targetDate: "2031-05-20",
    specDocIds: [intake.docId, exportSpec.docId, alerts.docId],
    start: true,
  });
  expect(ms.started, `${TITLE} is In progress`).toBe(true);
  // The premise, checked rather than assumed: nothing needs a reason yet (the joins were before Start).
  expect((await readMilestone(memexId, ms.handle)).pendingReasonCount).toBe(0);

  // ── 1. Untag a Spec after Start, on its page ───────────────────────────────
  await test.step("1. remove the milestone's tag from a Spec with the Spec page's tag picker", async () => {
    await page.goto(tenantPath(ns, mx, `/specs/${alerts.handle}`));
    const picker = page.getByTestId("tag-picker");
    await expect(picker, "the Spec page's tag picker").toBeVisible({ timeout: FIRST_OPEN_MS });
    const remove = picker.getByRole("button", { name: `Remove tag ${ms.tag.label}`, exact: true });
    await expect(remove).toBeVisible();
    const removed = page.waitForResponse(
      (r) => r.request().method() === "POST" && new URL(r.url()).pathname.endsWith(`/docs/${alerts.docId}/tags/remove`),
      { timeout: WRITE_MS },
    );
    await remove.click();
    expect((await removed).ok(), "the untag succeeded").toBe(true);
    await expect(remove).toHaveCount(0, { timeout: WRITE_MS });
    // Nothing asks at the moment of the change (owner's call, 2026-10-24).
    await expect(page.getByRole("dialog")).toHaveCount(0);

    const m = await readMilestone(memexId, ms.handle);
    expect(m.specs.map((s) => s.handle)).not.toContain(alerts.handle);
    expect(m.pendingReasonCount).toBe(1);
    expect(m.pendingReasons).toEqual([expect.objectContaining({ kind: "spec_left", specHandle: alerts.handle })]);
  });

  // ── 2. The Milestones list counts it ───────────────────────────────────────
  await test.step("2. the Milestones row says 1 change needs a reason", async () => {
    await openMilestonesList(page, ns, mx);
    expect(await listedCount(memexId, ms.handle)).toBe(1);
    await expect(row(page, ms.handle).getByTestId("milestone-row-reasons")).toHaveText("1 change needs a reason");
  });

  // ── 3. The page's banner, and Show them ────────────────────────────────────
  await test.step("3. the milestone page shows the banner; Show them goes to Scope changes", async () => {
    await row(page, ms.handle).getByRole("link", { name: TITLE }).click();
    await expect(page).toHaveURL(new RegExp(`/${ns}/${mx}/milestones/${ms.handle}$`), { timeout: PAGE_MS });
    const banner = page.getByTestId("milestone-reasons-banner");
    await expect(banner).toBeVisible({ timeout: PAGE_MS });
    await expect(banner.getByTestId("milestone-reasons-banner-text")).toHaveText(
      "1 change needs a reason. This stays here, and on the Milestones list, until someone says why.",
    );
    await banner.getByRole("link", { name: "Show them" }).click();
    await expect(page.locator("#milestone-scope-heading")).toBeFocused();
  });

  // ── 4. The filter is on, showing the one change ────────────────────────────
  await test.step("4. Needs a reason is on and shows the change, linking to the Spec", async () => {
    const filter = page.getByTestId("milestone-scope-filter");
    await expect(filter.getByRole("button", { name: "Needs a reason (1)" })).toHaveAttribute("aria-pressed", "true", {
      timeout: PAGE_MS,
    });
    await expect(filter.getByRole("button", { name: "All changes" })).toHaveAttribute("aria-pressed", "false");

    const entries = page.getByTestId("milestone-scope-changes").getByTestId("milestone-scope-change");
    await expect(entries).toHaveCount(1, { timeout: PAGE_MS });
    const entry = entries.first();
    await expect(entry).toHaveAttribute("data-kind", "spec_left");
    await expect(entry.getByTestId("milestone-scope-change-what")).toHaveText(`${alerts.handle} left the milestone`);
    await expect(entry.getByTestId("milestone-scope-change-reason-needed")).toHaveText("Reason needed");
    await expect(entry.getByRole("link", { name: alerts.handle })).toHaveAttribute(
      "href",
      new RegExp(`/${ns}/${mx}/specs/${alerts.handle}$`),
    );
  });

  // ── 5. Add reason ──────────────────────────────────────────────────────────
  await test.step("5. Add reason with a reason", async () => {
    const what = `${alerts.handle} left the milestone`;
    await page.getByRole("button", { name: `Add reason: ${what}`, exact: true }).click();
    const dialog = page.getByTestId("milestone-add-reason-dialog");
    await expect(dialog).toBeVisible();
    await expect(page.getByRole("dialog", { name: "Add a reason" })).toBeVisible();
    await expect(dialog).toContainText(what);
    await dialog.getByLabel("Reason").fill(REASON);
    const added = page.waitForResponse(
      (r) => r.request().method() === "POST" && /\/milestones\/[^/]+\/history\/[^/]+\/reason$/.test(new URL(r.url()).pathname),
      { timeout: WRITE_MS },
    );
    await dialog.getByRole("button", { name: "Add reason" }).click();
    expect((await added).ok(), "the reason was written").toBe(true);
    await expect(dialog).toBeHidden({ timeout: WRITE_MS });

    const m = await readMilestone(memexId, ms.handle);
    expect(m.pendingReasonCount).toBe(0);
    expect(m.pendingReasons).toEqual([]);
    const left = m.history.events.find((e) => e.kind === "spec_left" && e.specHandle === alerts.handle);
    expect(left?.reason).toBe(REASON);
    expect(left?.reasonAddedChannel, "a person's reason, given on the page").toBe("rest_ui");
  });

  // ── 6. The banner and the count clear ──────────────────────────────────────
  await test.step("6. the banner goes, the list shows all changes, and the row's count clears", async () => {
    await expect(page.getByTestId("milestone-reasons-banner")).toHaveCount(0, { timeout: WRITE_MS });
    // With nothing pending the toggle hides and the list falls back to all changes.
    await expect(page.getByTestId("milestone-scope-filter")).toHaveCount(0);
    await expect(page.getByTestId("milestone-scope-announcer")).toHaveText(
      "Every change now has a reason. Showing all changes.",
    );
    const entry = page
      .getByTestId("milestone-scope-changes")
      .locator(`[data-testid="milestone-scope-change"][data-kind="spec_left"]`);
    await expect(entry.getByTestId("milestone-scope-change-reason")).toHaveText(`Reason: ${REASON}`);
    await expect(entry.getByTestId("milestone-scope-change-reason-needed")).toHaveCount(0);
    await expect(entry.getByRole("button", { name: /^Add reason/ })).toHaveCount(0);

    await openMilestonesList(page, ns, mx);
    expect(await listedCount(memexId, ms.handle)).toBe(0);
    await expect(row(page, ms.handle)).toBeVisible();
    await expect(row(page, ms.handle).getByTestId("milestone-row-reasons")).toHaveCount(0);
  });
});
