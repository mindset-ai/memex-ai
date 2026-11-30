import type { Locator, Page } from "@playwright/test";
import { test, expect, tenantPath, DEV_NAME } from "./helpers/index.js";
import { seedOrgTenant, seedSpec, type SeededOrgTenant } from "./helpers/retained.js";
import { installAcEmission } from "./helpers/emit-ac.js";

// spec-589 t-11 — the PR-gate journey (std-28) for pausing a Spec.
//
// The loop that matters is the WHOLE loop, done the way a person does it: pause from
// the board card's menu with a reason, see the amber pill on the card and "Paused" on
// the Spec page, unpause with a reason, and see both go.
// A journey that stopped at "the pill appeared" would pass over a pause nothing on the
// web can lift. Everything runs through the real dialog, REST routes and services;
// the only seeding is the tenant and its Specs, through the env-gated test surface.
//
// It also pins what ac-3 asks of the assembled board, which no unit test can see: the
// paused card keeps its place among its neighbours and is not dimmed (dec-2 — the
// pause spec-409 removed dimmed and hid cards, and that is the regression to catch).
//
// The Spec page shows the pause too (ac-3): the redesigned page marks a paused Spec
// "Paused" beside its handle. It has no Spec actions of its own (no ⋯ menu, no banner
// Unpause…), so pausing and unpausing are done from the card menu.
//
// An agent STOPPING on a paused Spec is deliberately not here: the web UI is never
// stopped (dec-1), so that is proven at the service and seam tier (t-4).

const SPEC = "mindset-prod/memex-building-itself/specs/spec-589";
const AC_JOURNEY = `${SPEC}/acs/ac-20`;
const AC_VISIBLE = `${SPEC}/acs/ac-3`;

const T1 =
  "a person pauses a Spec from its card menu with a reason, sees the pill on the card and the banner on the Spec page, then unpauses it and both are gone";

installAcEmission(test, import.meta.url, {
  [T1]: [AC_JOURNEY, AC_VISIBLE],
});

// Longer than the card tooltip's ~100-character cut, so the journey can tell the
// card's truncated reason from the full one. Names no person or customer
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

/** The pill on a card: its one status (spec-647), named just "Paused", with the truncated
 *  "Paused by {name} on {date}: {reason}" as its hover tooltip. */
async function expectPill(page: Page, title: string): Promise<void> {
  const pill = card(page, title).getByTestId("spec-status").getByTestId("spec-card-paused");
  await expect(pill).toBeVisible({ timeout: 10_000 });
  await expect(pill).toHaveText("Paused");
  const tooltip = await pill.getAttribute("title");
  expect(tooltip, "pill tooltip").toMatch(new RegExp(`^Paused by ${DEV_NAME} on \\d{1,2} \\w{3} \\d{4}: Parked while`));
  // The card truncates (c-13).
  expect(tooltip, "pill tooltip is cut short").toMatch(/…$/);
  expect(tooltip).not.toContain(PAUSE_REASON);
}

/** The Spec page's mark: "Paused", beside the handle above the title. */
function pausedMark(page: Page): Locator {
  return page.getByRole("article", { name: "Spec" }).getByText("Paused", { exact: true });
}

// ══════════════════════════════════════════════════════════════════════════════
// Journey 1 — card menu → pill + the Spec page's mark → unpause from the card menu →
// both gone (ac-20, ac-3 on the Spec page).
// ══════════════════════════════════════════════════════════════════════════════

test(T1, async ({ page, resources }) => {
  // spec-647: the Specs page opens as a list; this journey drives the board, the remembered toggle.
  await page.addInitScript(() => window.localStorage.setItem("memex:specs:view", "board"));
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

  // ── 4) The Spec page marks it Paused, and offers no Spec actions of its own. ──
  await page.goto(specUrl);
  await expect(page.getByTestId("spec-page")).toBeVisible({ timeout: 15_000 });
  await expect(pausedMark(page)).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole("button", { name: /^(Un)?[Pp]ause/ })).toHaveCount(0);

  // ── 5) Unpause it from the card menu, with a reason. ──
  await openBoard(page, tenant);
  await chooseFromCardMenu(page, TARGET, "Unpause…");
  await giveReason(page, "Unpause", UNPAUSE_REASON);

  // ── 6) The Spec page's mark is gone. ──
  await page.goto(specUrl);
  await expect(page.getByTestId("spec-page")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(pausedMark(page)).toHaveCount(0);

  // ── 7) And the pill is gone from the card, which is still in its place. ──
  await openBoard(page, tenant);
  await expect(page.getByTestId("spec-card-paused")).toHaveCount(0);
  // No pause and nothing else to say: the card shows no status (spec-647).
  await expect(card(page, TARGET).getByTestId("spec-status")).toHaveCount(0);
  await expect.poll(() => draftOrder(page), { timeout: 10_000 }).toEqual(orderBefore);
});
