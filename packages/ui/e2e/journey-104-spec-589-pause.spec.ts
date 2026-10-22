import type { Locator, Page } from "@playwright/test";
import { test, expect, tenantPath, DEV_NAME } from "./helpers/index.js";
import { seedOrgTenant, seedSpec, type SeededOrgTenant } from "./helpers/retained.js";
import { installAcEmission } from "./helpers/emit-ac.js";

// spec-589 t-11 — the PR-gate journey (std-28) for pausing a Spec.
//
// The loop that matters is the WHOLE loop, done the way a person does it: pause from
// the board card's menu with a reason, see the amber pill on the card and the banner
// (with the reason in full) on the Spec page, unpause with a reason, and see both go.
// A journey that stopped at "the pill appeared" would pass over a pause nothing on the
// web can lift. Everything runs through the real dialog, REST routes and services;
// the only seeding is the tenant and its Specs, through the env-gated test surface.
//
// It also pins what ac-3 asks of the assembled board, which no unit test can see: the
// paused card keeps its place among its neighbours and is not dimmed (dec-2 — the
// pause spec-409 removed dimmed and hid cards, and that is the regression to catch).
//
// Both Spec pages are covered (ac-3): journey 1 on the default tabbed page, journey 2
// on the opt-in new-design Spec view, where the pause starts from the byline and ends
// from the card menu, so the two surfaces are proven to read one shared state.
//
// An agent STOPPING on a paused Spec is deliberately not here: the web UI is never
// stopped (dec-1), so that is proven at the service and seam tier (t-4).

const SPEC = "mindset-prod/memex-building-itself/specs/spec-589";
const AC_JOURNEY = `${SPEC}/acs/ac-20`;
const AC_VISIBLE = `${SPEC}/acs/ac-3`;

const T1 =
  "a person pauses a Spec from its card menu with a reason, sees the pill on the card and the banner on the Spec page, then unpauses it and both are gone";
const T2 =
  "on the new Spec view, Pause… on the byline raises the banner and the card pill, and Unpause… from the card menu clears both";

installAcEmission(test, import.meta.url, {
  [T1]: [AC_JOURNEY, AC_VISIBLE],
  [T2]: [AC_VISIBLE],
});

// Longer than the card tooltip's ~100-character cut, so the journey can tell the
// banner's FULL reason from the card's truncated one. Names no person or customer
// [per std-31].
const PAUSE_REASON =
  "Parked while the cycle is reprioritised: the board order lands first, then this picks up again once the plan is reviewed.";
const UNPAUSE_REASON = "Plan reviewed, picking it back up.";

const TARGET = "Pause journey target";
const TITLES: readonly string[] = ["Pause journey first", TARGET, "Pause journey last"];

// Seeded Specs open at draft, so the whole journey lives in the draft column.
const draftColumn = (page: Page): Locator => page.getByTestId("kanban-column-draft");
const card = (page: Page, title: string): Locator =>
  draftColumn(page).getByTestId("spec-card").filter({ hasText: title });

/** The seeded titles in the order the draft column shows them. */
async function draftOrder(page: Page): Promise<string[]> {
  const headings = await draftColumn(page).getByTestId("spec-card").locator("h3").allInnerTexts();
  return headings
    .map((h) => TITLES.find((t) => h.includes(t)))
    .filter((t): t is string => t !== undefined);
}

async function seedThree(tenant: SeededOrgTenant): Promise<{ handle: string }> {
  let target = { handle: "" };
  // Sequential, so the board's order is the seeding order and stable to compare.
  for (const title of TITLES) {
    const seeded = await seedSpec({ memexId: tenant.memexId, title, purpose: `${title}, seeded.` });
    if (title === TARGET) target = seeded;
  }
  return target;
}

async function openBoard(page: Page, tenant: SeededOrgTenant): Promise<void> {
  await page.goto(tenantPath(tenant.namespaceSlug, tenant.memexSlug, "/specs"));
  await expect(page.getByTestId("kanban-board")).toBeVisible({ timeout: 30_000 });
  await expect(card(page, TARGET)).toBeVisible({ timeout: 15_000 });
}

/** Choose Pause… or Unpause… from one card's menu. */
async function chooseFromCardMenu(page: Page, title: string, item: "Pause…" | "Unpause…"): Promise<void> {
  await card(page, title).getByRole("button", { name: `Actions for ${title}` }).click();
  await page.getByRole("menuitem", { name: item, exact: true }).click();
}

/** Fill the reason dialog and submit it; waits for the dialog to close (the act landed). */
async function giveReason(page: Page, act: "Pause" | "Unpause", reason: string): Promise<void> {
  const dialog = page.getByRole("dialog", { name: `${act} Spec` });
  await expect(dialog).toBeVisible();
  // The submit is disabled until a reason is given — every act goes on the record
  // with one (dec-4).
  const submit = dialog.getByRole("button", { name: act, exact: true });
  await expect(submit).toBeDisabled();
  await dialog.getByRole("textbox", { name: "Reason" }).fill(reason);
  await submit.click();
  await expect(dialog).toHaveCount(0, { timeout: 10_000 });
}

/** The pill on a card: in the tags row, named just "Paused", with the truncated
 *  "Paused by {name} on {date}: {reason}" as its hover tooltip. */
async function expectPill(page: Page, title: string): Promise<void> {
  const pill = card(page, title).getByTestId("spec-card-tags").getByTestId("spec-card-paused");
  await expect(pill).toBeVisible({ timeout: 10_000 });
  await expect(pill).toHaveText("Paused");
  const tooltip = await pill.getAttribute("title");
  expect(tooltip, "pill tooltip").toMatch(new RegExp(`^Paused by ${DEV_NAME} on \\d{1,2} \\w{3} \\d{4}: Parked while`));
  // The card truncates; the full reason lives on the Spec page banner (c-13).
  expect(tooltip, "pill tooltip is cut short").toMatch(/…$/);
  expect(tooltip).not.toContain(PAUSE_REASON);
}

/** The banner: "Paused by {name} on {date}: {reason}", with the reason IN FULL. */
async function expectBanner(page: Page): Promise<Locator> {
  const banner = page.getByTestId("spec-paused-banner");
  await expect(banner).toBeVisible({ timeout: 15_000 });
  const line = banner.getByRole("status");
  await expect(line).toContainText(new RegExp(`^Paused by ${DEV_NAME} on \\d{1,2} \\w{3} \\d{4}: `));
  await expect(line).toContainText(PAUSE_REASON);
  await expectBannerAligned(banner);
  return banner;
}

/** The ⏸ glyph and the Unpause… pill centre on the banner text's FIRST line (within
 *  2px). jsdom can't measure layout, so this is the only test that sees alignment. */
async function expectBannerAligned(banner: Locator): Promise<void> {
  const offsets = await banner.evaluate((el) => {
    const text = el.querySelector('[role="status"]') as HTMLElement;
    // The decorative glyph: the banner's aria-hidden lead span.
    const glyph = el.querySelector(':scope > span[aria-hidden="true"]') as HTMLElement;
    const button = el.querySelector("button");
    const lineHeight = parseFloat(getComputedStyle(text).lineHeight);
    const firstLineCentre = text.getBoundingClientRect().top + lineHeight / 2;
    const centre = (n: Element) => {
      const r = n.getBoundingClientRect();
      return r.top + r.height / 2;
    };
    return {
      glyph: Math.abs(centre(glyph) - firstLineCentre),
      button: button ? Math.abs(centre(button) - firstLineCentre) : 0,
    };
  });
  expect(offsets.glyph, "⏸ glyph centres on the first line of text").toBeLessThanOrEqual(2);
  expect(offsets.button, "Unpause… centres on the first line of text").toBeLessThanOrEqual(2);
}

// ══════════════════════════════════════════════════════════════════════════════
// Journey 1 — card menu → pill + banner → unpause from the banner → both gone
// (ac-20, ac-3 on the default Spec page)
// ══════════════════════════════════════════════════════════════════════════════

test(T1, async ({ page, resources }) => {
  test.setTimeout(120_000);
  const tenant = await seedOrgTenant({ slug: resources.slug("j104a") });
  const target = await seedThree(tenant);
  const specUrl = tenantPath(tenant.namespaceSlug, tenant.memexSlug, `/specs/${target.handle}`);

  // ── 1) The board, before: no pill anywhere, and the order to hold on to. ──
  await openBoard(page, tenant);
  await expect(page.getByTestId("spec-card-paused")).toHaveCount(0);
  await expect.poll(() => draftOrder(page), { timeout: 10_000 }).toHaveLength(TITLES.length);
  const orderBefore = await draftOrder(page);

  // ── 2) Pause it from the card menu, with a reason. ──
  await chooseFromCardMenu(page, TARGET, "Pause…");
  await expect(
    page.getByRole("dialog", { name: "Pause Spec" }).getByText(/Agents will stop and ask before working on this Spec/),
  ).toBeVisible();
  await giveReason(page, "Pause", PAUSE_REASON);

  // ── 3) The pill is on the card; the card keeps its place and is not dimmed. ──
  await expectPill(page, TARGET);
  await expect(page.getByTestId("spec-card-paused")).toHaveCount(1);
  await expect.poll(() => draftOrder(page), { timeout: 10_000, message: "draft order after pause" }).toEqual(
    orderBefore,
  );
  await expect(card(page, TARGET)).toHaveCSS("opacity", "1");
  // And it still says so after a fresh load — the pause is server state, not local.
  await openBoard(page, tenant);
  await expectPill(page, TARGET);
  await expect.poll(() => draftOrder(page), { timeout: 10_000, message: "draft order after reload" }).toEqual(
    orderBefore,
  );

  // ── 4) The Spec page shows the banner with the full reason. ──
  await page.goto(specUrl);
  const banner = await expectBanner(page);
  // A paused Spec offers Unpause… on its banner, not Pause… on its byline.
  await expect(page.getByRole("button", { name: "Pause…", exact: true })).toHaveCount(0);

  // ── 5) Unpause it from the banner, with a reason. ──
  await banner.getByRole("button", { name: "Unpause…", exact: true }).click();
  await giveReason(page, "Unpause", UNPAUSE_REASON);

  // ── 6) The banner is gone; Pause… is back and takes the focus; the act is announced. ──
  await expect(page.getByTestId("spec-paused-banner")).toHaveCount(0, { timeout: 10_000 });
  const pauseAgain = page.getByRole("button", { name: "Pause…", exact: true });
  await expect(pauseAgain).toBeVisible();
  await expect(pauseAgain).toBeFocused();
  await expect(page.getByTestId("spec-pause-announcer")).toHaveText("Spec unpaused");
  await page.reload();
  await expect(page.getByRole("button", { name: "Pause…", exact: true })).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId("spec-paused-banner")).toHaveCount(0);

  // ── 7) And the pill is gone from the card, which is still in its place. ──
  await openBoard(page, tenant);
  await expect(page.getByTestId("spec-card-paused")).toHaveCount(0);
  // No tags and no pause: the tags row has nothing to hold, so it does not render.
  await expect(card(page, TARGET).getByTestId("spec-card-tags")).toHaveCount(0);
  await expect.poll(() => draftOrder(page), { timeout: 10_000 }).toEqual(orderBefore);
});

// ══════════════════════════════════════════════════════════════════════════════
// Journey 2 — the new-design Spec view: Pause… on the byline → banner + pill →
// Unpause… from the card menu → both gone (ac-3 on the second Spec page)
// ══════════════════════════════════════════════════════════════════════════════

test(T2, async ({ page, resources }) => {
  test.setTimeout(120_000);
  const tenant = await seedOrgTenant({ slug: resources.slug("j104b") });
  const target = await seedThree(tenant);
  const specUrl = tenantPath(tenant.namespaceSlug, tenant.memexSlug, `/specs/${target.handle}`);

  // The opt-in new design is a browser-only choice (spec-578 dec-9); each test gets a
  // fresh browser context, so this cannot leak into another journey.
  await openBoard(page, tenant);
  const orderBefore = await draftOrder(page);
  await page.evaluate(() => localStorage.setItem("memex.newDesign", "on"));

  // ── 1) Pause from the new Spec view's byline. ──
  await page.goto(specUrl);
  await expect(page.getByTestId("spec-map-page")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId("spec-paused-banner")).toHaveCount(0);
  await page.getByTestId("spec-byline").getByRole("button", { name: "Pause…", exact: true }).click();
  await giveReason(page, "Pause", PAUSE_REASON);

  // ── 2) The banner, with the full reason; Unpause… takes the focus; announced. ──
  const banner = await expectBanner(page);
  await expect(banner.getByRole("button", { name: "Unpause…", exact: true })).toBeFocused();
  await expect(page.getByTestId("spec-pause-announcer")).toHaveText("Spec paused");
  await expect(page.getByTestId("spec-byline").getByRole("button", { name: "Pause…", exact: true })).toHaveCount(0);

  // ── 3) The board card carries the pill, in its place. ──
  await openBoard(page, tenant);
  await expectPill(page, TARGET);
  await expect.poll(() => draftOrder(page), { timeout: 10_000 }).toEqual(orderBefore);

  // ── 4) Unpause from the card menu; the pill goes. ──
  await chooseFromCardMenu(page, TARGET, "Unpause…");
  await giveReason(page, "Unpause", UNPAUSE_REASON);
  await expect(page.getByTestId("spec-card-paused")).toHaveCount(0, { timeout: 10_000 });
  await expect.poll(() => draftOrder(page), { timeout: 10_000 }).toEqual(orderBefore);

  // ── 5) And the Spec view's banner is gone, with Pause… back on the byline. ──
  await page.goto(specUrl);
  await expect(page.getByTestId("spec-map-page")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId("spec-byline").getByRole("button", { name: "Pause…", exact: true })).toBeVisible({
    timeout: 15_000,
  });
  await expect(page.getByTestId("spec-paused-banner")).toHaveCount(0);
});
