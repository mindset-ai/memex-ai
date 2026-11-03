import type { Locator, Page } from "@playwright/test";
import { test, expect, tenantPath, emitAcEvents } from "./helpers/index.js";
import { seedOrgTenant } from "./helpers/retained.js";
import { setMilestonesEnabled } from "./helpers/milestones.js";
import { seedReadyForDoneMilestone, type ReadyForDoneScenario } from "./helpers/milestone-signoff.js";

// Journey 115 (spec-603 t-6; spec-591 issue-14) — the acceptance-integrity flows no journey
// covered before (std-28). One continuous run in Sign off, every act through the UI, each
// waiting for the page to show the server's answer:
//
//   1. Covered by · Edit: a second Spec is set to cover ac-1; the row says what changed.
//   2. + Add evidence on ac-2, then Remove that note.
//   3. Accept ac-1, then Withdraw the acceptance: it is open again.
//   4. Accept ac-2, then edit its words: the edit withdraws the acceptance (dec-14).
//   5. Back to In progress, with a reason.
//
// Seeding goes over the env-gated test surface only [per std-28 cl-5]. The tenant is
// per-test (std-37); every name is made up (std-31). Navigation is path-based [per std-2].

const AC5 = "mindset-prod/memex-building-itself/specs/spec-603/acs/ac-5";

const T1 =
  "in Sign off, covering Specs and evidence are edited, an acceptance is withdrawn, an accepted AC's new words withdraw it, and the milestone goes back to In progress";

const ACS_BY_TEST: Record<string, string[]> = { [T1]: [AC5] };

test.afterEach(async ({}, testInfo) => {
  if (testInfo.status === "skipped") return;
  const acRefs = ACS_BY_TEST[testInfo.title] ?? [];
  if (acRefs.length === 0) return;
  await emitAcEvents(
    acRefs,
    testInfo.status === "passed" ? "pass" : "fail",
    `packages/ui/e2e/journey-115-spec-603-milestone-acceptance-edits.spec.ts::${testInfo.title}`,
    testInfo.duration,
  );
});

test.use({ viewport: { width: 1600, height: 1000 } });
test.describe.configure({ timeout: 180_000 });

const FIRST_OPEN_MS = 30_000;
const WRITE_MS = 15_000;

const NOTE = "The pilot shops closed October without a spreadsheet.";
const NEW_WORDS = "A shop owner closes the month in under ten minutes, with no spreadsheet";
const BACK_REASON = "Two pilot shops asked for one more export format";

const acRow = (page: Page, statement: string): Locator =>
  page.getByTestId("milestone-ac").filter({ hasText: statement });

const currentStage = (page: Page): Locator =>
  page.locator('[data-testid="milestone-stage-bar"] [aria-current="step"] [data-testid="milestone-stage-name"]');

/** Choose `item` from the AC row's ⋯ menu (spec-608 t-1: the row's acts live there). */
async function fromMenu(row: Locator, handle: string, item: string): Promise<void> {
  await row.getByRole("button", { name: `Actions for ${handle}`, exact: true }).click();
  await row.getByRole("menuitem", { name: item, exact: true }).click();
}

/** Accept `handle` (no exception) from its row's ⋯ menu. */
async function accept(page: Page, row: Locator, handle: string): Promise<void> {
  await fromMenu(row, handle, "Accept");
  const d = page.getByTestId("milestone-ac-accept-dialog");
  await expect(d).toBeVisible({ timeout: WRITE_MS });
  await d.getByRole("button", { name: "Accept", exact: true }).click();
  await expect(d).toBeHidden({ timeout: WRITE_MS });
  await expect(row.getByTestId("milestone-ac-accepted"), `${handle} is accepted`).toHaveText("Accepted", {
    timeout: WRITE_MS,
  });
}

// ══════════════════════════════════════════════════════════════════════════════

test(T1, async ({ page, resources }) => {
  const tenant = await seedOrgTenant({ slug: resources.slug("j115") });
  await setMilestonesEnabled(tenant.memexId, true);
  const s: ReadyForDoneScenario = await seedReadyForDoneMilestone({ memexId: tenant.memexId });
  expect(s.warnings).toEqual([]);
  const ms = s.milestone;
  const [ac1, ac2] = ms.acs;
  const [covering, second] = s.specs;
  await page.goto(tenantPath(tenant.namespaceSlug, tenant.memexSlug, `/milestones/${ms.handle}`));
  await expect(page.getByTestId("milestone-signoff-view"), "the page is in Sign off").toBeVisible({ timeout: FIRST_OPEN_MS });

  // ── 1. Covered by · Edit: add a second covering Spec to ac-1 ───────────────
  const row1 = acRow(page, ac1.statement);
  await row1.getByRole("button", { name: `Covered by · Edit (${ac1.handle})`, exact: true }).click();
  {
    const d = page.getByTestId("milestone-ac-covers-dialog");
    await expect(d).toBeVisible({ timeout: WRITE_MS });
    await expect(d.getByRole("checkbox", { name: new RegExp(covering.handle) })).toBeChecked();
    await d.getByRole("checkbox", { name: new RegExp(second.handle) }).check();
    await d.getByRole("button", { name: "Save", exact: true }).click();
    await expect(d).toBeHidden({ timeout: WRITE_MS });
  }
  await expect(row1.getByTestId("milestone-ac-covers-diff"), "the row says what changed").toContainText(
    `+${second.handle}`,
    { timeout: WRITE_MS },
  );

  // ── 2. + Add evidence on ac-2, then remove that note ───────────────────────
  const row2 = acRow(page, ac2.statement);
  await row2.getByRole("button", { name: `+ Add evidence: a note, links welcome (${ac2.handle})`, exact: true }).click();
  await row2.getByLabel(`Evidence note for ${ac2.handle}`).fill(NOTE);
  await row2.getByRole("button", { name: "Add evidence", exact: true }).click();
  const myNote = row2.getByTestId("milestone-ac-evidence-line").filter({ hasText: NOTE });
  await expect(myNote, "the note is listed").toBeVisible({ timeout: WRITE_MS });
  await myNote.getByRole("button", { name: `Remove your note on ${ac2.handle}`, exact: true }).click();
  await expect(myNote, "the note is gone").toHaveCount(0, { timeout: WRITE_MS });
  await expect(row2, "the seeded note stays").toContainText(ac2.evidenceNotes[0].body);

  // ── 3. Accept ac-1, then withdraw it ───────────────────────────────────────
  await accept(page, row1, ac1.handle);
  await fromMenu(row1, ac1.handle, "Withdraw acceptance");
  await expect(row1.getByTestId("milestone-ac-open"), "ac-1 is open again").toBeVisible({ timeout: WRITE_MS });
  await expect(row1.getByTestId("milestone-ac-accepted")).toHaveCount(0);

  // ── 4. Accept ac-2, then edit its words: the acceptance is withdrawn ───────
  await accept(page, row2, ac2.handle);
  await fromMenu(row2, ac2.handle, "Edit");
  {
    const editor = page.getByLabel(`Edit ${ac2.handle}`, { exact: true });
    await editor.fill(NEW_WORDS);
    await page.getByTestId("milestone-acs").getByRole("button", { name: "Save", exact: true }).click();
  }
  const edited = acRow(page, NEW_WORDS);
  await expect(edited.getByTestId("milestone-ac-statement"), "the new words are saved").toHaveText(NEW_WORDS, {
    timeout: WRITE_MS,
  });
  await expect(edited.getByTestId("milestone-ac-open"), "new words withdrew the acceptance").toBeVisible({
    timeout: WRITE_MS,
  });

  // ── 5. Back to In progress, with a reason ──────────────────────────────────
  await page.getByTestId("milestone-stage-back-button").click();
  {
    const d = page.getByTestId("milestone-stage-back-dialog");
    await expect(d).toBeVisible({ timeout: WRITE_MS });
    await d.getByLabel("Reason", { exact: true }).fill(BACK_REASON);
    await d.getByRole("button", { name: "Back to In progress", exact: true }).click();
    await expect(d).toBeHidden({ timeout: WRITE_MS });
  }
  await expect(currentStage(page), "the milestone is In progress again").toHaveText("In progress", { timeout: WRITE_MS });
  await expect(page.getByTestId("milestone-signoff-view")).toHaveCount(0);
});
