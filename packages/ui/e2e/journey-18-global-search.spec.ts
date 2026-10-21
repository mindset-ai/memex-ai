import { test, expect, bareUrl, gotoSpecsBoard } from "./helpers/index.js";
import {
  getPersonalMemexByEmail,
  ensureUser,
  setUserName,
  seedSpecInMemex,
  deleteDoc,
  emitAcEvents,
} from "./helpers/index.js";

// Journey 18 (spec-64 t-6): the global ⌘K search palette, end-to-end in a real
// browser. The component test (SearchPalette.test.tsx) runs under jsdom, which
// can't faithfully model the things this journey locks down — the OS-level
// ⌘K/Ctrl+K hotkey reaching the window listener (ac-16), cmdk's Radix dialog
// owning Esc-to-close + focus restoration (ac-8), and the roving arrow-key
// selection driving a real react-router navigation (ac-9/ac-10).
//
// Auth + tenant: we drive the dev session the same way journey-10 does — go to
// the bare domain and let PostLoginRouter resolve dev@memex.ai into its personal
// memex (namespace `dev` / memex `personal`). No login screen, no subdomain. The
// palette queries GET /api/<ns>/<mx>/search for whatever memex the URL resolves
// to, so we seed a distinctively-titled Spec straight into that memex (via the
// post-0038 memex-native seed helper) to make the query deterministic.
//
// AC coverage:
//   ac-16  ⌘K / Ctrl+K opens the palette from any authenticated tenant page.
//   ac-9   typing a Spec title surfaces a result row with a kind badge.
//   ac-10  ArrowDown moves the roving selection, Enter navigates to the hit.
//   ac-8   Esc closes the dialog AND restores focus to the prior element.
//
// spec-191 extends this journey: typing the bare Spec NUMBER (the new number-jump
// arm in resolveJumpTo) now surfaces the Spec under "Jump to" and navigates to it
// — the real-browser proof that a bare number reaches the lane (spec-191 ac-1
// through the human ⌘K surface; std-28 PR-gate journey).

// A title unlikely to collide with anything already in the local dev memex, so
// the query resolves to exactly our seeded Spec.
const SPEC_TITLE = "Zephyr Quokka Search Beacon";
// spec-590 dec-17: ⌘K never lists one doc in both Jump to and content, so the Spec
// found by its title is a Jump-to row only. A companion Spec gives the content tier a
// row: a body-only word finds it alone for the byline (spec-285), and its text also
// names SPEC_TITLE, so the title query lists two rows for the roving selection (ac-10).
const BYLINE_TITLE = "Search byline companion";
const BYLINE_WORD = "quokkabylinemarker";

test.describe("Journey 18 — global ⌘K search palette", () => {
  let docId: string;
  let bylineDocId: string;
  let bylineHandle: string;
  let nsSlug: string;
  let mxSlug: string;
  let specHandle: string;

  test.beforeEach(async () => {
    // The dev fixture has already seeded dev@memex.ai + its personal memex.
    const memex = await getPersonalMemexByEmail("dev@memex.ai");
    if (!memex) throw new Error("dev@memex.ai has no personal memex — fixture setup drifted");
    nsSlug = memex.namespaceSlug;
    mxSlug = memex.memexSlug;
    // The server's dev-user bypass auto-creates dev@memex.ai WITHOUT a display
    // name → the app shows the onboarding profile screen instead of the tenant.
    // Give it a name so we land on the Specs board. (The shared account-based
    // fixture that normally does this writes to the dropped pre-0038 schema.)
    await setUserName("dev@memex.ai", "Dev User");
    // spec-285: stamp the seeded Spec's author so the content row's WHO/WHEN
    // byline resolves deterministically to "Dev User" (the name set just above).
    const devUserId = await ensureUser("dev@memex.ai");
    // The seed service mints the handle (`spec-N`) via createDocDraft and returns
    // it — we navigate/assert against the SERVER-chosen handle rather than a
    // self-picked one (the new HTTP seed surface owns handle allocation, dec-2).
    ({ docId, handle: specHandle } = await seedSpecInMemex({
      memexId: memex.memexId,
      title: SPEC_TITLE,
      purpose: "Zephyr Quokka Search Beacon — purpose body for the global search journey.",
      createdByUserId: devUserId,
    }));
    ({ docId: bylineDocId, handle: bylineHandle } = await seedSpecInMemex({
      memexId: memex.memexId,
      title: BYLINE_TITLE,
      purpose: `Its text alone carries ${BYLINE_WORD}, and it mentions the ${SPEC_TITLE} by name.`,
      createdByUserId: devUserId,
    }));
  });

  test.afterEach(async () => {
    if (docId) await deleteDoc(docId);
    if (bylineDocId) await deleteDoc(bylineDocId);
  });

  // spec-192 t-5: emit AC pass/fail for the two trigger tests (ac-8 board, ac-10
  // doc-header; ac-2 = both open the SAME palette). Title→refs map per the repo's
  // e2e emission idiom (journey-20); the spec-64/191 tests above carry no refs and
  // emit nothing. Routing is namespace-derived; gated by MEMEX_EMIT.
  const SPEC192 = "mindset-prod/memex-building-itself/specs/spec-192";
  const ACS_BY_TEST: Record<string, string[]> = {
    "clicking the Specs-board search trigger opens the palette (spec-192 ac-8)": [
      `${SPEC192}/acs/ac-8`,
      `${SPEC192}/acs/ac-2`,
    ],
    "clicking the doc-page header search trigger opens the palette (spec-192 ac-10)": [
      `${SPEC192}/acs/ac-10`,
      `${SPEC192}/acs/ac-2`,
    ],
  };
  test.afterEach(async ({}, testInfo) => {
    if (testInfo.status === "skipped") return;
    const refs = ACS_BY_TEST[testInfo.title];
    if (!refs) return;
    await emitAcEvents(
      refs,
      testInfo.status === "passed" ? "pass" : "fail",
      `packages/ui/e2e/journey-18-global-search.spec.ts::${testInfo.title}`,
      testInfo.duration ?? 0,
    );
  });

  // The keyboard chord differs by platform. The app-level listener (App.tsx
  // GlobalSearchHost) toggles on metaKey||ctrlKey + 'k', so cover both: Meta on
  // macOS, Control elsewhere. Cross-platform-safe.
  const HOTKEY = process.platform === "darwin" ? "Meta+k" : "Control+k";

  test("⌘K opens the palette, a typed Spec title surfaces a result, Enter navigates, Esc restores focus", async ({
    page,
  }) => {
    await gotoSpecsBoard(page);
    // Land on the dev tenant's Specs board before touching the palette so we're
    // demonstrably on an authenticated tenant page (ac-16 reachable-from-anywhere).
    await expect(page.getByRole("heading", { name: "Specs" })).toBeVisible({
      timeout: 15_000,
    });

    // ── ac-16: the global hotkey opens the dialog ──────────────────────────
    await page.keyboard.press(HOTKEY);
    const dialog = page.getByRole("dialog", { name: "Search this memex" });
    await expect(dialog).toBeVisible();

    // ── spec-285: a content-tier row carries a WHO/WHEN byline ───────────────
    // A word only the companion Spec's text carries finds it in the content tier
    // (FTS on its body); that row renders "<author> · <YYYY-MM-DD>" from the
    // author/timestamp the REST route returns. We stamped created_by = Dev User in
    // beforeEach, so the byline resolves to that name. (jumpTo rows carry no byline.)
    await page.getByPlaceholder(/Search specs/i).fill(BYLINE_WORD);
    const byline = dialog
      .locator('[data-testid="search-byline"]')
      .filter({ hasText: "Dev User" })
      .first();
    await expect(byline).toBeVisible({ timeout: 10_000 });
    await expect(byline).toContainText(/Dev User · \d{4}-\d{2}-\d{2}/);

    // ── ac-9: typing the Spec title surfaces a result row with a kind badge ──
    await page.getByPlaceholder(/Search specs/i).fill(SPEC_TITLE);

    // The Spec is found by its title in the jumpTo title-substring arm ("Jump to").
    // searchMemex matches it by title and text too, but the route drops from the
    // content tier any doc already in jumpTo (spec-590 dec-17), so it is listed
    // once. Assert the spec row appears, shows the "Spec" kind badge and sits
    // under a labelled group.
    const specRow = dialog
      .locator('[data-testid="search-result"][data-kind="spec"]')
      .filter({ hasText: SPEC_TITLE })
      .first();
    await expect(specRow).toBeVisible({ timeout: 10_000 });
    await expect(specRow).toContainText("Spec"); // kind badge
    // It lands in the expected tier: the jumpTo arm renders it under "Jump to"
    // (title-substring), which is the top group. Assert the group heading is
    // present in the listbox.
    await expect(dialog.getByText("Jump to", { exact: true })).toBeVisible();

    // The hit's canonical path is built server-side from the memex slugs.
    const expectedPath = `/${nsSlug}/${mxSlug}/specs/${specHandle}`;
    await expect(specRow).toHaveAttribute("data-path", `${nsSlug}/${mxSlug}/specs/${specHandle}`);

    // ── ac-10: ArrowDown moves the roving selection, Enter navigates ─────────
    // Two rows: the seeded Spec under Jump to, and the companion (whose text names
    // the title) under content. ArrowDown must move the one selected option to the
    // companion, ArrowUp back, and Enter navigates to the Spec the selection is on.
    // The selection starts from the top row via Home: cmdk keeps the highlighted row
    // across a query change while that row is still listed, and the companion was
    // highlighted by the byline query above, so "the first row is selected" is not
    // what a fresh title query leaves behind here.
    const selected = dialog.locator('[role="option"][aria-selected="true"]');
    const companionPath = `${nsSlug}/${mxSlug}/specs/${bylineHandle}`;
    await expect(
      dialog.locator(`[data-testid="search-result"][data-path="${companionPath}"]`),
    ).toBeVisible({ timeout: 10_000 });
    await page.keyboard.press("Home");
    await expect(selected).toHaveCount(1);
    await expect(selected).toHaveAttribute("data-path", `${nsSlug}/${mxSlug}/specs/${specHandle}`);
    await page.keyboard.press("ArrowDown");
    await expect(selected).toHaveCount(1);
    await expect(selected).toHaveAttribute("data-path", companionPath);
    await page.keyboard.press("ArrowUp");
    await expect(selected).toHaveAttribute("data-path", `${nsSlug}/${mxSlug}/specs/${specHandle}`);
    await page.keyboard.press("Enter");

    // The palette navigates to '/' + hit.path and closes. Assert both the URL
    // and that the spec-detail page rendered (h1 = the Spec title, same anchor
    // journey-15 uses for the detail layout).
    await expect(page).toHaveURL(new RegExp(`${expectedPath}$`));
    await expect(dialog).not.toBeVisible();
    await expect(page.getByRole("heading", { name: SPEC_TITLE, level: 1 })).toBeVisible({
      timeout: 15_000,
    });

    // ── ac-8: reopen, focus a known element, Esc closes + restores focus ─────
    // This is the real-browser proof jsdom can't give: Radix's dialog traps
    // focus on open and must hand it back to the previously-focused element on
    // close. We tag a focusable element on the page, focus it, open the palette
    // (focus moves into the input), press Esc, and assert focus came back.
    const backLink = page.getByRole("link", { name: /All specs/i });
    await expect(backLink).toBeVisible();
    await backLink.focus();
    await expect(backLink).toBeFocused();

    await page.keyboard.press(HOTKEY);
    const reopened = page.getByRole("dialog", { name: "Search this memex" });
    await expect(reopened).toBeVisible();
    // Focus has moved off the back link into the dialog: the search input is now
    // focused. We do NOT assert `backLink` is "not focused" directly — Radix's
    // focus trap aria-hides the page behind the open dialog, so the link leaves the
    // accessibility tree and isn't queryable by role while the palette is open. The
    // input-focused check is the positive proof that focus moved into the dialog.
    await expect(page.getByPlaceholder(/Search specs/i)).toBeFocused();

    await page.keyboard.press("Escape");
    await expect(reopened).not.toBeVisible();
    // ac-8: focus is restored to the element that was focused before opening.
    await expect(backLink).toBeFocused();
  });

  // spec-191: the bare-number jump. The reporter (Barrie) typed a Spec number into
  // ⌘K and got nothing; this proves it now navigates. We type just the seeded
  // Spec's number (parsed from its server-minted `spec-N` handle) and assert it
  // surfaces under "Jump to" with the right path, then clicking it navigates.
  // Presence-based (not exclusive) so demo specs / other same-numbered docs in the
  // dev memex can't make it flaky.
  test("typing the bare Spec number surfaces it under 'Jump to' and navigates (spec-191 ac-1)", async ({
    page,
  }) => {
    await gotoSpecsBoard(page);
    await expect(page.getByRole("heading", { name: "Specs" })).toBeVisible({
      timeout: 15_000,
    });

    await page.keyboard.press(HOTKEY);
    const dialog = page.getByRole("dialog", { name: "Search this memex" });
    await expect(dialog).toBeVisible();

    // The number alone — no `spec-` prefix. This is the path that did nothing
    // before spec-191 (it fell through to the content FTS tier, which matches body
    // text, not handles).
    const specNumber = specHandle.split("-")[1];
    await page.getByPlaceholder(/Search specs/i).fill(specNumber);

    const specRow = dialog
      .locator('[data-testid="search-result"][data-kind="spec"]')
      .filter({ hasText: SPEC_TITLE })
      .first();
    await expect(specRow).toBeVisible({ timeout: 10_000 });
    // It lands in the Jump-to tier (the number arm sits there, above content).
    await expect(dialog.getByText("Jump to", { exact: true })).toBeVisible();
    await expect(specRow).toHaveAttribute(
      "data-path",
      `${nsSlug}/${mxSlug}/specs/${specHandle}`,
    );

    // Selecting the number-jump row navigates to the Spec detail page.
    await specRow.click();
    await expect(page).toHaveURL(
      new RegExp(`/${nsSlug}/${mxSlug}/specs/${specHandle}$`),
    );
    await expect(dialog).not.toBeVisible();
    await expect(
      page.getByRole("heading", { name: SPEC_TITLE, level: 1 }),
    ).toBeVisible({ timeout: 15_000 });
  });

  // ── spec-192: the two persistent search TRIGGERS (buttons, not the hotkey) ──
  // The discoverability buttons added by spec-192 must open the SAME palette the
  // ⌘K shortcut does — one on the Specs board header, one on the doc-page header
  // (where the sidebar is hidden). Real-browser proof the click reaches the shared
  // open-state and the cmdk dialog mounts + takes focus.
  test("clicking the Specs-board search trigger opens the palette (spec-192 ac-8)", async ({
    page,
  }) => {
    await gotoSpecsBoard(page);
    await expect(page.getByRole("heading", { name: "Specs" })).toBeVisible({
      timeout: 15_000,
    });

    await page.getByTestId("search-palette-trigger-board").click();
    const dialog = page.getByRole("dialog", { name: "Search this memex" });
    await expect(dialog).toBeVisible();
    // Same palette as ⌘K: the search input takes focus on open.
    await expect(page.getByPlaceholder(/Search specs/i)).toBeFocused();
  });

  test("clicking the doc-page header search trigger opens the palette (spec-192 ac-10)", async ({
    page,
  }) => {
    // The sidebar is hidden on spec/doc pages — the header trigger is the cue here.
    await page.goto(bareUrl(`/${nsSlug}/${mxSlug}/specs/${specHandle}`));
    await expect(
      page.getByRole("heading", { name: SPEC_TITLE, level: 1 }),
    ).toBeVisible({ timeout: 15_000 });

    await page.getByTestId("search-palette-trigger-header").click();
    const dialog = page.getByRole("dialog", { name: "Search this memex" });
    await expect(dialog).toBeVisible();
    await expect(page.getByPlaceholder(/Search specs/i)).toBeFocused();
  });
});
