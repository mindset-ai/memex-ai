import type { Locator, Page } from "@playwright/test";
import { test, expect, tenantPath, emitAcEvents } from "./helpers/index.js";
import {
  getBoardOrder,
  seedOrgTenant,
  seedSpec,
  setDocStatus,
  type SeededOrgTenant,
} from "./helpers/retained.js";
import {
  MILESTONE_PEOPLE_NAMES,
  getMilestone,
  listMilestones,
  seedMilestonePerson,
  type MilestoneView,
} from "./helpers/milestones.js";

// Journey 103 (spec-590 t-19) — journey A: from switching Milestones on to an In
// progress milestone (std-28; prototype story 1 up to sign-off). One continuous run,
// every step through the UI:
//
//   1. An org admin switches Milestones on in Memex settings: the Memex is clean, so it
//      turns on at once with no check dialog (t-36), the tag group reads `milestone`,
//      and Milestones appears directly under Specs.
//   2. New milestone with an owner, an assignee and a new tag, no target: its page
//      opens in Plan.
//   3. "Problem space" from its chip, a reference link and a milestone AC.
//   4. Search by title and Add two existing Specs: each carries the tag, and the
//      second, which sat ABOVE the first on the board, now sits directly after it.
//   5. Add a Spec already in Build: the "in Build or Verify while this milestone is in
//      Plan" warning shows, as the server wrote it.
//   6. Copy the coding-agent prompt ("Copy prompt: find and draft the Specs", spec-608 t-9): the dialog and the clipboard hold the
//      milestone's full ref and its tag.
//   7. Start is disabled with one blocker, "Set a target date". Set a target, Start:
//      the page shows In progress, the Original plan line and the progress facts.
//   8. A real drag in Order of work, then Open on board: the filtered board shows the
//      same order, and only the milestone's Specs.
//
// Every server-worded string (warning, blockers, original plan, facts, status) is
// read back through /api/__test__/milestone and must be exactly what the
// page shows, so the browser computes none of them (ac-19's rule, seen end to end).
// Every write waits for the server's answer and is re-read through the test surface,
// so an optimistic render alone can never pass.
//
// Seeding (the org, its two extra members, four Specs, one moved to Build) goes over
// the env-gated test surface only [per std-28 cl-5]; the tenant is per-test (std-37)
// and every name is made up (std-31). Navigation is path-based [per std-2].

const AC42 = "mindset-prod/memex-building-itself/specs/spec-590/acs/ac-42";
// dec-17 (t-27): the page's Spec search finds each Spec by its title, whole or in part.
const AC51 = "mindset-prod/memex-building-itself/specs/spec-590/acs/ac-51";
// t-36 (issue-4): switching on in a clean Memex applies at once, with no check dialog.
const AC55 = "mindset-prod/memex-building-itself/specs/spec-590/acs/ac-55";

const T1 =
  "an org admin switches Milestones on, plans a milestone through its page, starts it, and a drag in Order of work matches the filtered board";

const ACS_BY_TEST: Record<string, string[]> = { [T1]: [AC42, AC51, AC55] };

// Hand-rolled as journeys 100 and 101 do: installAcEmission's structural test type does
// not accept the fixture-extended `test` under --strict, and this file type-checks strict.
// Pass and fail both emit; a skipped test emits nothing.
test.afterEach(async ({}, testInfo) => {
  if (testInfo.status === "skipped") return;
  const acRefs = ACS_BY_TEST[testInfo.title] ?? [];
  if (acRefs.length === 0) return;
  await emitAcEvents(
    acRefs,
    testInfo.status === "passed" ? "pass" : "fail",
    `packages/ui/e2e/journey-103-spec-590-milestone-plan-to-start.spec.ts::${testInfo.title}`,
    testInfo.duration,
  );
});

// Wide enough that the Plan view's two columns and all board columns sit on screen.
test.use({ viewport: { width: 1600, height: 1000 } });
// Eight steps, each waiting on real round trips.
test.describe.configure({ timeout: 180_000 });

const FIRST_OPEN_MS = 30_000;
const PAGE_MS = 15_000;
const WRITE_MS = 15_000;

const TITLE = "Lantern launch";
const TAG_VALUE = "lantern-launch";
const TAG_TEXT = `milestone::${TAG_VALUE}`;
const [OWNER_NAME, ASSIGNEE_NAME] = MILESTONE_PEOPLE_NAMES;

/** Seeded Spec titles. None is a substring of another, so a card is found by its title. */
const SPEC = {
  intake: "Lantern intake form",
  export: "Lantern export",
  alerts: "Lantern alerts",
  wren: "Wren notes",
} as const;
const UNIVERSE: readonly string[] = Object.values(SPEC);

/** Each Spec's purpose. None of them says the words a person types to find the Spec. */
const PURPOSE = {
  intake: "Capture each returned lantern at the depot counter with its condition.",
  export: "Produce a weekly spreadsheet of lantern stock per depot for the regional office.",
  alerts: "Warn a depot lead when lantern stock falls below the reorder threshold.",
  wren: "Keep free-form notes about field visits.",
} as const;
/**
 * What a person types to find each Spec: its title, whole or in part (dec-4, dec-17: the
 * page's search is the same Memex search a coding agent runs, and it matches titles).
 * The export is searched by its exact title, the case journey A first found failing.
 */
const QUERY = { intake: "intake form", export: SPEC.export, alerts: "ALERTS" } as const;

// ── The milestone as the server reads it ────────────────────────────────────

/** The fact tiles' words, as the server computes them (t-7's computeFacts). */
interface MilestoneFacts {
  specsDone: { text: string; breakdown: string };
  acsAccepted: { text: string };
  scope: { specCount: number; text: string } | null;
  target: { daysToTarget: number | null; daysText: string | null; label: string };
}

type MilestoneDetailView = MilestoneView & { facts: MilestoneFacts; stage: string };

/** The milestone through the test surface; it must exist. */
async function readMilestone(memexId: string, handle: string): Promise<MilestoneDetailView> {
  const m = await getMilestone(memexId, handle);
  if (!m) throw new Error(`readMilestone: ${handle} not found`);
  const detail = m as MilestoneDetailView;
  if (!detail.facts) throw new Error(`readMilestone: ${handle} came back without its facts`);
  return detail;
}

/** The given titles in the STORED board order (the whole board, every phase). */
async function boardTitles(memexId: string): Promise<string[]> {
  return (await getBoardOrder(memexId)).map((s) => s.title).filter((t) => UNIVERSE.includes(t));
}

// ── Page helpers ────────────────────────────────────────────────────────────

const nav = (page: Page): Locator => page.getByTestId("primary-nav");

/** The nav's link labels in order, a trailing count stripped ("Specs 4" → "Specs"). */
async function navLabels(page: Page): Promise<string[]> {
  return nav(page)
    .getByRole("link")
    .evaluateAll((els) => els.map((el) => (el.textContent ?? "").replace(/\d+$/, "").trim()));
}

const saved = (page: Page, method: string, pathEnd: string) =>
  page.waitForResponse(
    (r) => r.request().method() === method && new URL(r.url()).pathname.endsWith(pathEnd),
    { timeout: WRITE_MS },
  );

/** A `YYYY-MM-DD` calendar date `days` after today in GMT (targets are GMT dates, dec-6). */
function gmtDatePlus(days: number): string {
  const now = new Date();
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + days));
  return d.toISOString().slice(0, 10);
}

/** Search the Plan view for `query` and Add the Spec with `handle`; waits for the join. */
async function addSpecViaSearch(page: Page, msHandle: string, query: string, specHandle: string): Promise<void> {
  const search = page.getByRole("searchbox", { name: "Search Specs to add" });
  await search.fill(query);
  const result = page.locator(`[data-testid="milestone-spec-search-result"][data-handle="${specHandle}"]`);
  await expect(result, `${specHandle} found by "${query}"`).toBeVisible({ timeout: WRITE_MS });
  await expect(page.getByTestId("milestone-spec-search-hint")).toBeVisible();
  const joined = saved(page, "POST", `/milestones/${msHandle}/specs`);
  await result.getByRole("button", { name: `Add ${specHandle}`, exact: true }).click();
  expect((await joined).ok(), `adding ${specHandle} succeeded`).toBe(true);
  await expect(
    page.locator(`[data-testid="milestone-spec"][data-handle="${specHandle}"]`),
    `${specHandle} listed in the milestone`,
  ).toBeVisible({ timeout: WRITE_MS });
  await expect(page.getByTestId("milestone-placement-warning")).toHaveCount(0);
}

const orderRows = (page: Page): Locator => page.getByTestId("milestone-order-row");

const orderRow = (page: Page, handle: string): Locator =>
  page.locator(`[data-testid="milestone-order-row"][data-handle="${handle}"]`);

async function shownWorkOrder(page: Page): Promise<string[]> {
  return orderRows(page).evaluateAll((els) => els.map((el) => el.getAttribute("data-handle") ?? ""));
}

/**
 * Drag an Order of work row by its handle onto the upper half of `target` (the gap
 * above it) with the real mouse, so the list's own native HTML5 dragstart / dragover /
 * drop handlers run — journey 101's dragRowAbove, on this list's drag handle.
 */
async function dragOrderRowAbove(page: Page, source: Locator, target: Locator): Promise<void> {
  const handle = source.getByTestId("milestone-order-drag-handle");
  await handle.scrollIntoViewIfNeeded();
  const from = await handle.boundingBox();
  const to = await target.boundingBox();
  if (!from || !to) throw new Error("dragOrderRowAbove: a row or its drag handle is not rendered");

  const sx = from.x + from.width / 2;
  const sy = from.y + from.height / 2;
  const tx = to.x + to.width / 2;
  const ty = to.y + to.height * 0.25;

  await page.mouse.move(sx, sy);
  await page.mouse.down();
  // A small first hop starts the native drag; the stepped move fires dragover along the
  // way and finally over the target's upper half.
  await page.mouse.move(sx + 8, sy + 8, { steps: 4 });
  await page.mouse.move(tx, ty, { steps: 20 });
  await page.mouse.move(tx, ty + 1, { steps: 2 });
  await page.mouse.up();
}

type Column = "draft" | "specify" | "build" | "verify" | "done";

const column = (page: Page, id: Column): Locator => page.getByTestId(`kanban-column-${id}`);

/** The seeded titles in the order a board column shows them. */
async function columnTitles(page: Page, id: Column): Promise<string[]> {
  const headings = await column(page, id).getByTestId("spec-card").locator("h3").allInnerTexts();
  return headings
    .map((h) => UNIVERSE.find((t) => h.includes(t)))
    .filter((t): t is string => t !== undefined);
}

// ══════════════════════════════════════════════════════════════════════════════

test(T1, async ({ page, resources }) => {
  // spec-647: the Specs page opens as a list; this journey drives the board, the remembered toggle.
  await page.addInitScript(() => window.localStorage.setItem("memex:specs:view", "board"));
  // ── Seeding: an org Memex (dev is its admin), two more members, four Specs ──
  const tenant: SeededOrgTenant = await seedOrgTenant({ slug: resources.slug("j103") });
  const { memexId, namespaceSlug: ns, memexSlug: mx } = tenant;
  const owner = await seedMilestonePerson({
    orgId: tenant.orgId,
    uniq: resources.uniq,
    label: "j103-owner",
    name: OWNER_NAME,
  });
  const assignee = await seedMilestonePerson({
    orgId: tenant.orgId,
    uniq: resources.uniq,
    label: "j103-assignee",
    name: ASSIGNEE_NAME,
  });
  // The export is seeded BEFORE the intake form: a new Spec lands at the top of its
  // column (spec-455 t-9, dec-5), so the later one sits above the earlier.
  const exportSpec = await seedSpec({ memexId, title: SPEC.export, purpose: PURPOSE.export });
  const intake = await seedSpec({ memexId, title: SPEC.intake, purpose: PURPOSE.intake });
  const alerts = await seedSpec({ memexId, title: SPEC.alerts, purpose: PURPOSE.alerts });
  await seedSpec({ memexId, title: SPEC.wren, purpose: PURPOSE.wren });
  await setDocStatus({ memexId, docId: alerts.docId, status: "build" });

  // The premise of step 4, checked rather than assumed: the intake form sits above the
  // export, so placing it after the export when it joins is a real move.
  const boardBefore = await boardTitles(memexId);
  expect(boardBefore.indexOf(SPEC.intake), "intake form above export before any join").toBeLessThan(
    boardBefore.indexOf(SPEC.export),
  );

  // ── 1. Switch Milestones on in Memex settings ────────────────────────────────
  await test.step("1. an org admin switches Milestones on", async () => {
    await page.goto(tenantPath(ns, mx, "/settings?tab=features"));
    const section = page.getByTestId("milestones-settings");
    await expect(section, "the Milestones settings section").toBeVisible({ timeout: FIRST_OPEN_MS });
    await expect(section).toContainText("Off · nobody in this Memex sees Milestones");
    // Off has been read from the server (the line says so), so the nav is final.
    await expect(nav(page).getByRole("link", { name: "Specs" })).toBeVisible();
    await expect(nav(page).getByRole("link", { name: "Milestones" })).toHaveCount(0);

    const toggle = page.getByTestId("milestones-switch");
    await expect(toggle).toHaveAttribute("aria-checked", "false");
    // t-36 (ac-55): the switch runs the server's check itself, and a clean Memex (this
    // fresh tenant is one) turns on at once, with no check dialog to confirm.
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-checked", "true", { timeout: WRITE_MS });
    await expect(page.getByRole("dialog", { name: "Turn on Milestones" })).toHaveCount(0);
    await expect(section).toContainText("On · everyone in this Memex sees Milestones under Specs");
    await expect(page.getByTestId("milestones-tag-group")).toHaveValue("milestone");

    // Milestones appears in the nav, right after Standards (spec-646's order), without a reload.
    await expect(nav(page).getByRole("link", { name: "Milestones" })).toBeVisible();
    const labels = await navLabels(page);
    expect(labels.indexOf("Milestones"), `nav order: ${labels.join(", ")}`).toBe(labels.indexOf("Standards") + 1);

    // And it held on the server.
    await expect(listMilestones(memexId)).resolves.toEqual([]);
  });

  // ── 2. Create a milestone: owner, assignee, new tag, no target ───────────────
  let msHandle = "";
  await test.step("2. create a milestone; its page opens in Plan", async () => {
    await nav(page).getByRole("link", { name: "Milestones" }).click();
    await expect(page.getByTestId("milestones-empty"), "the empty Milestones page").toBeVisible({ timeout: PAGE_MS });
    await page.getByTestId("new-milestone-button").click();

    const dialog = page.getByRole("dialog", { name: "New milestone" });
    await expect(dialog).toBeVisible();
    await dialog.getByTestId("new-milestone-name").fill(TITLE);
    // t-28: owner and assignees are chosen with the shared people picker, by search.
    const ownerPicker = dialog.getByTestId("new-milestone-owner");
    await ownerPicker.getByRole("button", { name: "Change" }).click();
    await ownerPicker.getByRole("textbox", { name: "Filter people" }).fill(OWNER_NAME);
    await ownerPicker.getByRole("option", { name: OWNER_NAME, exact: true }).click({ timeout: PAGE_MS });
    await expect(ownerPicker).toContainText(OWNER_NAME);
    const assigneePicker = dialog.getByTestId("new-milestone-assignees");
    await assigneePicker.getByRole("button", { name: "+ Assign" }).click();
    await assigneePicker.getByRole("textbox", { name: "Filter people" }).fill(ASSIGNEE_NAME);
    await assigneePicker.getByRole("option", { name: ASSIGNEE_NAME, exact: true }).click({ timeout: PAGE_MS });
    await expect(assigneePicker.getByRole("button", { name: `Remove ${ASSIGNEE_NAME}` })).toBeVisible();
    // t-28: the tag defaults to a slug of the Name (TITLE slugs to TAG_VALUE), shown as its pill.
    const tagField = dialog.getByTestId("new-milestone-tag-field");
    await expect(tagField.getByTestId("tag-chip")).toHaveAttribute("title", TAG_TEXT);
    await expect(tagField).toContainText("will be created");
    await expect(dialog.getByTestId("new-milestone-target")).toHaveValue("");

    const created = saved(page, "POST", `/${ns}/${mx}/milestones`);
    await dialog.getByRole("button", { name: "Create milestone" }).click();
    expect((await created).ok(), "the milestone was created").toBe(true);

    await expect(page).toHaveURL(/\/milestones\/ms-\d+$/, { timeout: PAGE_MS });
    msHandle = new URL(page.url()).pathname.split("/").pop() ?? "";
    await expect(page.getByTestId("milestone-page")).toBeVisible({ timeout: PAGE_MS });
    await expect(page.getByTestId("milestone-handle")).toHaveText(msHandle);
    await expect(page.getByRole("heading", { name: TITLE })).toBeVisible();
    await expect(page.getByTestId("milestone-stage-bar").locator('[aria-current="step"]').getByTestId("milestone-stage-name")).toHaveText("Plan");
    await expect(page.getByTestId("milestone-plan-view")).toBeVisible();
    await expect(page.getByTestId("milestone-header-tag").getByTestId("tag-chip")).toHaveAttribute("title", TAG_TEXT);
    await expect(page.getByTestId("milestone-header-owner")).toContainText(OWNER_NAME);
    await expect(page.getByTestId("milestone-header-assignees")).toContainText(ASSIGNEE_NAME);

    const m = await readMilestone(memexId, msHandle);
    expect(m.title).toBe(TITLE);
    expect(m.stage).toBe("plan");
    expect(m.owner?.userId).toBe(owner.userId);
    expect(m.assignees.map((p) => p.userId)).toEqual([assignee.userId]);
    expect(m.tag).toMatchObject({ scope: "milestone", value: TAG_VALUE });
    expect(m.targetDate).toBeNull();
    await expect(page.getByTestId("milestone-header-target")).toContainText(m.targetLabel);
  });

  // ── 3. Problem space from its chip, a reference link, a milestone AC ─────────
  const sectionText = "Field teams lose track of lantern stock between depots.";
  const reference = { label: "Depot survey notes", url: "https://example.com/lantern/depot-survey" };
  const acStatement = "A depot lead can see every lantern's last known depot in one place.";
  await test.step("3. add Problem space, a reference and a milestone AC", async () => {
    const chips = page.getByTestId("milestone-section-chips");
    await chips.getByRole("button", { name: "Problem space", exact: true }).click();
    const form = page.getByRole("form", { name: "New section: Problem space" });
    await form.getByLabel("Content").fill(sectionText);
    const sectionSaved = saved(page, "POST", `/milestones/${msHandle}/sections`);
    await form.getByRole("button", { name: "Add section" }).click();
    expect((await sectionSaved).ok(), "the section was written").toBe(true);
    const need = page.getByTestId("milestone-need-sections");
    await expect(need.getByTestId("section-card")).toHaveCount(1, { timeout: WRITE_MS });
    await expect(need.getByTestId("section-card")).toContainText("Problem space");
    await expect(need.getByTestId("section-card")).toContainText(sectionText);
    // The chip is used now, so it is no longer offered.
    await expect(chips.getByRole("button", { name: "Problem space", exact: true })).toHaveCount(0);

    await page.getByRole("button", { name: "+ Add a reference: a Claude artifact, a Markdown file, a doc or a link" }).click();
    // t-33: one inline row, paste-first; the kind and the label are pre-filled from the link.
    const refRow = page.getByTestId("milestone-reference-new");
    await refRow.getByLabel("Link", { exact: true }).fill(reference.url);
    await expect(refRow.getByRole("button", { name: "Kind: link, change" })).toBeVisible();
    await expect(refRow.getByLabel("Label", { exact: true })).toHaveValue("depot-survey");
    await refRow.getByLabel("Label", { exact: true }).fill(reference.label);
    const refSaved = saved(page, "PATCH", `/milestones/${msHandle}`);
    await refRow.getByLabel("Label", { exact: true }).press("Enter");
    expect((await refSaved).ok(), "the reference was written").toBe(true);
    await expect(refRow).toBeHidden({ timeout: WRITE_MS });
    const refLink = page.getByTestId("milestone-reference").getByRole("link", { name: reference.label });
    await expect(refLink).toHaveAttribute("href", reference.url);
    await expect(refLink).toHaveAttribute("rel", "noopener noreferrer");

    await page.getByRole("button", { name: "+ Add milestone AC" }).click();
    await page.getByLabel("New milestone AC").fill(acStatement);
    const acSaved = saved(page, "POST", `/milestones/${msHandle}/acs`);
    await page.getByRole("button", { name: "Add AC", exact: true }).click();
    expect((await acSaved).ok(), "the AC was written").toBe(true);
    const ac = page.getByTestId("milestone-ac");
    await expect(ac).toHaveCount(1, { timeout: WRITE_MS });
    await expect(ac).toContainText("ac-1");
    await expect(ac).toContainText(acStatement);

    const m = await readMilestone(memexId, msHandle);
    expect(m.sections.map((s) => [s.title, s.sectionType, s.content])).toEqual([
      ["Problem space", "problem", sectionText],
    ]);
    expect(m.references).toEqual([expect.objectContaining({ kind: "link", ...reference })]);
    expect(m.acs.map((a) => [a.handle, a.statement])).toEqual([["ac-1", acStatement]]);
  });

  // ── 4. Search and Add existing Specs: tagged, placed after the last one ──────
  await test.step("4. search and Add existing Specs; each joins after the milestone's last Spec", async () => {
    // The export joins first: with no Spec in the milestone yet it keeps its place.
    await addSpecViaSearch(page, msHandle, QUERY.export, exportSpec.handle);
    // The intake form sits ABOVE the export on the board; joining puts it directly after.
    await addSpecViaSearch(page, msHandle, QUERY.intake, intake.handle);

    // Both carry the tag: the milestone's members are the Specs carrying it.
    const m = await readMilestone(memexId, msHandle);
    expect(m.specs.map((s) => s.handle)).toEqual([exportSpec.handle, intake.handle]);

    const board = await boardTitles(memexId);
    expect(board.indexOf(SPEC.intake), `board order: ${board.join(", ")}`).toBe(board.indexOf(SPEC.export) + 1);
    // Nothing in Build yet, so no warning.
    await expect(page.getByTestId("milestone-plan-warning")).toHaveCount(0);
  });

  // ── 5. A Spec already in Build shows the "still in Plan" warning ─────────────
  await test.step("5. a Spec already in Build shows the Plan warning", async () => {
    await addSpecViaSearch(page, msHandle, QUERY.alerts, alerts.handle);
    await expect(
      page.locator('[data-testid="milestone-spec-group"][data-phase="build"]').getByTestId("milestone-spec"),
    ).toHaveText([new RegExp(SPEC.alerts)]);

    const m = await readMilestone(memexId, msHandle);
    expect(m.planWarning?.count).toBe(1);
    expect(m.planWarning?.text).toContain("while this milestone is in Plan");
    await expect(page.getByTestId("milestone-plan-warning")).toHaveText(m.planWarning?.text ?? "missing");

    // It joined directly after the milestone's last Spec too.
    const board = await boardTitles(memexId);
    expect(board.indexOf(SPEC.alerts), `board order: ${board.join(", ")}`).toBe(board.indexOf(SPEC.intake) + 1);
  });

  // ── 6. Copy the prompt for a coding agent ────────────────────────────────────
  await test.step("6. the coding-agent prompt holds the milestone's ref and tag", async () => {
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    const fullRef = `${ns}/${mx}/milestones/${msHandle}`;
    expect((await readMilestone(memexId, msHandle)).ref).toBe(fullRef);

    await page
      .getByTestId("milestone-agent-handoff")
      .getByRole("button", { name: "Copy prompt: find and draft the Specs with a coding agent" })
      .click();
    const dialog = page.getByRole("dialog", { name: "Prompt to find and draft the Specs" });
    await expect(dialog).toBeVisible();
    const prompt = dialog.locator("pre");
    await expect(prompt).toContainText(`Milestone: ${fullRef}`);
    await expect(prompt).toContainText(`Its tag: ${TAG_TEXT}`);
    await expect(prompt).toContainText(`Memex (${ns}/${mx})`);

    await dialog.getByRole("button", { name: "Copy prompt" }).click();
    await expect(dialog.getByTestId("copy-confirmation")).toBeVisible();
    const clip = await page.evaluate(() => navigator.clipboard.readText());
    expect(clip).toContain(fullRef);
    expect(clip).toContain(TAG_TEXT);
    await dialog.getByRole("button", { name: "Close" }).last().click();
    await expect(dialog).toBeHidden();
  });

  // ── 7. Start: disabled without a target; set one; Start ──────────────────────
  const targetDate = gmtDatePlus(45);
  await test.step("7. Start needs a target; set one, Start, and the page is In progress", async () => {
    const startBox = page.getByTestId("milestone-start-box");
    const start = startBox.getByRole("button", { name: "Start milestone" });
    await expect(start).toBeDisabled();
    await expect(startBox.getByTestId("milestone-start-blocker")).toHaveText(["Set a target date"]);
    expect((await readMilestone(memexId, msHandle)).startBlockers).toEqual(["Set a target date"]);
    await expect(startBox).toContainText("Records the plan as it stands. Nothing is built or run.");

    await page.getByRole("button", { name: "Set target date" }).click();
    const targetDialog = page.getByRole("dialog", { name: "Target date" });
    await targetDialog.getByTestId("milestone-target-input").fill(targetDate);
    const targetSaved = saved(page, "PATCH", `/milestones/${msHandle}`);
    await targetDialog.getByRole("button", { name: "Save" }).click();
    expect((await targetSaved).ok(), "the target was written").toBe(true);
    await expect(targetDialog).toBeHidden({ timeout: WRITE_MS });

    const ready = await readMilestone(memexId, msHandle);
    expect(ready.targetDate).toBe(targetDate);
    expect(ready.startBlockers).toEqual([]);
    expect(ready.facts.target.daysToTarget).toBe(45);
    await expect(page.getByTestId("milestone-header-target")).toContainText(ready.targetLabel);
    await expect(startBox.getByTestId("milestone-start-blocker")).toHaveCount(0);
    // t-30: a bold lead (the server's status text) and the sentence after it.
    await expect(startBox.getByTestId("milestone-start-ready")).toHaveText(
      `${ready.statusText}. ${["3 Specs to deliver", ready.targetLabel, ready.facts.target.daysText].join(" · ")}`,
    );
    await expect(start).toBeEnabled();

    const started = saved(page, "POST", `/milestones/${msHandle}/start`);
    await start.click();
    expect((await started).ok(), "Start succeeded").toBe(true);

    await expect(page.getByTestId("milestone-progress-view")).toBeVisible({ timeout: WRITE_MS });
    await expect(page.getByTestId("milestone-stage-bar").locator('[aria-current="step"]').getByTestId("milestone-stage-name")).toHaveText("In progress");
    await expect(page.getByTestId("milestone-plan-view")).toHaveCount(0);

    const m = await readMilestone(memexId, msHandle);
    expect(m.stage).toBe("in_progress");
    expect(m.originalPlan?.text).toMatch(/^Original plan · recorded .+, when the milestone started · 3 Specs · 1 AC · target /);
    await expect(page.getByTestId("milestone-original-plan")).toHaveText(m.originalPlan?.text ?? "missing");
    await expect(page.getByTestId("milestone-header-status")).toHaveText(m.statusText);
    expect(m.statusText).toBe("45 days to target");

    const facts = page.getByTestId("milestone-facts");
    const value = (id: string) => facts.getByTestId(id).getByTestId("milestone-fact-value");
    const detail = (id: string) => facts.getByTestId(id).getByTestId("milestone-fact-detail");
    expect(m.facts.specsDone.text).toBe("0/3");
    await expect(value("milestone-fact-specs")).toHaveText(m.facts.specsDone.text);
    await expect(detail("milestone-fact-specs")).toHaveText(m.facts.specsDone.breakdown);
    await expect(facts.getByRole("img", { name: /^Specs done 0\/3/ })).toBeVisible();
    await expect(value("milestone-fact-acs")).toHaveText(m.facts.acsAccepted.text);
    expect(m.facts.scope?.text).toBe("Same as the original plan");
    await expect(value("milestone-fact-scope")).toHaveText("3 Specs");
    await expect(detail("milestone-fact-scope")).toHaveText(m.facts.scope?.text ?? "missing");
    await expect(value("milestone-fact-target")).toHaveText(m.facts.target.daysText ?? "missing");
    await expect(detail("milestone-fact-target")).toHaveText(m.facts.target.label);
  });

  // ── 8. Reorder in Order of work; the filtered board shows the same order ─────
  await test.step("8. a drag in Order of work, then Open on board shows the same order", async () => {
    await expect
      .poll(() => shownWorkOrder(page), { timeout: PAGE_MS, message: "Order of work before the drag" })
      .toEqual([exportSpec.handle, intake.handle, alerts.handle]);

    const ordered = saved(page, "POST", `/milestones/${msHandle}/order`);
    await dragOrderRowAbove(page, orderRow(page, intake.handle), orderRow(page, exportSpec.handle));
    expect((await ordered).ok(), "the order write succeeded").toBe(true);

    const afterDrag = [intake.handle, exportSpec.handle, alerts.handle];
    await expect
      .poll(() => shownWorkOrder(page), { timeout: WRITE_MS, message: "Order of work after the drag" })
      .toEqual(afterDrag);
    await expect(page.getByTestId("milestone-order-error")).toHaveCount(0);
    expect((await readMilestone(memexId, msHandle)).specs.map((s) => s.handle)).toEqual(afterDrag);
    // The milestone's Specs hold the same order on the board itself.
    const board = await boardTitles(memexId);
    expect(board.filter((t) => t !== SPEC.wren)).toEqual([SPEC.intake, SPEC.export, SPEC.alerts]);

    await page.getByTestId("milestone-open-on-board").click();
    await expect(page).toHaveURL(
      new RegExp(`/${ns}/${mx}/specs\\?tags=${encodeURIComponent(TAG_TEXT)}$`),
      { timeout: PAGE_MS },
    );
    await expect(page.getByTestId("kanban-board"), "the filtered board").toBeVisible({ timeout: PAGE_MS });
    await expect
      .poll(() => columnTitles(page, "draft"), { timeout: PAGE_MS, message: "filtered board, Draft column" })
      .toEqual([SPEC.intake, SPEC.export]);
    await expect
      .poll(() => columnTitles(page, "build"), { timeout: PAGE_MS, message: "filtered board, Build column" })
      .toEqual([SPEC.alerts]);
    // Only the milestone's Specs: the Spec without the tag is filtered out.
    await expect(page.getByTestId("spec-card").filter({ hasText: SPEC.wren })).toHaveCount(0);
  });
});
