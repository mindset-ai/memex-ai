import type { Locator, Page } from "@playwright/test";
import { test, expect, tenantPath, emitAcEvents } from "./helpers/index.js";
import {
  getBoardOrder,
  getDocStatus,
  seedOrgTenant,
  seedSpec,
  seedTags,
  setDocStatus,
  type SeededOrgTenant,
} from "./helpers/retained.js";

// Journey 100 (spec-455 t-7) — the board shows one order, and a drag sets it.
//
//   1. Drag a Spec to the top of its column; the order survives a reload (ac-1).
//   2. Drop a Spec onto a slot in another column: it takes that phase AND sits at
//      that slot (ac-5).
//   3. Drag on a tag-filtered board, clear the filter: the unfiltered board shows
//      the same relative order, the moved Spec directly after the same visible
//      neighbour (ac-3).
//   4. Done lists by completion date, newest first, whatever the board order, and
//      a drop into Done is a phase move only: no placement, and it lands on top (ac-6).
//
// The drag is REAL: Playwright's mouse drives Chromium's native HTML5
// drag-and-drop (mousedown on the card's draggable link, stepped moves onto the
// target card, mouseup), so the board's own dragstart / dragover / drop handlers
// run and the slot comes from the pointer's position over the target card — the
// upper half of a card is the gap above it, the lower half the gap below it.
// Every drag waits for the server's answer, every claim is re-checked after a
// reload, and the STORED order or phase is read back through the test surface,
// so a purely optimistic render can never pass.
//
// The viewport is wide so all five columns — Done expanded included — sit on
// screen without the board scrolling sideways under the pointer.
//
// Seeding goes over the env-gated test surface [per std-28]; navigation is
// path-based [per std-2]. Each test gets its own fresh tenant, so the board holds
// exactly the Specs the test seeded. A new Spec lands at the TOP of its column
// (dec-5, ac-7), so each test seeds its Specs in REVERSE of the order it wants the
// board to show — `seedInDisplayOrder` — and a board that put new Specs anywhere
// else would fail the first order check of every test.

const AC455 = (n: number) => `mindset-prod/memex-building-itself/specs/spec-455/acs/ac-${n}`;
const ACS_BY_TEST: Record<string, string[]> = {};

test.use({ viewport: { width: 1700, height: 1000 } });
// Each test opens the board, reloads it up to twice and waits on real round
// trips, so it gets more than the default 30s budget.
test.describe.configure({ timeout: 60_000 });

// global-setup.ts renders the board once before any journey, so Vite has already
// compiled it. The first open in a test still gets extra room (a new tenant's
// first load); a reload gets the suite's usual 15s, so a slow run fails on a
// named wait rather than on the test's whole budget.
const FIRST_OPEN_MS = 30_000;
const RELOAD_MS = 15_000;

test.afterEach(async ({}, testInfo) => {
  if (testInfo.status === "skipped") return;
  const acRefs = ACS_BY_TEST[testInfo.title] ?? [];
  if (acRefs.length === 0) return;
  await emitAcEvents(
    acRefs,
    testInfo.status === "passed" ? "pass" : "fail",
    `packages/ui/e2e/journey-100-spec-455-board-ordering.spec.ts::${testInfo.title}`,
    testInfo.duration,
  );
});

// spec-664: no Draft column — a new Spec starts in Specify.
type Column = "specify" | "build" | "verify" | "done";

const column = (page: Page, id: Column): Locator => page.getByTestId(`kanban-column-${id}`);

const card = (page: Page, id: Column, title: string): Locator =>
  column(page, id).getByTestId("spec-card").filter({ hasText: title });

/** The seeded titles in the order the column shows them. Titles are chosen so
 *  none is a substring of another. */
async function titlesIn(page: Page, id: Column, titles: readonly string[]): Promise<string[]> {
  const headings = await column(page, id).getByTestId("spec-card").locator("h3").allInnerTexts();
  return headings
    .map((h) => titles.find((t) => h.includes(t)))
    .filter((t): t is string => t !== undefined);
}

async function expectOrder(page: Page, id: Column, expected: readonly string[], universe: readonly string[]) {
  await expect
    .poll(() => titlesIn(page, id, universe), { timeout: 10_000, message: `${id} column order` })
    .toEqual(expected);
}

/** The titles of one phase in the order the SERVER stores them. */
async function storedOrder(tenant: SeededOrgTenant, status: Column): Promise<string[]> {
  return (await getBoardOrder(tenant.memexId)).filter((s) => s.status === status).map((s) => s.title);
}

async function openBoard(page: Page, tenant: SeededOrgTenant): Promise<void> {
  await page.goto(tenantPath(tenant.namespaceSlug, tenant.memexSlug, "/specs"));
  await expect(page.getByTestId("kanban-board"), "board after first open").toBeVisible({
    timeout: FIRST_OPEN_MS,
  });
}

async function reloadBoard(page: Page): Promise<void> {
  await page.reload();
  await expect(page.getByTestId("kanban-board"), "board after reload").toBeVisible({
    timeout: RELOAD_MS,
  });
}

/** Seed `titles` so the Specify column lists them in that order: each new Spec tops
 *  its column (dec-5), so they are created last-first. Returns their doc ids. */
async function seedInDisplayOrder(memexId: string, titles: readonly string[]): Promise<Record<string, string>> {
  const ids: Record<string, string> = {};
  for (const title of [...titles].reverse()) ids[title] = (await seedSpec({ memexId, title })).docId;
  return ids;
}

const isPlacement = (method: string, url: string) => method === "POST" && url.includes("/docs/placement");

const placementSaved = (page: Page) =>
  page.waitForResponse((r) => isPlacement(r.request().method(), r.url()), { timeout: 15_000 });

const statusSaved = (page: Page) =>
  page.waitForResponse(
    (r) => r.request().method() === "POST" && /\/docs\/[^/]+\/status$/.test(new URL(r.url()).pathname),
    { timeout: 15_000 },
  );

/** Scroll `locator` into view and return its box, which must lie inside the viewport. */
async function boxOnScreen(page: Page, locator: Locator, label: string) {
  await locator.scrollIntoViewIfNeeded();
  const box = await locator.boundingBox();
  const viewport = page.viewportSize();
  if (!box || !viewport) throw new Error(`dragCard: ${label} has no bounding box (not rendered?)`);
  expect(box.x, `${label} left edge on screen`).toBeGreaterThanOrEqual(0);
  expect(box.y, `${label} top edge on screen`).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width, `${label} right edge on screen`).toBeLessThanOrEqual(viewport.width);
  expect(box.y + box.height, `${label} bottom edge on screen`).toBeLessThanOrEqual(viewport.height);
  return box;
}

/**
 * Drag `source` (a card) with the real mouse and drop it on the upper or lower
 * half of `target` (another card) — the gap above or below that card.
 */
async function dragCard(page: Page, source: Locator, target: Locator, half: "upper" | "lower") {
  const handle = source.locator('a[draggable="true"]');
  await boxOnScreen(page, handle, "dragged card");
  const to = await boxOnScreen(page, target, "target card");
  // Scrolling the target can move the source; take its box again, still on screen.
  const from = await boxOnScreen(page, handle, "dragged card");

  const sx = from.x + from.width / 2;
  const sy = from.y + from.height / 2;
  const tx = to.x + to.width / 2;
  const ty = to.y + to.height * (half === "upper" ? 0.25 : 0.75);

  await page.mouse.move(sx, sy);
  await page.mouse.down();
  // A small first hop starts the native drag; the stepped move then fires
  // dragover along the way and finally over the target's chosen half.
  await page.mouse.move(sx + 8, sy + 8, { steps: 4 });
  await page.mouse.move(tx, ty, { steps: 20 });
  await page.mouse.move(tx, ty + 1, { steps: 2 });
  await page.mouse.up();
}

// ══════════════════════════════════════════════════════════════════════════════
// 1 — drag within a column, to the very top; the order survives a reload
// ══════════════════════════════════════════════════════════════════════════════

const T1 = "dragging a Spec above another in its column keeps that order after a reload";
ACS_BY_TEST[T1] = [AC455(22), AC455(1)];

test(T1, async ({ page, resources }) => {
  // spec-647: the Specs page opens as a list; this journey drives the board, the remembered toggle.
  await page.addInitScript(() => window.localStorage.setItem("memex:specs:view", "board"));
  const tenant = await seedOrgTenant({ slug: resources.slug("j100a") });
  const titles = ["Alpha ledger", "Bravo export", "Charlie import"] as const;
  await seedInDisplayOrder(tenant.memexId, titles);

  await openBoard(page, tenant);
  await expectOrder(page, "specify", ["Alpha ledger", "Bravo export", "Charlie import"], titles);

  // Charlie onto the upper half of Alpha: the gap above the first card — the top.
  const saved = placementSaved(page);
  await dragCard(page, card(page, "specify", "Charlie import"), card(page, "specify", "Alpha ledger"), "upper");
  expect((await saved).ok()).toBe(true);
  const afterFirst = ["Charlie import", "Alpha ledger", "Bravo export"];
  await expectOrder(page, "specify", afterFirst, titles);
  expect(await storedOrder(tenant, "specify")).toEqual(afterFirst);

  await reloadBoard(page);
  await expectOrder(page, "specify", afterFirst, titles);

  // And a second drag between two cards: Bravo onto the lower half of Charlie.
  const again = placementSaved(page);
  await dragCard(page, card(page, "specify", "Bravo export"), card(page, "specify", "Charlie import"), "lower");
  expect((await again).ok()).toBe(true);
  const afterSecond = ["Charlie import", "Bravo export", "Alpha ledger"];
  await expectOrder(page, "specify", afterSecond, titles);
  expect(await storedOrder(tenant, "specify")).toEqual(afterSecond);

  await reloadBoard(page);
  await expectOrder(page, "specify", afterSecond, titles);
});

// ══════════════════════════════════════════════════════════════════════════════
// 2 — drop onto a slot in another column: new phase, at that slot
// ══════════════════════════════════════════════════════════════════════════════

const T2 = "dropping a Spec onto a slot in another column moves it to that phase at that slot";
ACS_BY_TEST[T2] = [AC455(22), AC455(5)];

test(T2, async ({ page, resources }) => {
  // spec-647: the Specs page opens as a list; this journey drives the board, the remembered toggle.
  await page.addInitScript(() => window.localStorage.setItem("memex:specs:view", "board"));
  const tenant = await seedOrgTenant({ slug: resources.slug("j100b") });
  const titles = ["Mover draft", "Stayer draft", "Papa spec", "Quebec spec", "Romeo spec"] as const;
  const ids = await seedInDisplayOrder(tenant.memexId, titles);
  for (const title of ["Papa spec", "Quebec spec", "Romeo spec"]) {
    await setDocStatus({ memexId: tenant.memexId, docId: ids[title]!, status: "build" });
  }

  await openBoard(page, tenant);
  await expectOrder(page, "specify", ["Mover draft", "Stayer draft"], titles);
  await expectOrder(page, "build", ["Papa spec", "Quebec spec", "Romeo spec"], titles);

  // Mover onto the upper half of Romeo: the gap between Quebec and Romeo.
  const moved = statusSaved(page);
  const placed = placementSaved(page);
  await dragCard(page, card(page, "specify", "Mover draft"), card(page, "build", "Romeo spec"), "upper");
  expect((await moved).ok()).toBe(true);
  expect((await placed).ok()).toBe(true);

  const build = ["Papa spec", "Quebec spec", "Mover draft", "Romeo spec"];
  await expectOrder(page, "build", build, titles);
  await expectOrder(page, "specify", ["Stayer draft"], titles);
  expect(await storedOrder(tenant, "build")).toEqual(build);

  await reloadBoard(page);
  await expectOrder(page, "build", build, titles);
  await expectOrder(page, "specify", ["Stayer draft"], titles);
  expect(await getDocStatus(ids["Mover draft"]!)).toBe("build");
});

// ══════════════════════════════════════════════════════════════════════════════
// 3 — a drag on a tag-filtered board; the unfiltered board keeps the same order
// ══════════════════════════════════════════════════════════════════════════════

const T3 = "a drag on a tag-filtered board shows the same order once the filter is cleared";
ACS_BY_TEST[T3] = [AC455(22), AC455(3)];

test(T3, async ({ page, resources }) => {
  // spec-647: the Specs page opens as a list; this journey drives the board, the remembered toggle.
  await page.addInitScript(() => window.localStorage.setItem("memex:specs:view", "board"));
  const tenant = await seedOrgTenant({ slug: resources.slug("j100c") });
  const tag = `lane${resources.uniq.replace(/[^a-z0-9]/g, "")}`;
  // Board order: tagged and untagged Specs interleaved.
  const titles = ["Tango one", "Uniform plain", "Tango two", "Victor plain", "Tango three"] as const;
  const tagged = new Set(["Tango one", "Tango two", "Tango three"]);
  const ids = await seedInDisplayOrder(tenant.memexId, titles);
  for (const title of tagged) await seedTags({ memexId: tenant.memexId, docId: ids[title]!, tags: [tag] });

  await openBoard(page, tenant);
  await expectOrder(page, "specify", [...titles], titles);

  // Filter by the tag through the board's own control.
  await page.getByTestId("tag-filter-toggle").click();
  await page.getByTestId("tag-filter-option").filter({ hasText: tag }).click();
  await page.keyboard.press("Escape");
  await expect(page).toHaveURL(/[?&]tags=/);
  // The filtered board is the same order with the untagged cards removed.
  await expectOrder(page, "specify", ["Tango one", "Tango two", "Tango three"], titles);

  // Tango three onto the upper half of Tango two: directly after Tango one.
  const saved = placementSaved(page);
  await dragCard(page, card(page, "specify", "Tango three"), card(page, "specify", "Tango two"), "upper");
  expect((await saved).ok()).toBe(true);
  await expectOrder(page, "specify", ["Tango one", "Tango three", "Tango two"], titles);

  // Clear the filter: the full board shows the tagged Specs in the same relative
  // order, and Tango three sits directly after Tango one — the same write a drag
  // into that gap on the unfiltered board makes. The server stores exactly that.
  await page.getByTestId("tag-filter-clear").click();
  await expect(page).not.toHaveURL(/[?&]tags=/);
  const unfiltered = ["Tango one", "Tango three", "Uniform plain", "Tango two", "Victor plain"];
  await expectOrder(page, "specify", unfiltered, titles);
  expect(await storedOrder(tenant, "specify")).toEqual(unfiltered);

  await reloadBoard(page);
  await expectOrder(page, "specify", unfiltered, titles);
});

// ══════════════════════════════════════════════════════════════════════════════
// 4 — Done lists by completion date, most recent first
// ══════════════════════════════════════════════════════════════════════════════

const T4 = "Done lists its Specs by completion date, most recent first";
ACS_BY_TEST[T4] = [AC455(22), AC455(6)];

test(T4, async ({ page, resources }) => {
  // spec-647: the Specs page opens as a list; this journey drives the board, the remembered toggle.
  await page.addInitScript(() => window.localStorage.setItem("memex:specs:view", "board"));
  const tenant = await seedOrgTenant({ slug: resources.slug("j100d") });
  // Board order: Delta one, Delta two, Delta three, Echo late.
  const titles = ["Delta one", "Delta two", "Delta three", "Echo late"] as const;
  const ids = await seedInDisplayOrder(tenant.memexId, titles);
  await setDocStatus({ memexId: tenant.memexId, docId: ids["Echo late"]!, status: "build" });

  // Completed in an order that disagrees with the board order: two, three, one.
  const completionOrder = ["Delta two", "Delta three", "Delta one"];
  for (const title of completionOrder) {
    await setDocStatus({ memexId: tenant.memexId, docId: ids[title]!, status: "done" });
  }
  // The premise, checked rather than assumed: the stored completion times
  // strictly increase in that order, so "newest first" has one right answer.
  const stored = await getBoardOrder(tenant.memexId);
  const completedAt = completionOrder.map(
    (t) => Date.parse(stored.find((s) => s.title === t)!.statusChangedAt),
  );
  expect(completedAt[0]!).toBeLessThan(completedAt[1]!);
  expect(completedAt[1]!).toBeLessThan(completedAt[2]!);
  // ...and the board order disagrees with it.
  expect(stored.filter((s) => s.status === "done").map((s) => s.title)).toEqual([
    "Delta one",
    "Delta two",
    "Delta three",
  ]);

  await openBoard(page, tenant);
  await page.getByRole("button", { name: /Expand Done column/ }).click();
  await expect(column(page, "done")).toBeVisible();
  await expectOrder(page, "done", ["Delta one", "Delta three", "Delta two"], titles);

  // A drop into Done is a phase move only: no placement request, and even
  // dropped below the last card, the newly completed Spec lists first.
  let placements = 0;
  page.on("request", (r) => {
    if (isPlacement(r.method(), r.url())) placements += 1;
  });
  const moved = statusSaved(page);
  await dragCard(page, card(page, "build", "Echo late"), card(page, "done", "Delta two"), "lower");
  expect((await moved).ok()).toBe(true);
  const done = ["Echo late", "Delta one", "Delta three", "Delta two"];
  await expectOrder(page, "done", done, titles);
  expect(placements, "a drop into Done must not place the card").toBe(0);

  await reloadBoard(page);
  await page.getByRole("button", { name: /Expand Done column/ }).click();
  await expectOrder(page, "done", done, titles);
  expect(await getDocStatus(ids["Echo late"]!)).toBe("done");
  expect(placements, "a drop into Done must not place the card").toBe(0);
});
