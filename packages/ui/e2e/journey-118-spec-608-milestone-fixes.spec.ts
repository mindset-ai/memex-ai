import type { Locator, Page } from "@playwright/test";
import { test, expect, tenantPath, emitAcEvents } from "./helpers/index.js";
import { seedOrgTenant, seedSpec } from "./helpers/retained.js";
import { getMilestone, seedMilestone, setMilestonesEnabled, startMilestone } from "./helpers/milestones.js";

// Journey 118 (spec-608 t-10) — the milestone fixes no journey covered before (std-28).
// Two continuous runs, every act through the UI, each waiting for the page to show the
// server's answer, and the load-bearing outcomes re-read through the test surface so an
// optimistic render alone can never pass:
//
// T1 — removing and accepting milestone ACs (dec-1, dec-2; issue-1):
//   1. In Plan, remove ac-3 with no reason: it moves to "Removed (1)" with its sub-line.
//   2. Start. In progress, accept ac-2 from its ⋯ menu, then withdraw it; ACs accepted
//      follows (0/2 → 1/2 → 0/2). Accept ac-1.
//   3. Remove the accepted ac-1 with a blank reason: the server refuses, and the dialog
//      says why. With a reason it lands in "Removed (2)" with the reason on its sub-line,
//      in Scope changes as "ac-1 was removed" with that reason, and ACs accepted drops to 0/1.
//
// T2 — the stage bar and the need after Start (dec-3, dec-4):
//   1. In progress: the bar marks In progress "Current stage"; Plan is open, later
//      stages are not.
//   2. Open Plan through the stage bar: "Viewing", the need and references are readable,
//      In progress is still the current stage, and the milestone has not moved.
//   3. Edit "Problem space" and add a "Design goals" section there.
//   4. Back to In progress: the banner says 2 changes need a reason, and Scope changes
//      lists "Need edited: Problem space" and "Need edited: Design goals", each with
//      "Reason needed". Add reason on one: it shows the reason, and the banner drops to 1.
//
// Seeding goes over the env-gated test surface only [per std-28 cl-5]. The tenant is
// per-test (std-37); every name is made up (std-31). Navigation is path-based [per std-2].

const SPEC_608 = "mindset-prod/memex-building-itself/specs/spec-608/acs";
const AC1 = `${SPEC_608}/ac-1`;
const AC2 = `${SPEC_608}/ac-2`;
const AC3 = `${SPEC_608}/ac-3`;
const AC6 = `${SPEC_608}/ac-6`;
const AC8 = `${SPEC_608}/ac-8`;
const AC9 = `${SPEC_608}/ac-9`;

// spec-619: a reference's long note wraps below its label, never squeezes it (T2 step 2).
const SPEC_619 = "mindset-prod/memex-building-itself/specs/spec-619/acs";

const T1 =
  "a milestone AC is removed in Plan without a reason and after Start with one, and an AC is accepted and withdrawn from its menu in In progress";
const T2 =
  "from In progress the stage bar opens Plan, where the need is read and edited, and each need edit asks for a reason until one is added";

const ACS_BY_TEST: Record<string, string[]> = {
  [T1]: [AC1, AC2, AC9],
  [T2]: [AC3, AC6, AC8, `${SPEC_619}/ac-1`, `${SPEC_619}/ac-2`, `${SPEC_619}/ac-3`],
};

// Hand-rolled as journeys 100 to 117 do; pass and fail both emit, a skipped test nothing.
test.afterEach(async ({}, testInfo) => {
  if (testInfo.status === "skipped") return;
  const acRefs = ACS_BY_TEST[testInfo.title] ?? [];
  if (acRefs.length === 0) return;
  await emitAcEvents(
    acRefs,
    testInfo.status === "passed" ? "pass" : "fail",
    `packages/ui/e2e/journey-118-spec-608-milestone-fixes.spec.ts::${testInfo.title}`,
    testInfo.duration,
  );
});

test.use({ viewport: { width: 1600, height: 1000 } });
test.describe.configure({ timeout: 180_000 });

const FIRST_OPEN_MS = 30_000;
const WRITE_MS = 15_000;

/** The dev user every write is attributed to (fixtures.ts DEV_NAME). */
const DEV_NAME = "Dev User";

// ── Page helpers ────────────────────────────────────────────────────────────

const acRow = (page: Page, statement: string): Locator =>
  page.getByTestId("milestone-ac").filter({ hasText: statement });

const acsAccepted = (page: Page): Locator =>
  page.getByTestId("milestone-fact-acs").getByTestId("milestone-fact-value");

const stageTab = (page: Page, label: string): Locator =>
  page.getByTestId("milestone-stage-bar").getByRole("tab", { name: label, exact: true });

const scopeEntry = (page: Page, what: string): Locator =>
  page
    .getByTestId("milestone-scope-changes")
    .getByTestId("milestone-scope-change")
    .filter({ has: page.getByTestId("milestone-scope-change-what").getByText(what, { exact: true }) });

/** Choose `item` from the AC row's ⋯ menu. */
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

/** Open the Remove dialog for `handle` from its row's ⋯ menu. */
async function openRemove(page: Page, row: Locator, handle: string): Promise<Locator> {
  await fromMenu(row, handle, "Remove");
  const d = page.getByTestId("milestone-ac-remove-dialog");
  await expect(d).toBeVisible({ timeout: WRITE_MS });
  await expect(d.getByRole("heading", { name: `Remove ${handle}` })).toBeVisible();
  return d;
}

// ── The milestone as the server reads it ────────────────────────────────────

interface Spec608View {
  stage: string;
  acs: Array<{ handle: string; acceptedAt: string | null }>;
  removedAcs: Array<{ handle: string; statement: string; text: string }>;
  pendingReasonCount: number;
  pendingReasons: Array<{ kind: string }>;
}

async function readMilestone(memexId: string, handle: string): Promise<Spec608View> {
  const m = await getMilestone(memexId, handle);
  if (!m) throw new Error(`readMilestone: ${handle} not found`);
  return m as unknown as Spec608View;
}

// ══════════════════════════════════════════════════════════════════════════════

test(T1, async ({ page, resources }) => {
  const tenant = await seedOrgTenant({ slug: resources.slug("j118a") });
  const { memexId } = tenant;
  await setMilestonesEnabled(memexId, true);
  const spec = await seedSpec({ memexId, title: "Lantern ledger import" });
  const STATEMENTS = [
    "A shop owner imports last month's ledger in one step",
    "Every imported line keeps its original date",
    "The import runs on a phone as well as a laptop",
  ] as const;
  const REMOVE_REASON = "Phones are out of reach for the pilot shops this quarter";
  const ms = await seedMilestone({
    memexId,
    title: "Lantern ledger",
    tag: { kind: "new", value: `lantern-${resources.uniq}` },
    targetDate: "2031-03-14",
    needSection: { content: "Shop owners retype last month's ledger by hand." },
    acs: [...STATEMENTS],
    specDocIds: [spec.docId],
  });
  const [ac1, ac2, ac3] = ms.acs;
  const msPath = tenantPath(tenant.namespaceSlug, tenant.memexSlug, `/milestones/${ms.handle}`);

  await page.goto(msPath);
  await expect(page.getByTestId("milestone-plan-view"), "the page opens in Plan").toBeVisible({
    timeout: FIRST_OPEN_MS,
  });

  // ── 1. In Plan, remove ac-3 with no reason ─────────────────────────────────
  await test.step("1. in Plan, an AC is removed without a reason", async () => {
    const d = await openRemove(page, acRow(page, STATEMENTS[2]), ac3.handle);
    await d.getByRole("button", { name: "Remove AC", exact: true }).click();
    await expect(d).toBeHidden({ timeout: WRITE_MS });

    const removed = page.getByTestId("milestone-acs-removed");
    await expect(removed.locator("summary"), "the Removed group").toHaveText("Removed (1)", { timeout: WRITE_MS });
    const gone = removed.getByTestId("milestone-ac-removed");
    await expect(gone.getByTestId("milestone-ac-removed-statement")).toHaveText(STATEMENTS[2]);
    await expect(gone.getByTestId("milestone-ac-removed-sub"), "who removed it, no reason").toHaveText(
      new RegExp(`^${ac3.handle} · Removed .+ by ${DEV_NAME}$`),
    );
    await expect(acRow(page, STATEMENTS[2]), "it left the counted list").toHaveCount(0);

    const m = await readMilestone(memexId, ms.handle);
    expect(m.acs.map((a) => a.handle)).toEqual([ac1.handle, ac2.handle]);
    expect(m.removedAcs.map((a) => a.handle)).toEqual([ac3.handle]);
  });

  // ── 2. Start; accept and withdraw from the ⋯ menu in In progress ──────────
  await test.step("2. in In progress, an AC is accepted and withdrawn from its menu", async () => {
    await startMilestone({ memexId, handle: ms.handle });
    await page.reload();
    await expect(page.getByTestId("milestone-progress-view"), "In progress").toBeVisible({ timeout: FIRST_OPEN_MS });
    await expect(acsAccepted(page), "the removed AC is not counted").toHaveText("0/2");

    const row2 = acRow(page, STATEMENTS[1]);
    await accept(page, row2, ac2.handle);
    await expect(acsAccepted(page)).toHaveText("1/2", { timeout: WRITE_MS });
    await fromMenu(row2, ac2.handle, "Withdraw acceptance");
    await expect(row2.getByTestId("milestone-ac-open"), "ac-2 is open again").toBeVisible({ timeout: WRITE_MS });
    await expect(acsAccepted(page)).toHaveText("0/2", { timeout: WRITE_MS });
    expect((await readMilestone(memexId, ms.handle)).acs.every((a) => a.acceptedAt === null)).toBe(true);

    await accept(page, acRow(page, STATEMENTS[0]), ac1.handle);
    await expect(acsAccepted(page)).toHaveText("1/2", { timeout: WRITE_MS });
  });

  // ── 3. After Start: a blank reason is refused; with one, the AC is removed ──
  await test.step("3. after Start, removing needs a reason, and the removal is on the record", async () => {
    const row1 = acRow(page, STATEMENTS[0]);
    const d = await openRemove(page, row1, ac1.handle);
    await d.getByRole("button", { name: "Remove AC", exact: true }).click();
    await expect(d.getByRole("alert"), "the server's refusal, as said").toContainText(
      "Give a reason for removing this AC",
      { timeout: WRITE_MS },
    );
    await expect(d, "the dialog stays open").toBeVisible();
    expect((await readMilestone(memexId, ms.handle)).acs.map((a) => a.handle)).toContain(ac1.handle);

    await d.getByLabel("Removal reason", { exact: true }).fill(REMOVE_REASON);
    await d.getByRole("button", { name: "Remove AC", exact: true }).click();
    await expect(d).toBeHidden({ timeout: WRITE_MS });

    const removed = page.getByTestId("milestone-acs-removed");
    await expect(removed.locator("summary")).toHaveText("Removed (2)", { timeout: WRITE_MS });
    const gone = removed.getByTestId("milestone-ac-removed").filter({ hasText: STATEMENTS[0] });
    await expect(gone.getByTestId("milestone-ac-removed-sub"), "who, and why").toHaveText(
      new RegExp(`^${ac1.handle} · Removed .+ by ${DEV_NAME}: ${REMOVE_REASON}$`),
    );
    await expect(row1, "it left the counted list").toHaveCount(0);
    await expect(acsAccepted(page), "its acceptance went with it").toHaveText("0/1", { timeout: WRITE_MS });

    const entry = scopeEntry(page, `${ac1.handle} was removed`);
    await expect(entry, "Scope changes records the removal").toHaveCount(1, { timeout: WRITE_MS });
    await expect(entry.getByTestId("milestone-scope-change-reason")).toHaveText(`Reason: ${REMOVE_REASON}`);
    await expect(entry.getByTestId("milestone-scope-change-reason-needed"), "it already has its reason").toHaveCount(0);

    const m = await readMilestone(memexId, ms.handle);
    expect(m.acs.map((a) => a.handle)).toEqual([ac2.handle]);
    expect(m.removedAcs.map((a) => a.handle).sort()).toEqual([ac1.handle, ac3.handle].sort());
    expect(m.pendingReasonCount).toBe(0);
  });
});

/** The laid-out boxes of one reference row's label and note (spec-619). */
async function referenceLayout(page: Page, label: string) {
  const row = page.getByTestId("milestone-reference").filter({ hasText: label });
  const link = row.getByRole("link", { name: label });
  const [labelBox, noteBox, lineHeight] = await Promise.all([
    link.boundingBox(),
    row.getByTestId("milestone-reference-note").boundingBox(),
    link.evaluate((el) => parseFloat(getComputedStyle(el).lineHeight)),
  ]);
  if (!labelBox || !noteBox) throw new Error(`reference "${label}" is not laid out`);
  return { label: labelBox, note: noteBox, lineHeight };
}

// ══════════════════════════════════════════════════════════════════════════════

test(T2, async ({ page, resources }) => {
  const tenant = await seedOrgTenant({ slug: resources.slug("j118b") });
  const { memexId } = tenant;
  await setMilestonesEnabled(memexId, true);
  const spec = await seedSpec({ memexId, title: "Quill invoice reminders" });
  const NEED = "Shop owners chase unpaid invoices from memory.";
  const NEW_NEED = "Shop owners chase unpaid invoices from memory, and miss one in five.";
  const GOALS = "One reminder a week, never more.";
  const REASON = "The pilot shops counted what they miss";
  const reference = {
    kind: "link" as const,
    label: "Reminder survey",
    url: "https://example.com/reminder-survey",
    note: "Pilot shops, March",
  };
  // A note far wider than the row: it must wrap under the label, never squeeze it.
  const longNoted = {
    kind: "link" as const,
    label: "Connections to connectors rename impact",
    url: "https://example.com/rename-impact",
    note: "Impact report of the rename, snapshot of 4 Nov 2026. The Spec is authoritative if a decision changes after this snapshot.",
  };
  const ms = await seedMilestone({
    memexId,
    title: "Quill reminders",
    tag: { kind: "new", value: `quill-${resources.uniq}` },
    targetDate: "2031-04-18",
    needSection: { content: NEED },
    references: [reference, longNoted],
    acs: ["A shop owner sees every unpaid invoice in one list"],
    specDocIds: [spec.docId],
    start: true,
  });
  expect(ms.started, "the milestone is In progress").toBe(true);

  await page.goto(tenantPath(tenant.namespaceSlug, tenant.memexSlug, `/milestones/${ms.handle}`));
  await expect(page.getByTestId("milestone-progress-view"), "the page opens In progress").toBeVisible({
    timeout: FIRST_OPEN_MS,
  });

  // ── 1. The bar: In progress is current; Plan is open, later stages are not ─
  await test.step("1. the stage bar shows the current stage and which stages it opens", async () => {
    const inProgress = stageTab(page, "In progress");
    await expect(inProgress).toHaveAttribute("aria-current", "step");
    await expect(inProgress).toContainText("Current stage");
    await expect(stageTab(page, "Plan")).toBeEnabled();
    await expect(stageTab(page, "Sign off")).toBeDisabled();
    await expect(stageTab(page, "Done")).toBeDisabled();
  });

  // ── 2. Open Plan through the bar and read the need and references ─────────
  await test.step("2. Plan opens from the bar, shows the need and references, and moves nothing", async () => {
    await stageTab(page, "Plan").click();
    await expect(page.getByTestId("milestone-plan-view"), "the Plan view").toBeVisible({ timeout: WRITE_MS });
    await expect(page.getByTestId("milestone-progress-view")).toHaveCount(0);
    const plan = stageTab(page, "Plan");
    await expect(plan).toHaveAttribute("aria-selected", "true");
    await expect(plan).toContainText("Viewing");
    await expect(plan).not.toHaveAttribute("aria-current", "step");
    const inProgress = stageTab(page, "In progress");
    await expect(inProgress, "In progress is still the current stage").toHaveAttribute("aria-current", "step");
    await expect(inProgress).toContainText("Current stage");

    const need = page.getByTestId("milestone-need");
    await expect(need.getByTestId("milestone-need-sections"), "the need reads").toContainText(NEED);
    await expect(page.getByTestId("milestone-references"), "the references read").toContainText(reference.label);
    // spec-619: a short note sits on its label's line, to its right (ac-2); a long note
    // never squeezes the label into a letter-wide column — the label reads on one line and
    // the note wraps below it (ac-1).
    const short = await referenceLayout(page, reference.label);
    expect(short.label.height, "a short-noted label reads on one line").toBeLessThan(short.lineHeight * 1.5);
    expect(Math.abs(short.note.y - short.label.y), "a short note shares its label's line").toBeLessThan(
      short.lineHeight,
    );
    expect(short.note.x, "a short note sits right of its label").toBeGreaterThan(short.label.x + short.label.width);
    const long = await referenceLayout(page, longNoted.label);
    expect(long.label.height, "the label reads on one line beside a long note").toBeLessThan(long.lineHeight * 1.5);
    expect(long.note.y, "a long note wraps below its label").toBeGreaterThanOrEqual(long.label.y + long.label.height);
    expect((await readMilestone(memexId, ms.handle)).stage, "opening Plan never moves the milestone").toBe(
      "in_progress",
    );
  });

  // ── 3. Edit a need section, and add one ────────────────────────────────────
  await test.step("3. a need section is edited and another added after Start", async () => {
    const need = page.getByTestId("milestone-need");
    await need.getByRole("button", { name: "Edit Problem space", exact: true }).click();
    const editor = need.getByRole("form", { name: "Edit Problem space" });
    await expect(editor).toBeVisible({ timeout: WRITE_MS });
    await editor.getByLabel("Problem space", { exact: true }).fill(NEW_NEED);
    await editor.getByRole("button", { name: "Save", exact: true }).click();
    await expect(editor).toBeHidden({ timeout: WRITE_MS });
    await expect(need.getByTestId("milestone-need-sections")).toContainText(NEW_NEED, { timeout: WRITE_MS });

    await need.getByTestId("milestone-section-chips").getByRole("button", { name: "Design goals", exact: true }).click();
    const form = need.getByRole("form", { name: "New section: Design goals" });
    await form.getByLabel("Content", { exact: true }).fill(GOALS);
    await form.getByRole("button", { name: "Add section", exact: true }).click();
    await expect(form).toBeHidden({ timeout: WRITE_MS });
    await expect(need.getByTestId("milestone-need-sections")).toContainText(GOALS, { timeout: WRITE_MS });

    await expect
      .poll(async () => (await readMilestone(memexId, ms.handle)).pendingReasonCount, {
        message: "each edited section is one change needing a reason",
        timeout: WRITE_MS,
      })
      .toBe(2);
  });

  // ── 4. Back to In progress: Scope changes asks why; Add reason answers ────
  await test.step("4. Scope changes shows each need edit as needing a reason, and Add reason clears one", async () => {
    await stageTab(page, "In progress").click();
    await expect(page.getByTestId("milestone-progress-view")).toBeVisible({ timeout: WRITE_MS });
    const bannerText = page.getByTestId("milestone-reasons-banner-text");
    await expect(bannerText).toContainText("2 changes need a reason.", { timeout: WRITE_MS });

    const edited = scopeEntry(page, "Need edited: Problem space");
    const added = scopeEntry(page, "Need edited: Design goals");
    await expect(edited.getByTestId("milestone-scope-change-reason-needed")).toHaveText("Reason needed", {
      timeout: WRITE_MS,
    });
    await expect(added.getByTestId("milestone-scope-change-reason-needed")).toHaveText("Reason needed");

    await edited.getByRole("button", { name: "Add reason: Need edited: Problem space", exact: true }).click();
    const dialog = page.getByTestId("milestone-add-reason-dialog");
    await expect(dialog).toBeVisible({ timeout: WRITE_MS });
    await dialog.getByLabel("Reason").fill(REASON);
    await dialog.getByRole("button", { name: "Add reason" }).click();
    await expect(dialog).toBeHidden({ timeout: WRITE_MS });

    await expect(edited.getByTestId("milestone-scope-change-reason")).toHaveText(`Reason: ${REASON}`, {
      timeout: WRITE_MS,
    });
    await expect(edited.getByTestId("milestone-scope-change-reason-needed")).toHaveCount(0);
    await expect(added.getByTestId("milestone-scope-change-reason-needed"), "the other still asks").toHaveText(
      "Reason needed",
    );
    await expect(bannerText, "the banner count drops").toContainText("1 change needs a reason.", { timeout: WRITE_MS });

    const m = await readMilestone(memexId, ms.handle);
    expect(m.pendingReasonCount).toBe(1);
    expect(m.pendingReasons.map((r) => r.kind)).toEqual(["need_edited"]);
    expect(m.stage).toBe("in_progress");
  });
});
