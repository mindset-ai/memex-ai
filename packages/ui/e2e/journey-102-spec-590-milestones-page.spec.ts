import type { Locator, Page } from "@playwright/test";
import { milestoneStageLabel } from "@memex/shared";
import { test, expect, tenantPath, emitAcEvents, type TestResources } from "./helpers/index.js";
import {
  getBoardOrder,
  seedOrgTenant,
  seedSpec,
  setDocStatus,
  type SeededOrgTenant,
} from "./helpers/retained.js";
import {
  listMilestones,
  seedMilestone,
  setMilestonesEnabled,
  type MilestoneListEntry,
  type SeededMilestone,
} from "./helpers/milestones.js";

// Journey 102 (spec-590 t-20; numbered 101 until t-26) — journey B: the ranked Milestones page, and a Memex
// with Milestones off (std-28; prototype story 4 without filters or pausing).
//
//   1. Three seeded milestones list in rank order, each row with its stage, Specs,
//      target and status. The target and status words are the server's: the journey
//      reads them from /api/__test__/milestones and asserts the page shows exactly
//      those, so the browser computes nothing (ac-19's rule, seen end to end).
//   2. Drag the third milestone to the top: the order holds after a reload, and the
//      moved milestone's Specs keep their board places. The board order, keys
//      included, is read through the test surface before and after and must not move.
//   3. Keyboard only: Tab to a row's ⋯ button ("Actions for <title>"), open it, choose
//      Move up. The rank changes, and focus is on that row's ⋯ button. Then Move down
//      from the same button: that move re-inserts the row's own <li>, the case t-15's
//      H1 fix is about, and focus must still land back on the row's ⋯ button.
//   4. A Memex with Milestones off: no Milestones nav item, and both /milestones and
//      /milestones/ms-1 show "Milestones is not enabled for this Memex".
//
// The drag is REAL, as in journey 100: Playwright's mouse drives Chromium's native
// HTML5 drag-and-drop from the row's drag handle onto the upper half of the first
// row (the gap above it), so the list's own dragstart / dragover / drop handlers run.
// Every move waits for the server's answer and is re-read through the test surface,
// so an optimistic render alone can never pass.
//
// Seeding goes over the env-gated test surface only [per std-28 cl-5]; each test
// gets its own fresh tenant (per-test slugs, std-37), and every name is made up
// (std-31). Navigation is path-based [per std-2].

const AC43 = "mindset-prod/memex-building-itself/specs/spec-590/acs/ac-43";

const T1 = "the Milestones page lists seeded milestones in rank order, and a drag to the top holds without moving any Spec on the board";
const T2 = "Move up from a row's ⋯ menu, using the keyboard only, re-ranks it and gives focus back to its ⋯ button";
const T3 = "a Memex with Milestones off has no Milestones nav item, and milestones URLs say it is not enabled";

const ACS_BY_TEST: Record<string, string[]> = { [T1]: [AC43], [T2]: [AC43], [T3]: [AC43] };

// Hand-rolled as journey 100 does: installAcEmission's structural test type does not
// accept the fixture-extended `test` under --strict, and this file type-checks strict.
// Pass and fail both emit; a skipped test emits nothing.
test.afterEach(async ({}, testInfo) => {
  if (testInfo.status === "skipped") return;
  const acRefs = ACS_BY_TEST[testInfo.title] ?? [];
  if (acRefs.length === 0) return;
  await emitAcEvents(
    acRefs,
    testInfo.status === "passed" ? "pass" : "fail",
    `packages/ui/e2e/journey-102-spec-590-milestones-page.spec.ts::${testInfo.title}`,
    testInfo.duration,
  );
});

test.use({ viewport: { width: 1400, height: 900 } });
// Each test opens the page, reloads it and waits on real round trips.
test.describe.configure({ timeout: 90_000 });

const FIRST_OPEN_MS = 30_000;
const RELOAD_MS = 15_000;
const DISABLED_TEXT = "Milestones is not enabled for this Memex";

// ── Seeding ─────────────────────────────────────────────────────────────────

interface RankedTenant {
  tenant: SeededOrgTenant;
  /** In seeded rank order: Orchard pilot, Beacon review, Kestrel rollout. */
  milestones: readonly [SeededMilestone, SeededMilestone, SeededMilestone];
  /** What each row's Specs column must say, by handle ("n/N done", "No Specs yet", "N Specs, none started"). */
  specsDone: Record<string, string>;
}

/**
 * A Memex with Milestones on and three milestones, ranked in seeding order:
 *   1. Orchard pilot: started (In progress), a target, two Specs, one of them Done.
 *   2. Beacon review: Plan, a target, no Specs.
 *   3. Kestrel rollout: Plan, two Specs, no target.
 * Plus one Spec in no milestone, so the board holds more than the milestones' Specs.
 */
async function seedRankedTenant(resources: TestResources, prefix: string): Promise<RankedTenant> {
  const tenant = await seedOrgTenant({ slug: resources.slug(prefix) });
  const { memexId } = tenant;
  await setMilestonesEnabled(memexId, true);

  const spec = (title: string) => seedSpec({ memexId, title });
  const orchardIntake = await spec("Orchard intake form");
  const orchardExport = await spec("Orchard export");
  const kestrelAlerts = await spec("Kestrel alerts");
  const kestrelDigest = await spec("Kestrel digest");
  await spec("Wren notes");

  const orchard = await seedMilestone({
    memexId,
    title: "Orchard pilot",
    tag: { kind: "new", value: "orchard-pilot" },
    targetDate: "2031-05-20",
    specDocIds: [orchardIntake.docId, orchardExport.docId],
    start: true,
  });
  await setDocStatus({ memexId, docId: orchardExport.docId, status: "done" });
  const beacon = await seedMilestone({
    memexId,
    title: "Beacon review",
    tag: { kind: "new", value: "beacon-review" },
    targetDate: "2031-08-01",
  });
  const kestrel = await seedMilestone({
    memexId,
    title: "Kestrel rollout",
    tag: { kind: "new", value: "kestrel-rollout" },
    specDocIds: [kestrelAlerts.docId, kestrelDigest.docId],
  });
  expect(orchard.started, "Orchard pilot is In progress").toBe(true);

  return {
    tenant,
    milestones: [orchard, beacon, kestrel],
    // t-28: "No Specs yet" with none; "N Specs, none started" in Plan while none has reached Build.
    specsDone: { [orchard.handle]: "1/2 done", [beacon.handle]: "No Specs yet", [kestrel.handle]: "2 Specs, none started" },
  };
}

// ── Page helpers ────────────────────────────────────────────────────────────

const rows = (page: Page): Locator => page.getByTestId("milestone-row");

const row = (page: Page, handle: string): Locator =>
  page.locator(`[data-testid="milestone-row"][data-handle="${handle}"]`);

const menuButton = (page: Page, title: string): Locator =>
  page.getByRole("button", { name: `Actions for ${title}`, exact: true });

/** The handles of the rows in the order the page shows them. */
async function shownOrder(page: Page): Promise<string[]> {
  return rows(page).evaluateAll((els) => els.map((el) => el.getAttribute("data-handle") ?? ""));
}

async function expectShownOrder(page: Page, expected: readonly string[]): Promise<void> {
  await expect
    .poll(() => shownOrder(page), { timeout: 10_000, message: "milestone rows in rank order" })
    .toEqual(expected);
}

/** The order the SERVER stores, read through the test surface. */
async function storedOrder(memexId: string): Promise<string[]> {
  return (await listMilestones(memexId)).map((m) => m.handle);
}

async function openMilestones(page: Page, tenant: SeededOrgTenant): Promise<void> {
  await page.goto(tenantPath(tenant.namespaceSlug, tenant.memexSlug, "/milestones"));
  await expect(page.getByTestId("milestones-list"), "the ranked list after first open").toBeVisible({
    timeout: FIRST_OPEN_MS,
  });
}

async function reloadMilestones(page: Page): Promise<void> {
  await page.reload();
  await expect(page.getByTestId("milestones-list"), "the ranked list after reload").toBeVisible({
    timeout: RELOAD_MS,
  });
}

const rankSaved = (page: Page, handle: string) =>
  page.waitForResponse(
    (r) =>
      r.request().method() === "POST" &&
      new URL(r.url()).pathname.endsWith(`/milestones/${handle}/rank`),
    { timeout: 15_000 },
  );

/**
 * Every row shows what the server sent for it: rank, title, stage, target and status
 * exactly as /api/__test__/milestones returns them, and the Specs count the seeding
 * implies. The rows are in the server's rank order.
 */
async function expectRowsMatchServer(page: Page, ranked: RankedTenant): Promise<MilestoneListEntry[]> {
  const server = await listMilestones(ranked.tenant.memexId);
  await expectShownOrder(page, server.map((m) => m.handle));
  for (const m of server) {
    const r = row(page, m.handle);
    expect(m.statusText, `${m.handle} has a status from the server`).not.toBe("");
    await expect(r.getByTestId("milestone-row-rank"), `${m.handle} rank`).toHaveText(String(m.position));
    await expect(r.getByTestId("milestone-row-title"), `${m.handle} title`).toHaveText(m.title);
    await expect(r.getByTestId("milestone-row-stage"), `${m.handle} stage`).toHaveText(milestoneStageLabel(m.stage));
    await expect(r.getByTestId("milestone-row-target"), `${m.handle} target`).toHaveText(m.targetLabel);
    await expect(r.getByTestId("milestone-row-status"), `${m.handle} status`).toHaveText(m.statusText);
    await expect(r.getByTestId("milestone-row-specs"), `${m.handle} Specs`).toContainText(
      ranked.specsDone[m.handle] ?? "missing",
    );
  }
  return server;
}

/** Drag `source` (a row) by its handle onto the upper half of `target` (the gap above it). */
async function dragRowAbove(page: Page, source: Locator, target: Locator): Promise<void> {
  const handle = source.getByTestId("milestone-drag-handle");
  await handle.scrollIntoViewIfNeeded();
  const from = await handle.boundingBox();
  const to = await target.boundingBox();
  if (!from || !to) throw new Error("dragRowAbove: a row or its drag handle is not rendered");

  const sx = from.x + from.width / 2;
  const sy = from.y + from.height / 2;
  const tx = to.x + to.width / 2;
  const ty = to.y + to.height * 0.25;

  await page.mouse.move(sx, sy);
  await page.mouse.down();
  // A small first hop starts the native drag; the stepped move fires dragover along
  // the way and finally over the target's upper half.
  await page.mouse.move(sx + 8, sy + 8, { steps: 4 });
  await page.mouse.move(tx, ty, { steps: 20 });
  await page.mouse.move(tx, ty + 1, { steps: 2 });
  await page.mouse.up();
}

/** Press Tab, and only Tab, until `target` has focus. */
async function tabUntilFocused(page: Page, target: Locator, maxPresses = 200): Promise<void> {
  for (let i = 0; i < maxPresses; i += 1) {
    await page.keyboard.press("Tab");
    if (await target.evaluate((el) => el === document.activeElement)) return;
  }
  throw new Error(`tabUntilFocused: no focus on the target after ${maxPresses} Tab presses`);
}

// ══════════════════════════════════════════════════════════════════════════════
// 1 + 2 — the ranked list, then a drag to the top that holds and moves no Spec
// ══════════════════════════════════════════════════════════════════════════════

test(T1, async ({ page, resources }) => {
  const ranked = await seedRankedTenant(resources, "j102a");
  const { tenant } = ranked;
  const [orchard, beacon, kestrel] = ranked.milestones;

  await openMilestones(page, tenant);
  // The switch is on, so the nav carries Milestones (the positive side of test 3).
  await expect(page.getByTestId("primary-nav").getByRole("link", { name: "Milestones" })).toBeVisible();

  // 1. Rank order, with stage, Specs, target and status as the server sent them.
  const seeded = await expectRowsMatchServer(page, ranked);
  expect(seeded.map((m) => [m.handle, m.position])).toEqual([
    [orchard.handle, 1],
    [beacon.handle, 2],
    [kestrel.handle, 3],
  ]);
  // The premise, checked rather than assumed: the three rows say different things.
  expect(seeded.map((m) => m.stage)).toEqual(["in_progress", "plan", "plan"]);
  expect(seeded[2]!.targetDate, "Kestrel rollout has no target").toBeNull();
  expect(new Set(seeded.map((m) => m.statusText)).size).toBe(3);

  // 2. Drag the third to the top. The board order, keys included, must not move.
  const boardBefore = await getBoardOrder(tenant.memexId);
  expect(boardBefore.map((s) => s.title)).toEqual(
    expect.arrayContaining(["Kestrel alerts", "Kestrel digest"]),
  );

  const saved = rankSaved(page, kestrel.handle);
  await dragRowAbove(page, row(page, kestrel.handle), row(page, orchard.handle));
  expect((await saved).ok(), "the rank write succeeded").toBe(true);

  const afterDrag = [kestrel.handle, orchard.handle, beacon.handle];
  await expectShownOrder(page, afterDrag);
  await expect(page.getByTestId("milestones-rerank-note")).toContainText(
    `Only ${kestrel.handle} moved. Its Specs keep their places on the boards.`,
  );
  expect(await storedOrder(tenant.memexId)).toEqual(afterDrag);

  await reloadMilestones(page);
  await expectShownOrder(page, afterDrag);
  await expect(row(page, kestrel.handle).getByTestId("milestone-row-rank")).toHaveText("1");
  await expectRowsMatchServer(page, ranked);

  // The moved milestone's Specs kept their board places: the whole board, every key.
  expect(await getBoardOrder(tenant.memexId)).toEqual(boardBefore);
});

// ══════════════════════════════════════════════════════════════════════════════
// 3 — keyboard only: ⋯ → Move up re-ranks, and focus returns to the row's ⋯
// ══════════════════════════════════════════════════════════════════════════════

test(T2, async ({ page, resources }) => {
  const ranked = await seedRankedTenant(resources, "j102b");
  const { tenant } = ranked;
  const [orchard, beacon, kestrel] = ranked.milestones;

  await openMilestones(page, tenant);
  await expectShownOrder(page, [orchard.handle, beacon.handle, kestrel.handle]);

  // From the top of the page, Tab only, to Kestrel rollout's ⋯ button.
  const button = menuButton(page, "Kestrel rollout");
  await tabUntilFocused(page, button);
  await expect(button).toBeFocused();

  // Enter opens the menu on its first item; the last row cannot move down.
  await page.keyboard.press("Enter");
  const menu = page.getByRole("menu", { name: "Actions for Kestrel rollout" });
  await expect(menu).toBeVisible();
  // spec-592 t-9: Pause milestone follows the move items; spec-599 t-4: then Archive, last.
  await expect(menu.getByRole("menuitem")).toHaveText(["Move to top", "Move up", "Pause milestone", "Archive"]);
  await expect(menu.getByRole("menuitem", { name: "Move to top" })).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(menu.getByRole("menuitem", { name: "Move up" })).toBeFocused();

  const saved = rankSaved(page, kestrel.handle);
  await page.keyboard.press("Enter");
  expect((await saved).ok(), "the rank write succeeded").toBe(true);

  const afterMove = [orchard.handle, kestrel.handle, beacon.handle];
  await expectShownOrder(page, afterMove);
  await expect(menu).toBeHidden();
  await expect(row(page, kestrel.handle).getByTestId("milestone-row-rank")).toHaveText("2");
  await expect(page.getByTestId("milestones-announcer")).toHaveText(`${kestrel.handle} moved to position 2.`);
  expect(await storedOrder(tenant.memexId)).toEqual(afterMove);

  // Focus is on the moved row's own ⋯ button once the server's order is back.
  await expect(page.getByTestId("milestones-rerank-note")).toBeVisible();
  await expect(button).toBeFocused();

  // The H1 case proper. A Move up leaves the moved <li> where it is in the DOM (React
  // re-inserts the neighbour it passed), so focus was never at risk on it. A Move
  // down re-inserts the moved <li> itself, which on its own drops focus to <body> in
  // Chromium. Focus must still end on the row's ⋯ button. (Measured while writing
  // this: with t-15's restore effect disabled the leg still passes, because ReactDOM
  // puts back the element that had focus before a commit; the effect is a backstop.)
  // Still keyboard only, from the button that has focus now.
  await page.keyboard.press("Enter");
  await expect(menu.getByRole("menuitem")).toHaveText(["Move to top", "Move up", "Move down", "Pause milestone", "Archive"]);
  // From Move to top, two steps down (End would land on Archive, spec-599 t-4).
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await expect(menu.getByRole("menuitem", { name: "Move down" })).toBeFocused();
  const savedDown = rankSaved(page, kestrel.handle);
  await page.keyboard.press("Enter");
  expect((await savedDown).ok(), "the second rank write succeeded").toBe(true);

  const afterDown = [orchard.handle, beacon.handle, kestrel.handle];
  await expectShownOrder(page, afterDown);
  await expect(page.getByTestId("milestones-announcer")).toHaveText(`${kestrel.handle} moved to position 3.`);
  expect(await storedOrder(tenant.memexId)).toEqual(afterDown);
  await expect(button).toBeFocused();

  await reloadMilestones(page);
  await expectShownOrder(page, afterDown);
});

// ══════════════════════════════════════════════════════════════════════════════
// 4 — a Memex with Milestones off
// ══════════════════════════════════════════════════════════════════════════════

test(T3, async ({ page, resources }) => {
  // Milestones is off by default on every Memex; read it back rather than assume it.
  const tenant = await seedOrgTenant({ slug: resources.slug("j102c") });
  await seedSpec({ memexId: tenant.memexId, title: "Heron intake" });
  await expect(listMilestones(tenant.memexId)).resolves.toEqual([]);

  const switchedOff = page.getByTestId("milestones-switched-off");
  const nav = page.getByTestId("primary-nav");

  // A milestones URL shows the switched-off page, not the list.
  await page.goto(tenantPath(tenant.namespaceSlug, tenant.memexSlug, "/milestones"));
  await expect(switchedOff, "the switched-off page on /milestones").toBeVisible({ timeout: FIRST_OPEN_MS });
  await expect(switchedOff).toContainText(DISABLED_TEXT);
  await expect(page.getByTestId("milestones-page")).toHaveCount(0);

  // The switch has been read (the switched-off page needs it), so the nav is final:
  // Specs is there, Milestones is not.
  await expect(nav.getByRole("link", { name: "Specs" })).toBeVisible();
  await expect(nav.getByRole("link", { name: "Milestones" })).toHaveCount(0);

  // A milestone's own URL too.
  await page.goto(tenantPath(tenant.namespaceSlug, tenant.memexSlug, "/milestones/ms-1"));
  await expect(switchedOff, "the switched-off page on /milestones/ms-1").toBeVisible({ timeout: RELOAD_MS });
  await expect(switchedOff).toContainText(DISABLED_TEXT);
  await expect(nav.getByRole("link", { name: "Specs" })).toBeVisible();
  await expect(nav.getByRole("link", { name: "Milestones" })).toHaveCount(0);
});
