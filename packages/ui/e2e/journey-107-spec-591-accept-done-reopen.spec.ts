import type { Locator, Page } from "@playwright/test";
import { test, expect, tenantPath, emitAcEvents } from "./helpers/index.js";
import { seedOrgTenant } from "./helpers/retained.js";
import { setMilestonesEnabled } from "./helpers/milestones.js";
import { seedReadyForDoneMilestone, type ReadyForDoneScenario } from "./helpers/milestone-signoff.js";

// Journey 107 (spec-591 t-14) — journey D: story 1 from sign-off, plus reopen (std-28;
// s-4). One continuous run, every act through the UI:
//
//   1. Review and accept the two ACs in one go ("Review and accept 2 ACs"): the review
//      shows ac-1's evidence from its covering Spec and ac-2's note by a person.
//   2. Mark done (no warning: primary "Mark done"), then open the Done tab: it lists the
//      milestone, and Priorities no longer does.
//   3. Reopen with a reason: the milestone is back in Sign off, and back in Priorities
//      at its old rank. The seed ranks another live milestone directly above it, so "its
//      old rank" is second place, not trivially the first.
//   4. Mark done again: the record's Timeline reads "reopened once" with the reopen and
//      its reason, and so does its Done tab row.
//   5. The page opened with no guide; the guide opens only from its button (dec-3), on
//      the milestone's current stage.
//
// Every write waits for the page to show the server's answer, never an optimistic one.
//
// Seeding goes over the env-gated test surface only [per std-28 cl-5] (t-9's
// seedReadyForDoneMilestone: no raw SQL). The tenant is per-test (std-37); seeded titles
// carry a per-call suffix, so every locator uses the returned titles and handles; every
// name is made up (std-31). Navigation is path-based [per std-2].

const AC33 = "mindset-prod/memex-building-itself/specs/spec-591/acs/ac-33";

const T1 =
  "a milestone's ACs are reviewed and accepted with their evidence, it is marked done, reopened with a reason back to its old rank, marked done again, and the guide opens from its button";

const ACS_BY_TEST: Record<string, string[]> = { [T1]: [AC33] };

// Hand-rolled as journeys 102 and 103 do: installAcEmission's structural test type does
// not accept the fixture-extended `test` under --strict. Pass and fail both emit; a
// skipped test emits nothing.
test.afterEach(async ({}, testInfo) => {
  if (testInfo.status === "skipped") return;
  const acRefs = ACS_BY_TEST[testInfo.title] ?? [];
  if (acRefs.length === 0) return;
  await emitAcEvents(
    acRefs,
    testInfo.status === "passed" ? "pass" : "fail",
    `packages/ui/e2e/journey-107-spec-591-accept-done-reopen.spec.ts::${testInfo.title}`,
    testInfo.duration,
  );
});

test.use({ viewport: { width: 1600, height: 1000 } });
test.describe.configure({ timeout: 180_000 });

const FIRST_OPEN_MS = 30_000;
const WRITE_MS = 15_000;

const REOPEN_REASON = "The pilot group found a calendar gap worth a second look";

// ── Page helpers ────────────────────────────────────────────────────────────

/** A dialog by its testid, waited for. */
async function dialog(page: Page, testId: string): Promise<Locator> {
  const d = page.getByTestId(testId);
  await expect(d, `the ${testId} opens`).toBeVisible({ timeout: WRITE_MS });
  return d;
}

const currentStage = (page: Page): Locator =>
  page.locator('[data-testid="milestone-stage-bar"] [aria-current="step"] [data-testid="milestone-stage-name"]');

/** The Priorities rows' handles, in the order the page shows them. */
async function prioritiesOrder(page: Page): Promise<string[]> {
  return page
    .getByTestId("milestone-row")
    .evaluateAll((els) => els.map((el) => el.getAttribute("data-handle") ?? ""));
}

/** Mark done from the Sign off callout; with no warning to give, the confirm is the primary "Mark done". */
async function markDone(page: Page): Promise<void> {
  await expect(page.getByTestId("signoff-callout-main")).toContainText("Ready.", { timeout: WRITE_MS });
  await page.getByTestId("signoff-mark-done").click();
  const d = await dialog(page, "signoff-mark-done-dialog");
  const summary = d.getByTestId("signoff-mark-done-summary");
  await expect(summary, "the confirm step's fresh read").toBeVisible({ timeout: WRITE_MS });
  await expect(summary).toContainText("2 Specs Done");
  await expect(summary).toContainText("2 milestone ACs accepted");
  await expect(d.getByTestId("signoff-mark-done-warning"), "nothing to warn about").toHaveCount(0);
  await d.getByRole("button", { name: "Mark done", exact: true }).click();
  await expect(d).toBeHidden({ timeout: WRITE_MS });
  await expect(page.getByTestId("milestone-done-view"), "the page is Done").toBeVisible({ timeout: WRITE_MS });
  await expect(currentStage(page)).toHaveText("Done");
}

// ══════════════════════════════════════════════════════════════════════════════

test(T1, async ({ page, resources }) => {
  const tenant = await seedOrgTenant({ slug: resources.slug("j107") });
  await setMilestonesEnabled(tenant.memexId, true);
  const s: ReadyForDoneScenario = await seedReadyForDoneMilestone({ memexId: tenant.memexId });
  expect(s.warnings, "the seed returned no warnings").toEqual([]);
  expect(s.milestone.stage).toBe("sign_off");
  const ms = s.milestone;
  const [ac1, ac2] = ms.acs;
  const [covering] = s.specs;
  const msPath = tenantPath(tenant.namespaceSlug, tenant.memexSlug, `/milestones/${ms.handle}`);
  const listPath = tenantPath(tenant.namespaceSlug, tenant.memexSlug, "/milestones");

  // The premise, seen rather than assumed: Priorities ranks the other milestone first.
  await page.goto(listPath);
  await expect(page.getByTestId("milestone-row").first()).toBeVisible({ timeout: FIRST_OPEN_MS });
  expect(await prioritiesOrder(page), "the seeded rank").toEqual([s.above.handle, ms.handle]);

  // ── 1. Review and accept both ACs, each with its evidence ─────────────────
  await page.goto(msPath);
  await expect(page.getByTestId("milestone-signoff-view"), "the page is in Sign off").toBeVisible({ timeout: FIRST_OPEN_MS });
  // dec-3: nothing opens the guide on a visit.
  await expect(page.getByTestId("milestone-guide-dialog"), "no guide on page load").toHaveCount(0);
  await expect(page.getByTestId("signoff-callout-main")).toContainText("Before Mark done: 2 milestone ACs to accept.");
  await expect(page.getByTestId("signoff-mark-done")).toBeDisabled();

  await page.getByRole("button", { name: "Review and accept 2 ACs", exact: true }).click();
  {
    const d = await dialog(page, "milestone-ac-review-dialog");
    const item = (handle: string) => d.locator(`[data-testid="milestone-ac-review-item"][data-ac="${handle}"]`);
    await expect(item(ac1.handle), "ac-1's evidence is its covering Spec").toContainText(
      `From Specs: ${covering.handle} ${covering.title} · Done`,
    );
    await expect(item(ac2.handle), "ac-2's evidence is a person's note").toContainText(ac2.evidenceNotes[0].body);
    await expect(item(ac2.handle)).toContainText("Added by");
    await expect(d.getByRole("checkbox", { name: `Accept ${ac1.handle}`, exact: true })).toBeChecked();
    await expect(d.getByRole("checkbox", { name: `Accept ${ac2.handle}`, exact: true })).toBeChecked();
    await d.getByRole("button", { name: "Accept 2 ACs", exact: true }).click();
    await expect(d.getByTestId("milestone-ac-review-summary")).toHaveText("Accepted 2.", { timeout: WRITE_MS });
    await d.getByRole("button", { name: "Close", exact: true }).last().click();
    await expect(d).toBeHidden();
  }
  for (const ac of [ac1, ac2]) {
    await expect(
      page.getByTestId("milestone-ac").filter({ hasText: ac.statement }).getByTestId("milestone-ac-accepted"),
      `${ac.handle} is accepted`,
    ).toHaveText("Accepted", { timeout: WRITE_MS });
  }

  // ── 2. Mark done, then the Done tab ───────────────────────────────────────
  await markDone(page);
  await page.goto(listPath);
  await expect(page.getByTestId("milestones-tab-done")).toHaveText("Done · 1", { timeout: FIRST_OPEN_MS });
  expect(await prioritiesOrder(page), "a Done milestone leaves Priorities").toEqual([s.above.handle]);
  await page.getByTestId("milestones-tab-done").click();
  const doneRow = page.locator(`[data-testid="done-milestone-row"][data-handle="${ms.handle}"]`);
  await expect(doneRow).toBeVisible({ timeout: WRITE_MS });
  await expect(doneRow.getByTestId("done-milestone-title")).toHaveText(ms.title);
  // t-25 (issue-7): the record's time line; started and done within this run, never reopened.
  await expect(doneRow.getByTestId("done-milestone-time"), "not reopened yet").toHaveText("0 days, 0 active");

  // ── 3. Reopen with a reason: back in Sign off, and in Priorities at its old rank ─
  await doneRow.getByRole("link", { name: ms.title }).click();
  await expect(page.getByTestId("milestone-done-view")).toBeVisible({ timeout: FIRST_OPEN_MS });
  await page.getByTestId("milestone-stage-reopen-button").click();
  {
    const d = await dialog(page, "milestone-stage-reopen-dialog");
    await d.getByLabel("Reason", { exact: true }).fill(REOPEN_REASON);
    await d.getByRole("button", { name: "Reopen milestone", exact: true }).click();
    await expect(d).toBeHidden({ timeout: WRITE_MS });
  }
  await expect(page.getByTestId("milestone-signoff-view"), "back in Sign off").toBeVisible({ timeout: WRITE_MS });
  await expect(currentStage(page)).toHaveText("Sign off");
  await page.goto(listPath);
  await expect(page.getByTestId("milestone-row").first()).toBeVisible({ timeout: FIRST_OPEN_MS });
  await expect.poll(() => prioritiesOrder(page), { message: "back at its old rank, second" }).toEqual([
    s.above.handle,
    ms.handle,
  ]);
  await expect(page.getByTestId("milestones-tab-done")).toHaveText("Done · 0");

  // ── 4. Mark done again: the record shows "reopened once" ──────────────────
  await page.goto(msPath);
  await expect(page.getByTestId("milestone-signoff-view")).toBeVisible({ timeout: FIRST_OPEN_MS });
  await markDone(page);
  const timeline = page.locator('[data-testid="milestone-done-row"][data-row="timeline"]');
  await expect(timeline).toContainText("reopened once");
  await expect(timeline).toContainText(`: ${REOPEN_REASON}`);
  await expect(timeline).toContainText("First marked done");

  // ── 5. The guide opens from its button, on the current stage ──────────────
  await expect(page.getByTestId("milestone-guide-dialog"), "no guide until it is asked for").toHaveCount(0);
  await page.getByTestId("milestone-guide-button").click();
  {
    const d = await dialog(page, "milestone-guide-dialog");
    await expect(d.getByRole("tab", { selected: true }), "it opens on Done").toHaveText("Done");
    await expect(d.getByTestId("milestone-guide-position")).toHaveText("4 of 4");
    await d.getByRole("button", { name: "Got it", exact: true }).click();
    await expect(d).toBeHidden();
  }

  // The Done tab row says it too.
  await page.goto(listPath);
  await page.getByTestId("milestones-tab-done").click();
  await expect(
    page.locator(`[data-testid="done-milestone-row"][data-handle="${ms.handle}"]`).getByTestId("done-milestone-time"),
  ).toHaveText("0 days, 0 active · reopened once", { timeout: WRITE_MS });
});
