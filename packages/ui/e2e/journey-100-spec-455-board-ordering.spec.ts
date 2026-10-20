import type { Locator, Page } from "@playwright/test";
import { test, expect, tenantPath, emitAcEvents } from "./helpers/index.js";
import {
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
//      a drop into Done is a phase move that lands on top (ac-6).
//
// The drag is REAL: Playwright's mouse drives Chromium's native HTML5
// drag-and-drop (mousedown on the card's draggable link, stepped moves onto the
// target card, mouseup), so the board's own dragstart / dragover / drop handlers
// run and the slot comes from the pointer's position over the target card — the
// upper half of a card is the gap above it, the lower half the gap below it.
// Every drag waits for the server's answer before asserting, and every claim is
// re-checked after a reload, so a purely optimistic render can never pass.
//
// The viewport is wide so all five columns — Done expanded included — sit on
// screen without the board scrolling sideways under the pointer.
//
// Seeding goes over the env-gated test surface [per std-28]; navigation is
// path-based [per std-2]. Each test gets its own fresh tenant, so the board holds
// exactly the Specs the test seeded, in creation order (a new Spec is appended to
// the bottom of the board order, ac-7).

const AC455 = (n: number) => `mindset-prod/memex-building-itself/specs/spec-455/acs/ac-${n}`;
const ACS_BY_TEST: Record<string, string[]> = {};

test.use({ viewport: { width: 1700, height: 1000 } });
// Each test opens the board up to three times and waits on real round trips.
// When this file runs first on a cold Vite, the first board render alone has
// taken over 15s on a loaded machine, so the whole budget is widened here
// rather than per wait.
test.describe.configure({ timeout: 60_000 });

const BOARD_READY_MS = 30_000;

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

type Column = "draft" | "specify" | "build" | "verify" | "done";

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

async function openBoard(page: Page, tenant: SeededOrgTenant, query = ""): Promise<void> {
  await page.goto(tenantPath(tenant.namespaceSlug, tenant.memexSlug, `/specs${query}`));
  await expect(page.getByTestId("kanban-board")).toBeVisible({ timeout: BOARD_READY_MS });
}

const placementSaved = (page: Page) =>
  page.waitForResponse(
    (r) => r.request().method() === "POST" && r.url().includes("/docs/placement"),
    { timeout: 15_000 },
  );

const statusSaved = (page: Page) =>
  page.waitForResponse(
    (r) => r.request().method() === "POST" && /\/docs\/[^/]+\/status$/.test(new URL(r.url()).pathname),
    { timeout: 15_000 },
  );

/**
 * Drag `source` (a card) with the real mouse and drop it on the upper or lower
 * half of `target` (another card) — the gap above or below that card.
 */
async function dragCard(page: Page, source: Locator, target: Locator, half: "upper" | "lower") {
  const handle = source.locator('a[draggable="true"]');
  await handle.scrollIntoViewIfNeeded();
  await target.scrollIntoViewIfNeeded();
  const from = await handle.boundingBox();
  const to = await target.boundingBox();
  if (!from || !to) throw new Error("dragCard: a card has no bounding box (not rendered?)");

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
  const tenant = await seedOrgTenant({ slug: resources.slug("j100a") });
  const titles = ["Alpha ledger", "Bravo export", "Charlie import"] as const;
  for (const title of titles) await seedSpec({ memexId: tenant.memexId, title });

  await openBoard(page, tenant);
  await expectOrder(page, "draft", ["Alpha ledger", "Bravo export", "Charlie import"], titles);

  // Charlie onto the upper half of Alpha: the gap above the first card — the top.
  const saved = placementSaved(page);
  await dragCard(page, card(page, "draft", "Charlie import"), card(page, "draft", "Alpha ledger"), "upper");
  expect((await saved).ok()).toBe(true);
  await expectOrder(page, "draft", ["Charlie import", "Alpha ledger", "Bravo export"], titles);

  await page.reload();
  await expect(page.getByTestId("kanban-board")).toBeVisible({ timeout: BOARD_READY_MS });
  await expectOrder(page, "draft", ["Charlie import", "Alpha ledger", "Bravo export"], titles);

  // And a second drag between two cards: Bravo onto the lower half of Charlie.
  const again = placementSaved(page);
  await dragCard(page, card(page, "draft", "Bravo export"), card(page, "draft", "Charlie import"), "lower");
  expect((await again).ok()).toBe(true);
  await expectOrder(page, "draft", ["Charlie import", "Bravo export", "Alpha ledger"], titles);

  await page.reload();
  await expect(page.getByTestId("kanban-board")).toBeVisible({ timeout: BOARD_READY_MS });
  await expectOrder(page, "draft", ["Charlie import", "Bravo export", "Alpha ledger"], titles);
});

// ══════════════════════════════════════════════════════════════════════════════
// 2 — drop onto a slot in another column: new phase, at that slot
// ══════════════════════════════════════════════════════════════════════════════

const T2 = "dropping a Spec onto a slot in another column moves it to that phase at that slot";
ACS_BY_TEST[T2] = [AC455(22), AC455(5)];

test(T2, async ({ page, resources }) => {
  const tenant = await seedOrgTenant({ slug: resources.slug("j100b") });
  const titles = ["Mover draft", "Stayer draft", "Papa spec", "Quebec spec", "Romeo spec"] as const;
  const ids: Record<string, string> = {};
  for (const title of titles) ids[title] = (await seedSpec({ memexId: tenant.memexId, title })).docId;
  for (const title of ["Papa spec", "Quebec spec", "Romeo spec"]) {
    await setDocStatus({ memexId: tenant.memexId, docId: ids[title]!, status: "specify" });
  }

  await openBoard(page, tenant);
  await expectOrder(page, "draft", ["Mover draft", "Stayer draft"], titles);
  await expectOrder(page, "specify", ["Papa spec", "Quebec spec", "Romeo spec"], titles);

  // Mover onto the upper half of Romeo: the gap between Quebec and Romeo.
  const moved = statusSaved(page);
  const placed = placementSaved(page);
  await dragCard(page, card(page, "draft", "Mover draft"), card(page, "specify", "Romeo spec"), "upper");
  expect((await moved).ok()).toBe(true);
  expect((await placed).ok()).toBe(true);

  await expectOrder(page, "specify", ["Papa spec", "Quebec spec", "Mover draft", "Romeo spec"], titles);
  await expectOrder(page, "draft", ["Stayer draft"], titles);

  await page.reload();
  await expect(page.getByTestId("kanban-board")).toBeVisible({ timeout: BOARD_READY_MS });
  await expectOrder(page, "specify", ["Papa spec", "Quebec spec", "Mover draft", "Romeo spec"], titles);
  await expectOrder(page, "draft", ["Stayer draft"], titles);
  expect(await getDocStatus(ids["Mover draft"]!)).toBe("specify");
});

// ══════════════════════════════════════════════════════════════════════════════
// 3 — a drag on a tag-filtered board; the unfiltered board keeps the same order
// ══════════════════════════════════════════════════════════════════════════════

const T3 = "a drag on a tag-filtered board shows the same order once the filter is cleared";
ACS_BY_TEST[T3] = [AC455(22), AC455(3)];

test(T3, async ({ page, resources }) => {
  const tenant = await seedOrgTenant({ slug: resources.slug("j100c") });
  const tag = `lane${resources.uniq.replace(/[^a-z0-9]/g, "")}`;
  // Board order: tagged and untagged Specs interleaved.
  const titles = ["Tango one", "Uniform plain", "Tango two", "Victor plain", "Tango three"] as const;
  const tagged = new Set(["Tango one", "Tango two", "Tango three"]);
  for (const title of titles) {
    const { docId } = await seedSpec({ memexId: tenant.memexId, title });
    if (tagged.has(title)) await seedTags({ memexId: tenant.memexId, docId, tags: [tag] });
  }

  await openBoard(page, tenant);
  await expectOrder(page, "draft", [...titles], titles);

  // Filter by the tag through the board's own control.
  await page.getByTestId("tag-filter-toggle").click();
  await page.getByTestId("tag-filter-option").filter({ hasText: tag }).click();
  await page.keyboard.press("Escape");
  await expect(page).toHaveURL(/[?&]tags=/);
  // The filtered board is the same order with the untagged cards removed.
  await expectOrder(page, "draft", ["Tango one", "Tango two", "Tango three"], titles);

  // Tango three onto the upper half of Tango two: directly after Tango one.
  const saved = placementSaved(page);
  await dragCard(page, card(page, "draft", "Tango three"), card(page, "draft", "Tango two"), "upper");
  expect((await saved).ok()).toBe(true);
  await expectOrder(page, "draft", ["Tango one", "Tango three", "Tango two"], titles);

  // Clear the filter: the full board shows the tagged Specs in the same relative
  // order, and Tango three sits directly after Tango one — the same write a drag
  // into that gap on the unfiltered board makes.
  await page.getByTestId("tag-filter-clear").click();
  await expect(page).not.toHaveURL(/[?&]tags=/);
  const unfiltered = ["Tango one", "Tango three", "Uniform plain", "Tango two", "Victor plain"];
  await expectOrder(page, "draft", unfiltered, titles);

  await page.reload();
  await expect(page.getByTestId("kanban-board")).toBeVisible({ timeout: BOARD_READY_MS });
  await expectOrder(page, "draft", unfiltered, titles);
});

// ══════════════════════════════════════════════════════════════════════════════
// 4 — Done lists by completion date, most recent first
// ══════════════════════════════════════════════════════════════════════════════

const T4 = "Done lists its Specs by completion date, most recent first";
ACS_BY_TEST[T4] = [AC455(22), AC455(6)];

test(T4, async ({ page, resources }) => {
  const tenant = await seedOrgTenant({ slug: resources.slug("j100d") });
  // Board order is creation order: Delta one, Delta two, Delta three, Echo late.
  const titles = ["Delta one", "Delta two", "Delta three", "Echo late"] as const;
  const ids: Record<string, string> = {};
  for (const title of titles) ids[title] = (await seedSpec({ memexId: tenant.memexId, title })).docId;
  await setDocStatus({ memexId: tenant.memexId, docId: ids["Echo late"]!, status: "build" });

  // Completed in an order that disagrees with the board order: two, three, one.
  for (const title of ["Delta two", "Delta three", "Delta one"]) {
    await setDocStatus({ memexId: tenant.memexId, docId: ids[title]!, status: "done" });
    // Distinct completion timestamps, whatever the clock resolution.
    await new Promise((r) => setTimeout(r, 50));
  }

  await openBoard(page, tenant);
  await page.getByRole("button", { name: /Expand Done column/ }).click();
  await expect(column(page, "done")).toBeVisible();
  await expectOrder(page, "done", ["Delta one", "Delta three", "Delta two"], titles);

  // A drop into Done is a phase move only: even dropped below the last card,
  // the newly completed Spec lists first.
  const moved = statusSaved(page);
  await dragCard(page, card(page, "build", "Echo late"), card(page, "done", "Delta two"), "lower");
  expect((await moved).ok()).toBe(true);
  await expectOrder(page, "done", ["Echo late", "Delta one", "Delta three", "Delta two"], titles);

  await page.reload();
  await expect(page.getByTestId("kanban-board")).toBeVisible({ timeout: BOARD_READY_MS });
  await page.getByRole("button", { name: /Expand Done column/ }).click();
  await expectOrder(page, "done", ["Echo late", "Delta one", "Delta three", "Delta two"], titles);
  expect(await getDocStatus(ids["Echo late"]!)).toBe("done");
});
