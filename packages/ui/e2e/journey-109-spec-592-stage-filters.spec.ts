import type { Locator, Page } from "@playwright/test";
import { test, expect, tenantPath, emitAcEvents, type TestResources } from "./helpers/index.js";
import { seedOrgTenant, seedSpec, type SeededOrgTenant } from "./helpers/retained.js";
import { listMilestones, seedMilestone, setMilestonesEnabled, type SeededMilestone } from "./helpers/milestones.js";

// Journey 109 (spec-592 t-11, journey 2) — the Priorities tab's stage filters (std-28;
// Design & UX § Stage filters, prototype story 4).
//
//   1. Four seeded milestones, two in Plan and two In progress. The chip row reads
//      All 4 · Plan 2 · In progress 2 · Sign off 0, with All pressed.
//   2. Choose In progress: only the two In progress rows show, keeping the priority
//      numbers they hold in the whole list (2 and 4), and the URL carries ?stage=.
//   3. While filtered, Move to top from the lower row's ⋯ menu: the move is relative to
//      the visible rows, so it lands directly above the other In progress milestone
//      (priority 2), not at the top of the whole list. Read back through the test surface.
//   4. Reload: the chip is still pressed and the same rows show, numbers kept.
//   5. Sign off has none: "No milestones in Sign off."
//   6. All restores the whole list in the server's order, and the parameter is gone.
//
// Every move waits for the server's answer and is re-read through the test surface, so
// an optimistic render alone can never pass. Seeding goes over the env-gated test surface
// only [per std-28 cl-5]; each test gets its own tenant (std-37), every name is made up
// (std-31), and navigation is path-based [per std-2].

const AC27 = "mindset-prod/memex-building-itself/specs/spec-592/acs/ac-27";

const T1 =
  "the Priorities tab filters by stage: rows keep their numbers, a filtered move stays among the visible rows, reload keeps the chip and All restores the list";

const ACS_BY_TEST: Record<string, string[]> = { [T1]: [AC27] };

// Hand-rolled as journeys 100 to 107 do: installAcEmission's structural test type does
// not accept the fixture-extended `test` under --strict, and this file type-checks strict.
// Pass and fail both emit; a skipped test emits nothing.
test.afterEach(async ({}, testInfo) => {
  if (testInfo.status === "skipped") return;
  const acRefs = ACS_BY_TEST[testInfo.title] ?? [];
  if (acRefs.length === 0) return;
  await emitAcEvents(
    acRefs,
    testInfo.status === "passed" ? "pass" : "fail",
    `packages/ui/e2e/journey-109-spec-592-stage-filters.spec.ts::${testInfo.title}`,
    testInfo.duration,
  );
});

test.use({ viewport: { width: 1400, height: 900 } });
// Seeding four milestones, a move and a reload, each waiting on real round trips.
test.describe.configure({ timeout: 120_000 });

const FIRST_OPEN_MS = 30_000;
const RELOAD_MS = 15_000;
const WRITE_MS = 15_000;
const TARGET = "2031-05-20";

// ── Seeding ─────────────────────────────────────────────────────────────────

interface StagedTenant {
  tenant: SeededOrgTenant;
  /** Rank order: Orchard pilot (Plan), Beacon review (In progress), Kestrel rollout (Plan), Heron survey (In progress). */
  orchard: SeededMilestone;
  beacon: SeededMilestone;
  kestrel: SeededMilestone;
  heron: SeededMilestone;
}

/** Four milestones ranked in seeding order, the two In progress ones not side by side. */
async function seedStagedTenant(resources: TestResources): Promise<StagedTenant> {
  const tenant = await seedOrgTenant({ slug: resources.slug("j109") });
  const { memexId } = tenant;
  await setMilestonesEnabled(memexId, true);
  const spec = async (title: string) => (await seedSpec({ memexId, title })).docId;

  const orchard = await seedMilestone({
    memexId,
    title: "Orchard pilot",
    tag: { kind: "new", value: "orchard-pilot" },
    specDocIds: [await spec("Orchard intake form")],
  });
  const beacon = await seedMilestone({
    memexId,
    title: "Beacon review",
    tag: { kind: "new", value: "beacon-review" },
    targetDate: TARGET,
    specDocIds: [await spec("Beacon checklist")],
    start: true,
  });
  const kestrel = await seedMilestone({
    memexId,
    title: "Kestrel rollout",
    tag: { kind: "new", value: "kestrel-rollout" },
  });
  const heron = await seedMilestone({
    memexId,
    title: "Heron survey",
    tag: { kind: "new", value: "heron-survey" },
    targetDate: TARGET,
    specDocIds: [await spec("Heron field notes")],
    start: true,
  });
  return { tenant, orchard, beacon, kestrel, heron };
}

// ── Page helpers ────────────────────────────────────────────────────────────

const rows = (page: Page): Locator => page.getByTestId("milestone-row");

const row = (page: Page, handle: string): Locator =>
  page.locator(`[data-testid="milestone-row"][data-handle="${handle}"]`);

const chip = (page: Page, key: "all" | "plan" | "in_progress" | "sign_off"): Locator =>
  page.getByTestId(`milestones-stage-chip-${key}`);

/** Each shown row as [handle, its priority number], in page order. */
async function shownRows(page: Page): Promise<Array<[string, string]>> {
  return rows(page).evaluateAll((els) =>
    els.map(
      (el) =>
        [
          el.getAttribute("data-handle") ?? "",
          el.querySelector('[data-testid="milestone-row-rank"]')?.textContent?.trim() ?? "",
        ] as [string, string],
    ),
  );
}

async function expectShownRows(page: Page, expected: Array<[string, number]>, message: string): Promise<void> {
  await expect
    .poll(() => shownRows(page), { timeout: WRITE_MS, message })
    .toEqual(expected.map(([handle, n]) => [handle, String(n)]));
}

/** The server's order and numbers, through the test surface. */
async function storedRanks(memexId: string): Promise<Array<[string, number]>> {
  return (await listMilestones(memexId)).map((m) => [m.handle, m.position]);
}

/** Which chip is pressed: exactly one, the one named. */
async function expectPressed(page: Page, key: "all" | "plan" | "in_progress" | "sign_off"): Promise<void> {
  for (const k of ["all", "plan", "in_progress", "sign_off"] as const) {
    await expect(chip(page, k), `${k} chip pressed state`).toHaveAttribute("aria-pressed", String(k === key));
  }
}

const stageParam = (page: Page): string | null => new URL(page.url()).searchParams.get("stage");

// ══════════════════════════════════════════════════════════════════════════════

test(T1, async ({ page, resources }) => {
  const { tenant, orchard, beacon, kestrel, heron } = await seedStagedTenant(resources);
  const { memexId } = tenant;

  // The premise, checked rather than assumed: the stages and ranks are what the seeding meant.
  const seeded = await listMilestones(memexId);
  expect(seeded.map((m) => [m.handle, m.position, m.stage])).toEqual([
    [orchard.handle, 1, "plan"],
    [beacon.handle, 2, "in_progress"],
    [kestrel.handle, 3, "plan"],
    [heron.handle, 4, "in_progress"],
  ]);

  // ── 1. The chip row, with counts, and All pressed ─────────────────────────
  await page.goto(tenantPath(tenant.namespaceSlug, tenant.memexSlug, "/milestones"));
  await expect(page.getByTestId("milestones-list"), "the ranked list after first open").toBeVisible({
    timeout: FIRST_OPEN_MS,
  });
  const chips = page.getByRole("group", { name: "Filter by stage" });
  await expect(chips.getByRole("button")).toHaveText(["All 4", "Plan 2", "In progress 2", "Sign off 0"]);
  await expectPressed(page, "all");
  await expectShownRows(page, await storedRanks(memexId), "every row before filtering");

  // ── 2. In progress: only those rows, keeping their numbers ────────────────
  await chip(page, "in_progress").click();
  await expectPressed(page, "in_progress");
  await expect.poll(() => stageParam(page), { message: "the chip is in the URL" }).toBe("in_progress");
  await expectShownRows(page, [[beacon.handle, 2], [heron.handle, 4]], "only the In progress rows, numbers kept");
  for (const m of [beacon, heron]) {
    await expect(row(page, m.handle).getByTestId("milestone-row-stage")).toHaveText("In progress");
  }

  // ── 3. A move while filtered is relative to the visible rows ──────────────
  // Heron survey is the lower visible row; Move to top places it above Beacon review,
  // the top VISIBLE row, so it takes priority 2 and Orchard pilot keeps priority 1.
  await page.getByRole("button", { name: "Actions for Heron survey", exact: true }).click();
  const menu = page.getByRole("menu", { name: "Actions for Heron survey" });
  await expect(menu).toBeVisible();
  const ranked = page.waitForResponse(
    (r) => r.request().method() === "POST" && new URL(r.url()).pathname.endsWith(`/milestones/${heron.handle}/rank`),
    { timeout: WRITE_MS },
  );
  await menu.getByRole("menuitem", { name: "Move to top" }).click();
  const rankResponse = await ranked;
  expect(rankResponse.ok(), "the rank write succeeded").toBe(true);
  expect(rankResponse.request().postDataJSON(), "the move names the visible neighbour").toEqual({
    before: beacon.handle,
  });

  const afterMove: Array<[string, number]> = [
    [orchard.handle, 1],
    [heron.handle, 2],
    [beacon.handle, 3],
    [kestrel.handle, 4],
  ];
  expect(await storedRanks(memexId)).toEqual(afterMove);
  await expectShownRows(page, [[heron.handle, 2], [beacon.handle, 3]], "the filtered rows after the move");
  await expectPressed(page, "in_progress");

  // ── 4. Reload keeps the chip ──────────────────────────────────────────────
  await page.reload();
  await expect(page.getByTestId("milestones-list"), "the ranked list after reload").toBeVisible({
    timeout: RELOAD_MS,
  });
  expect(stageParam(page)).toBe("in_progress");
  await expectPressed(page, "in_progress");
  await expectShownRows(page, [[heron.handle, 2], [beacon.handle, 3]], "the filtered rows after reload");

  // ── 5. An empty stage says so ─────────────────────────────────────────────
  await chip(page, "sign_off").click();
  await expectPressed(page, "sign_off");
  await expect(page.getByTestId("milestones-stage-empty")).toHaveText("No milestones in Sign off.");
  await expect(rows(page)).toHaveCount(0);

  // ── 6. All restores the whole list ────────────────────────────────────────
  await chip(page, "all").click();
  await expectPressed(page, "all");
  await expect.poll(() => stageParam(page), { message: "All removes the parameter" }).toBeNull();
  await expect(page.getByTestId("milestones-stage-empty")).toHaveCount(0);
  await expectShownRows(page, afterMove, "every row, in the server's order");
});
