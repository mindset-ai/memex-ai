import type { Locator, Page } from "@playwright/test";
import { test, expect, tenantPath, emitAcEvents } from "./helpers/index.js";
import { seedOrgTenant } from "./helpers/retained.js";
import { setMilestonesEnabled } from "./helpers/milestones.js";
import {
  seedSignOffScenario,
  type SignOffScenario,
  type SignOffSeedIssue,
  type SignOffSeedSpec,
} from "./helpers/milestone-signoff.js";

// Journey 106 (spec-591 t-14) — journey C, story 2: "Sign-off with descoping" (std-28;
// s-4, re-sequenced in build so it can reach Mark done, which needs every live member
// Done and every AC accepted, dec-6). One continuous run, every act through the UI:
//
//   1. Move the In progress milestone to Sign off. The Draft Spec's issue is not listed
//      under Open issues (ac-1): a Spec that hasn't started has no issues to settle.
//   2. Won't do on the Draft Spec, with a reason: struck through under Out of scope.
//   3. Move the Build Spec to the second milestone, with a reason: it shows under Out of
//      scope here, and among the second milestone's Specs there (checked in step 12).
//   4. Won't fix one of the Verify Spec's issues, with a reason.
//   5. Convert to task on the Verify Spec's other issue: the gentle note says it stays in
//      Verify, and it does (dec-1's note). Then move the Verify Spec on, with a reason.
//   6. The paused Spec shows its Paused pill and its reason (dec-11). Won't do it.
//   7. Convert to task on one of the Done Spec's issues: the loud warning shows. Choose
//      New Spec instead (Convert to Spec), in the second milestone.
//   8. Accept ac-1, and accept ac-2 with an exception.
//   9. Mark done: the hard warning names the Done Spec's issue still open; confirm with
//      "Mark done, leaving 1 open".
//  10. The Done record shows the descopes, the exception and "Left open".
//  11. The Done tab lists the milestone.
//  12. The second milestone holds the two moved Specs and the new one.
//
// Every write waits for the page to show the server's answer, never an optimistic one:
// each settle reloads the milestone, and the assertions read what came back.
//
// Seeding goes over the env-gated test surface only [per std-28 cl-5] (t-9's
// seedSignOffScenario: no raw SQL). The tenant is per-test (std-37); seeded titles carry
// a per-call suffix, so every locator uses the returned titles and handles, never bare
// words; every name is made up (std-31). Navigation is path-based [per std-2].

const AC33 = "mindset-prod/memex-building-itself/specs/spec-591/acs/ac-33";

const T1 =
  "a milestone is signed off with descoping: leftovers settled through every dialog, an AC accepted with an exception, Mark done with an issue left open, then the record and the Done tab";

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
    `packages/ui/e2e/journey-106-spec-591-signoff-descoping.spec.ts::${testInfo.title}`,
    testInfo.duration,
  );
});

test.use({ viewport: { width: 1600, height: 1000 } });
// Twelve steps, each a real round trip and a reload of the milestone.
test.describe.configure({ timeout: 240_000 });

const FIRST_OPEN_MS = 30_000;
const WRITE_MS = 15_000;

const REASON = {
  draft: "Import waits for the new file store",
  build: "Offline work waits for the follow-on",
  wontFix: "Archived people are hidden by design",
  verify: "The filter fix lands with the follow-on",
  paused: "The digest is dropped for now",
} as const;
const EXCEPTION = "Owner search waits for the follow-on";
const PAUSE_REASON = "Waiting on a design review";

// ── Page helpers ────────────────────────────────────────────────────────────

const leftover = (page: Page, spec: SignOffSeedSpec): Locator => page.getByTestId(`signoff-leftover-${spec.handle}`);
const outOfScope = (page: Page, spec: SignOffSeedSpec): Locator => page.getByTestId(`signoff-out-${spec.handle}`);
/** Issue handles are per Spec, so a row is found by its Spec and its handle together. */
const issueRow = (page: Page, issue: SignOffSeedIssue): Locator =>
  page.getByTestId(`signoff-issue-${issue.specHandle}-${issue.handle}`);

/** A dialog by its testid, waited for. */
async function dialog(page: Page, testId: string): Promise<Locator> {
  const d = page.getByTestId(testId);
  await expect(d, `the ${testId} opens`).toBeVisible({ timeout: WRITE_MS });
  return d;
}

/** Press a dialog's confirm and wait for the dialog to close (the settle committed). */
async function confirm(d: Locator, name: string): Promise<void> {
  await d.getByRole("button", { name, exact: true }).click();
  await expect(d, `"${name}" commits and the dialog closes`).toBeHidden({ timeout: WRITE_MS });
}

/** Choose a milestone in a dialog's search field (t-21): search for its handle, then pick
 *  the match once the Priorities read has listed it. Each match reads `ms-N · name · stage`. */
async function chooseMilestone(d: Locator, label: string, handle: string): Promise<void> {
  const field = d.getByRole("combobox", { name: label, exact: true });
  await field.fill(handle);
  const match = d.getByRole("option", { name: new RegExp(`^${handle} · `) });
  await expect(match, `${handle} is offered`).toBeVisible({ timeout: WRITE_MS });
  await match.click();
  await expect(field, `${handle} is chosen`).toHaveValue(new RegExp(`^${handle} · `));
}

async function wontDo(page: Page, spec: SignOffSeedSpec, reason: string): Promise<void> {
  await leftover(page, spec).getByRole("button", { name: `Won't do: ${spec.handle}`, exact: true }).click();
  const d = await dialog(page, "signoff-wont-do-dialog");
  await d.getByLabel("Reason", { exact: true }).fill(reason);
  await confirm(d, "Mark won't do");
  await expect(leftover(page, spec), `${spec.handle} leaves Specs left`).toHaveCount(0, { timeout: WRITE_MS });
}

async function moveSpec(page: Page, spec: SignOffSeedSpec, to: string, reason: string): Promise<void> {
  await leftover(page, spec).getByRole("button", { name: `Move to milestone: ${spec.handle}`, exact: true }).click();
  const d = await dialog(page, "signoff-move-dialog");
  await chooseMilestone(d, "Destination", to);
  await d.getByLabel("Reason", { exact: true }).fill(reason);
  await confirm(d, "Move Spec");
  await expect(leftover(page, spec), `${spec.handle} leaves Specs left`).toHaveCount(0, { timeout: WRITE_MS });
}

/** An Out of scope row: the server's line and the title struck through. */
async function expectOutOfScope(page: Page, spec: SignOffSeedSpec, line: string): Promise<void> {
  const row = outOfScope(page, spec);
  await expect(row, `${spec.handle} is under Out of scope`).toBeVisible({ timeout: WRITE_MS });
  await expect(row).toContainText(`${spec.handle} · ${line}`);
  const title = row.getByTestId("signoff-out-title");
  await expect(title).toHaveText(spec.title);
  await expect(title, `${spec.handle} is struck through`).toHaveCSS("text-decoration-line", "line-through");
}

/** Open one of an issue row's three acts. */
async function openIssueAct(page: Page, issue: SignOffSeedIssue, label: string, testId: string): Promise<Locator> {
  await issueRow(page, issue).getByRole("button", { name: `${label}: ${issue.handle}`, exact: true }).click();
  return dialog(page, testId);
}

// ══════════════════════════════════════════════════════════════════════════════

test(T1, async ({ page, resources }) => {
  const tenant = await seedOrgTenant({ slug: resources.slug("j106") });
  await setMilestonesEnabled(tenant.memexId, true);
  const s: SignOffScenario = await seedSignOffScenario({ memexId: tenant.memexId });
  expect(s.warnings, "the seed returned no warnings").toEqual([]);
  expect(s.milestone.stage).toBe("in_progress");
  const { specs, issues, second } = s;
  const [ac1, ac2] = s.milestone.acs;
  const msPath = (handle: string) => tenantPath(tenant.namespaceSlug, tenant.memexSlug, `/milestones/${handle}`);

  // ── 1. Move to Sign off; the Draft Spec's issue is not listed (ac-1) ───────
  await page.goto(msPath(s.milestone.handle));
  await expect(page.getByRole("heading", { level: 1, name: s.milestone.title })).toBeVisible({ timeout: FIRST_OPEN_MS });
  await page.getByTestId("milestone-move-to-sign-off").click();
  await expect(page.getByTestId("milestone-signoff-view"), "the page is in Sign off").toBeVisible({ timeout: WRITE_MS });
  await expect(page.locator('[data-testid="milestone-stage-bar"] [aria-current="step"]')).toContainText("Sign off");

  await expect(page.getByTestId("signoff-callout-main")).toContainText(
    "Before Mark done: 4 Specs not Done · 2 milestone ACs to accept.",
  );
  await expect(page.getByTestId("signoff-mark-done"), "Mark done waits on the leftovers").toBeDisabled();
  for (const issue of [...issues.onDone, ...issues.onVerify]) {
    await expect(issueRow(page, issue), `${issue.handle} on ${issue.specHandle} is listed`).toBeVisible();
  }
  await expect(issueRow(page, issues.onDraft[0]), "the Draft Spec's issue is not listed").toHaveCount(0);

  // ── 2. Won't do on the Draft Spec ─────────────────────────────────────────
  await wontDo(page, specs.draft, REASON.draft);
  await expectOutOfScope(page, specs.draft, `Won't do: ${REASON.draft}`);

  // ── 3. Move the Build Spec to the second milestone ────────────────────────
  await moveSpec(page, specs.build, second.handle, REASON.build);
  await expectOutOfScope(page, specs.build, `Moved to ${second.handle}: ${REASON.build}`);

  // ── 4. Won't fix one of the Verify Spec's issues ──────────────────────────
  const [verifyFirst, verifySecond] = issues.onVerify;
  {
    const d = await openIssueAct(page, verifyFirst, "Won't fix", "signoff-wont-fix-dialog");
    await d.getByLabel("Reason", { exact: true }).fill(REASON.wontFix);
    await confirm(d, "Won't fix");
    await expect(issueRow(page, verifyFirst).getByTestId("signoff-outcome")).toHaveText(`Won't fix: ${REASON.wontFix}`, {
      timeout: WRITE_MS,
    });
  }

  // ── 5. Convert to task on the other: the Spec stays in Verify; then move it ─
  {
    const d = await openIssueAct(page, verifySecond, "Convert to task", "signoff-task-dialog");
    await expect(d.getByTestId("signoff-dialog-note")).toHaveText(
      `${specs.verify.handle} stays in Verify. Whoever picks up the task moves it back to Build.`,
    );
    await expect(d.getByTestId("signoff-dialog-warning"), "a note, not a warning").toHaveCount(0);
    await expect(d.getByLabel("Task", { exact: true })).toHaveValue(verifySecond.title);
    await confirm(d, "Convert to task");
    await expect(issueRow(page, verifySecond).getByTestId("signoff-outcome")).toHaveText(
      new RegExp(`^→ t-\\d+ on ${specs.verify.handle}$`),
      { timeout: WRITE_MS },
    );
    const verifyRow = leftover(page, specs.verify);
    await expect(verifyRow.getByTestId("spec-row-phase"), "the Spec stays in Verify (dec-1)").toHaveText("Verify");
    await expect(verifyRow).toContainText("Waiting on verify");
  }
  await moveSpec(page, specs.verify, second.handle, REASON.verify);
  await expectOutOfScope(page, specs.verify, `Moved to ${second.handle}: ${REASON.verify}`);

  // ── 6. The paused Spec shows its pause and reason; Won't do it ────────────
  {
    const row = leftover(page, specs.paused);
    await expect(row.getByTestId("spec-row-paused")).toHaveText("Paused");
    await expect(row, "the pause's reason is on the row (dec-11)").toContainText(PAUSE_REASON);
    await expect(row.getByTestId("spec-row-phase")).toHaveText("Specify");
  }
  await wontDo(page, specs.paused, REASON.paused);
  await expectOutOfScope(page, specs.paused, `Won't do: ${REASON.paused}`);

  // ── 7. A Done Spec's issue: the loud warning, then New Spec (Convert to Spec) ──
  const [doneConverted, doneLeftOpen] = issues.onDone;
  let newSpec: string;
  {
    const d = await openIssueAct(page, doneConverted, "Convert to task", "signoff-task-dialog");
    await expect(d.getByTestId("signoff-dialog-warning")).toHaveText(
      `${specs.done.handle} is Done. Adding a task reopens it, and the milestone can't be marked done until it's Done again.`,
    );
    await expect(d.getByRole("button", { name: "Reopen and add task", exact: true })).toBeVisible();
    await d.getByRole("button", { name: "New Spec", exact: true }).click();
    const specDialog = await dialog(page, "signoff-spec-dialog");
    await expect(page.getByTestId("signoff-task-dialog")).toHaveCount(0);
    await expect(specDialog.getByLabel("Spec title", { exact: true })).toHaveValue(doneConverted.title);
    await chooseMilestone(specDialog, "Milestone", second.handle);
    await expect(specDialog.getByTestId("signoff-spec-effects")).toContainText(
      `Creates a new Spec in Specify with ${second.handle}'s tag.`,
    );
    await confirm(specDialog, "Create Spec");
    const outcome = issueRow(page, doneConverted).getByTestId("signoff-outcome");
    const pattern = new RegExp(`^→ (spec-\\d+) in ${second.handle}$`);
    await expect(outcome).toHaveText(pattern, { timeout: WRITE_MS });
    newSpec = pattern.exec((await outcome.textContent()) ?? "")?.[1] ?? "";
    expect(newSpec, "the outcome names the new Spec").toMatch(/^spec-\d+$/);
  }
  await expect(leftover(page, specs.done), "the Done Spec stays Done, so it is not left").toHaveCount(0);
  await expect(page.getByTestId("signoff-callout-main")).toContainText("Before Mark done: 2 milestone ACs to accept.");

  // ── 8. Accept ac-1, and ac-2 with an exception ────────────────────────────
  const acRow = (statement: string) => page.getByTestId("milestone-ac").filter({ hasText: statement });
  {
    // spec-608 t-1: Accept is on the AC row's ⋯ menu.
    await page.getByRole("button", { name: `Actions for ${ac1.handle}`, exact: true }).click();
    await page.getByRole("menuitem", { name: "Accept", exact: true }).click();
    const d = await dialog(page, "milestone-ac-accept-dialog");
    await expect(d.getByTestId("milestone-ac-accept-evidence")).toContainText(
      `From Specs: ${specs.done.handle} ${specs.done.title} · Done`,
    );
    await confirm(d, "Accept");
    await expect(acRow(ac1.statement).getByTestId("milestone-ac-accepted")).toHaveText("Accepted", { timeout: WRITE_MS });
  }
  {
    // spec-608 t-1: Accept is on the AC row's ⋯ menu.
    await page.getByRole("button", { name: `Actions for ${ac2.handle}`, exact: true }).click();
    await page.getByRole("menuitem", { name: "Accept", exact: true }).click();
    const d = await dialog(page, "milestone-ac-accept-dialog");
    await d.getByRole("radio", { name: "Accept with an exception" }).check();
    await d.getByLabel("Exception", { exact: true }).fill(EXCEPTION);
    await confirm(d, "Accept with exception");
    const row = acRow(ac2.statement);
    await expect(row.getByTestId("milestone-ac-accepted")).toHaveText("Accepted with exception", { timeout: WRITE_MS });
    await expect(row.getByTestId("milestone-ac-exception")).toHaveText(`Exception: ${EXCEPTION}`);
  }

  // ── 9. Mark done: the hard warning names the issue still open ─────────────
  await expect(page.getByTestId("signoff-callout-main")).toContainText("Ready.", { timeout: WRITE_MS });
  const markDone = page.getByTestId("signoff-mark-done");
  await expect(markDone, "open issues never disable Mark done (dec-6)").toBeEnabled();
  await markDone.click();
  {
    const d = await dialog(page, "signoff-mark-done-dialog");
    const warning = d.getByTestId("signoff-mark-done-warning");
    await expect(warning, "the confirm step's warning").toBeVisible({ timeout: WRITE_MS });
    await expect(warning).toContainText("1 issue is still open and will be left open:");
    await expect(warning).toContainText(`${doneLeftOpen.handle} on ${specs.done.handle}: ${doneLeftOpen.title}`);
    await expect(warning, "only the Done Spec's other issue is open").not.toContainText(doneConverted.title);
    await expect(d.getByTestId("signoff-mark-done-summary")).toContainText("2 milestone ACs accepted, 1 with an exception");
    await confirm(d, "Mark done, leaving 1 open");
  }

  // ── 10. The Done record: the descopes, the exception and "Left open" ───────
  await expect(page.getByTestId("milestone-done-view"), "the page is Done").toBeVisible({ timeout: WRITE_MS });
  await expect(page.locator('[data-testid="milestone-stage-bar"] [aria-current="step"]')).toContainText("Done");
  const recordRow = (key: string) => page.locator(`[data-testid="milestone-done-row"][data-row="${key}"]`);
  const descoped = recordRow("descoped");
  await expect(descoped).toContainText(`${specs.draft.handle} · Won't do: ${REASON.draft}`);
  await expect(descoped).toContainText(`${specs.paused.handle} · Won't do: ${REASON.paused}`);
  await expect(descoped).toContainText(`${specs.build.handle} · Moved to ${second.handle}: ${REASON.build}`);
  await expect(descoped).toContainText(`${specs.verify.handle} · Moved to ${second.handle}: ${REASON.verify}`);
  const acceptance = recordRow("acceptance");
  await expect(acceptance).toContainText(`${ac1.handle}: ${ac1.statement} · Accepted`);
  await expect(acceptance).toContainText(`${ac2.handle}: ${ac2.statement} · Accepted with exception`);
  await expect(acceptance).toContainText(`: ${EXCEPTION}`);
  const issuesRow = recordRow("issues");
  await expect(issuesRow).toContainText(`Left open: ${doneLeftOpen.handle} on ${specs.done.handle}`);
  await expect(page.getByTestId("milestone-done-subline")).toContainText("delivered 1 · 2 won't do · 2 moved");

  // ── 11. The Done tab lists the milestone ──────────────────────────────────
  await page.goto(tenantPath(tenant.namespaceSlug, tenant.memexSlug, "/milestones"));
  const doneTab = page.getByTestId("milestones-tab-done");
  await expect(doneTab).toHaveText("Done · 1", { timeout: FIRST_OPEN_MS });
  await expect(
    page.locator(`[data-testid="milestone-row"][data-handle="${s.milestone.handle}"]`),
    "a Done milestone leaves Priorities",
  ).toHaveCount(0);
  await doneTab.click();
  const doneRow = page.locator(`[data-testid="done-milestone-row"][data-handle="${s.milestone.handle}"]`);
  await expect(doneRow).toBeVisible({ timeout: WRITE_MS });
  await expect(doneRow.getByTestId("done-milestone-title")).toHaveText(s.milestone.title);
  await expect(doneRow.getByTestId("done-milestone-summary")).toHaveText("Planned 5 · delivered 1 · 2 won't do · 2 moved");
  await expect(doneRow.getByTestId("done-milestone-exceptions")).toHaveText("1 exception");

  // ── 12. The second milestone holds the moved Specs and the new one ────────
  await page.goto(msPath(second.handle));
  await expect(page.getByRole("heading", { level: 1, name: second.title })).toBeVisible({ timeout: FIRST_OPEN_MS });
  for (const handle of [specs.build.handle, specs.verify.handle, newSpec]) {
    await expect(
      page.locator(`[data-testid="milestone-spec"][data-handle="${handle}"]`),
      `${handle} joined ${second.handle}`,
    ).toBeVisible({ timeout: WRITE_MS });
  }
});
