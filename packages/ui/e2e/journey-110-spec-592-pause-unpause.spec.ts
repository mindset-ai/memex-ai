import type { Locator, Page } from "@playwright/test";
import { test, expect, tenantPath, emitAcEvents } from "./helpers/index.js";
import { seedOrgTenant, seedSpec, setDocStatus } from "./helpers/retained.js";
import { getMilestone, seedMilestone, setMilestonesEnabled, type MilestoneView } from "./helpers/milestones.js";

// Journey 110 (spec-592 t-11, journey 3) — pausing and unpausing a milestone (std-28;
// Design & UX § Pausing a milestone, dec-3, dec-5, dec-6; prototype story 4).
//
//   1. From the Milestones row's ⋯ menu ("Actions for <title>"), Pause milestone. The
//      dialog offers the milestone's three Specs (one in Build: any phase is offered),
//      all ticked; untick one, give a reason, Pause milestone.
//   2. The row shows the Paused pill with the server's "<date> by <name>: <reason>".
//   3. On the milestone's page: the Paused pill and reason in the title row, and the
//      unticked Spec named under it, "1 Spec isn't paused: spec-N", with Pause them, which
//      opens the pause dialog with exactly that Spec ticked (then Cancel).
//   4. Unpause from the page with a reason; the Specs paused with it are offered, ticked.
//      The pill and the line are gone and Pause milestone is back.
//   5. Scope changes shows both acts, "Paused by …: <reason> · with …" and
//      "Unpaused by …: <reason> · with …".
//
// Every write waits for the server's answer and is re-read through the test surface
// (paused state, each Spec's own pause, the history rows), so an optimistic render alone
// can never pass, and every server-worded string is compared with what the page shows.
// Seeding goes over the env-gated test surface only [per std-28 cl-5]; the tenant is
// per-test (std-37), every name is made up (std-31), navigation is path-based [per std-2].

const AC27 = "mindset-prod/memex-building-itself/specs/spec-592/acs/ac-27";

const T1 =
  "a milestone paused from its row with two of its three Specs, then unpaused from its page, shows the pause, names the unpaused Spec and records both acts";

const ACS_BY_TEST: Record<string, string[]> = { [T1]: [AC27] };

// Hand-rolled as journeys 100 to 107 do: installAcEmission's structural test type does
// not accept the fixture-extended `test` under --strict, and this file type-checks strict.
// Pass and fail both emit; a skipped test emits nothing.
test.afterEach(async ({}, testInfo) => {
  if (testInfo.status === "skipped") return;
  const acRefs = ACS_BY_TEST[testInfo.title] ?? [];
  if (acRefs.length === 0) return;
  await emitAcEvents(
    acRefs,
    testInfo.status === "passed" ? "pass" : "fail",
    `packages/ui/e2e/journey-110-spec-592-pause-unpause.spec.ts::${testInfo.title}`,
    testInfo.duration,
  );
});

test.use({ viewport: { width: 1400, height: 1000 } });
// Five steps, each waiting on real round trips.
test.describe.configure({ timeout: 150_000 });

const FIRST_OPEN_MS = 30_000;
const PAGE_MS = 15_000;
const WRITE_MS = 15_000;

const TITLE = "Harbor relaunch";
const PAUSE_REASON = "Waiting on the depot survey before more work starts.";
const UNPAUSE_REASON = "The depot survey is in; carry on.";

// ── The milestone as the server reads it ────────────────────────────────────

/** The fields of the detail read this journey checks (spec-592 t-1's shapes, ISO dates). */
interface PausedView {
  paused: { at: string; byName: string | null; reason: string | null; text: string; specs: string[] } | null;
  unpausedSpecs: string[];
  specs: Array<MilestoneView["specs"][number] & { pausedAt: string | null }>;
  history: {
    events: Array<{ kind: string; reason: string | null; actorName: string | null; toValue: unknown }>;
  };
}

async function readMilestone(memexId: string, handle: string): Promise<PausedView> {
  const m = await getMilestone(memexId, handle);
  if (!m) throw new Error(`readMilestone: ${handle} not found`);
  return m as unknown as PausedView;
}

/** The Specs the server holds as paused, in handle order. */
const pausedHandles = (m: PausedView): string[] =>
  m.specs.filter((s) => s.pausedAt !== null).map((s) => s.handle).sort();

/** The newest history row of a kind; it must exist. */
function newestOf(m: PausedView, kind: "paused" | "unpaused") {
  const event = m.history.events.find((e) => e.kind === kind);
  if (!event) throw new Error(`no ${kind} row in the milestone's history`);
  return event;
}

// ── Page helpers ────────────────────────────────────────────────────────────

const saved = (page: Page, pathEnd: string) =>
  page.waitForResponse(
    (r) => r.request().method() === "POST" && new URL(r.url()).pathname.endsWith(pathEnd),
    { timeout: WRITE_MS },
  );

const offered = (dialog: Locator, handle: string): Locator =>
  dialog.locator(`[data-testid="milestone-pause-spec"][data-handle="${handle}"]`).getByRole("checkbox");

/** The handles the dialog offers, in its order, and which of them are ticked. */
async function offeredState(dialog: Locator): Promise<Array<[string, boolean]>> {
  return dialog.getByTestId("milestone-pause-spec").evaluateAll((els) =>
    els.map(
      (el) => [el.getAttribute("data-handle") ?? "", (el.querySelector("input") as HTMLInputElement).checked] as [string, boolean],
    ),
  );
}

// ══════════════════════════════════════════════════════════════════════════════

test(T1, async ({ page, resources }) => {
  // ── Seeding: a started milestone with three Specs, one of them in Build ─────
  const tenant = await seedOrgTenant({ slug: resources.slug("j110") });
  const { memexId, namespaceSlug: ns, memexSlug: mx } = tenant;
  await setMilestonesEnabled(memexId, true);
  const intake = await seedSpec({ memexId, title: "Harbor intake form" });
  const exportSpec = await seedSpec({ memexId, title: "Harbor export" });
  const alerts = await seedSpec({ memexId, title: "Harbor alerts" });
  const ms = await seedMilestone({
    memexId,
    title: TITLE,
    tag: { kind: "new", value: "harbor-relaunch" },
    targetDate: "2031-05-20",
    specDocIds: [intake.docId, exportSpec.docId, alerts.docId],
    start: true,
  });
  expect(ms.started, `${TITLE} is In progress`).toBe(true);
  await setDocStatus({ memexId, docId: exportSpec.docId, status: "build" });

  const pausedWith = [intake.handle, exportSpec.handle].sort();
  const before = await readMilestone(memexId, ms.handle);
  expect(before.paused, "not paused before the journey").toBeNull();
  expect(pausedHandles(before)).toEqual([]);

  // ── 1. Pause from the row menu, with two of the three Specs ─────────────────
  await test.step("1. pause from the row's ⋯ menu with two of three Specs and a reason", async () => {
    await page.goto(tenantPath(ns, mx, "/milestones"));
    await expect(page.getByTestId("milestones-list"), "the ranked list").toBeVisible({ timeout: FIRST_OPEN_MS });

    await page.getByRole("button", { name: `Actions for ${TITLE}`, exact: true }).click();
    const menu = page.getByRole("menu", { name: `Actions for ${TITLE}` });
    await menu.getByRole("menuitem", { name: "Pause milestone" }).click();

    const dialog = page.getByRole("dialog", { name: `Pause ${ms.handle}: ${TITLE}?` });
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText("A paused milestone keeps its place in the list and its record. Nothing is lost.");
    // Every member Spec not Done and not paused is offered, in any phase, ticked by default.
    await expect
      .poll(() => offeredState(dialog), { timeout: PAGE_MS, message: "the offered Specs, all ticked" })
      .toEqual(
        expect.arrayContaining([
          [intake.handle, true],
          [exportSpec.handle, true],
          [alerts.handle, true],
        ]),
      );
    await expect(dialog.getByTestId("milestone-pause-spec")).toHaveCount(3);
    await expect(dialog.locator(`[data-testid="milestone-pause-spec"][data-handle="${exportSpec.handle}"]`)).toContainText(
      "Build",
    );

    await offered(dialog, alerts.handle).uncheck();
    await expect(offered(dialog, alerts.handle)).not.toBeChecked();
    await dialog.getByLabel("Reason").fill(PAUSE_REASON);
    await expect(dialog.getByTestId("milestone-pause-reason-count")).toHaveText(`${PAUSE_REASON.length}/280`);

    const paused = saved(page, `/milestones/${ms.handle}/pause`);
    await dialog.getByRole("button", { name: "Pause milestone" }).click();
    const response = await paused;
    expect(response.ok(), "the pause succeeded").toBe(true);
    const sent = response.request().postDataJSON() as { reason: string; specs: string[] };
    expect(sent.reason).toBe(PAUSE_REASON);
    expect([...sent.specs].sort(), "only the ticked Specs are sent").toEqual(pausedWith);
    await expect(dialog).toBeHidden({ timeout: WRITE_MS });
  });

  // ── 2. The row wears the Paused pill with the server's words ────────────────
  let pausedText = "";
  await test.step("2. the row shows the Paused pill and the reason", async () => {
    const m = await readMilestone(memexId, ms.handle);
    expect(m.paused?.reason).toBe(PAUSE_REASON);
    expect([...(m.paused?.specs ?? [])].sort()).toEqual(pausedWith);
    expect(pausedHandles(m), "the two ticked Specs are paused themselves").toEqual(pausedWith);
    expect(m.unpausedSpecs).toEqual([alerts.handle]);
    pausedText = m.paused?.text ?? "";
    expect(pausedText).toMatch(new RegExp(`^Paused .+ by .+: ${PAUSE_REASON.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`));

    const row = page.locator(`[data-testid="milestone-row"][data-handle="${ms.handle}"]`);
    await expect(row.getByTestId("milestone-row-paused")).toHaveText("Paused", { timeout: WRITE_MS });
    await expect(row.getByTestId("milestone-row-paused-text")).toHaveText(pausedText.replace(/^Paused\s+/, ""));
    // A paused milestone keeps its place and its stage.
    await expect(row.getByTestId("milestone-row-rank")).toHaveText("1");
    await expect(row.getByTestId("milestone-row-stage")).toHaveText("In progress");
  });

  // ── 3. The page: Paused pill, reason, and the unpaused Spec with Pause them ──
  await test.step("3. the page shows the pause and names the Spec not paused, with Pause them", async () => {
    await page
      .locator(`[data-testid="milestone-row"][data-handle="${ms.handle}"]`)
      .getByRole("link", { name: TITLE })
      .click();
    await expect(page).toHaveURL(new RegExp(`/${ns}/${mx}/milestones/${ms.handle}$`), { timeout: PAGE_MS });
    await expect(page.getByTestId("milestone-page")).toBeVisible({ timeout: PAGE_MS });

    const titleRow = page.getByTestId("milestone-header-title-row");
    await expect(titleRow.getByTestId("milestone-header-paused")).toHaveText("Paused");
    await expect(titleRow.getByTestId("milestone-header-paused-text")).toHaveText(pausedText.replace(/^Paused\s+/, ""));
    await expect(page.getByTestId("milestone-pause-button")).toHaveCount(0);

    const unpausedLine = page.getByTestId("milestone-header-unpaused");
    await expect(unpausedLine).toContainText(`1 Spec isn't paused: ${alerts.handle}`);
    await unpausedLine.getByRole("button", { name: "Pause them" }).click();
    const dialog = page.getByRole("dialog", { name: `Pause ${ms.handle}: ${TITLE}?` });
    await expect(dialog).toBeVisible();
    // Only the Spec not yet paused is offered, ticked.
    await expect
      .poll(() => offeredState(dialog), { timeout: PAGE_MS, message: "Pause them offers the unpaused Spec" })
      .toEqual([[alerts.handle, true]]);
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).toBeHidden();
    // Cancel wrote nothing.
    expect(pausedHandles(await readMilestone(memexId, ms.handle))).toEqual(pausedWith);
  });

  // ── 4. Unpause from the page, with a reason ─────────────────────────────────
  await test.step("4. unpause from the page with a reason; the Specs paused with it are unpaused too", async () => {
    await page.getByTestId("milestone-unpause-button").click();
    const dialog = page.getByRole("dialog", { name: `Unpause ${ms.handle}: ${TITLE}?` });
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText("Also unpause the Specs paused with it");
    await expect
      .poll(async () => (await offeredState(dialog)).sort(), { timeout: PAGE_MS, message: "the Specs paused with it" })
      .toEqual(pausedWith.map((h) => [h, true]));
    await dialog.getByLabel("Reason").fill(UNPAUSE_REASON);

    const unpaused = saved(page, `/milestones/${ms.handle}/unpause`);
    await dialog.getByRole("button", { name: "Unpause milestone" }).click();
    const response = await unpaused;
    expect(response.ok(), "the unpause succeeded").toBe(true);
    await expect(dialog).toBeHidden({ timeout: WRITE_MS });

    const m = await readMilestone(memexId, ms.handle);
    expect(m.paused).toBeNull();
    expect(pausedHandles(m), "no Spec is still paused").toEqual([]);

    await expect(page.getByTestId("milestone-header-paused")).toHaveCount(0, { timeout: WRITE_MS });
    await expect(page.getByTestId("milestone-header-unpaused")).toHaveCount(0);
    await expect(page.getByTestId("milestone-pause-button")).toBeVisible();
    await expect(page.getByTestId("milestone-unpause-button")).toHaveCount(0);
  });

  // ── 5. Scope changes records both acts ──────────────────────────────────────
  await test.step("5. Scope changes shows the pause and the unpause", async () => {
    const m = await readMilestone(memexId, ms.handle);
    const pausedRow = newestOf(m, "paused");
    const unpausedRow = newestOf(m, "unpaused");
    expect(pausedRow.reason).toBe(PAUSE_REASON);
    expect(unpausedRow.reason).toBe(UNPAUSE_REASON);
    expect(pausedRow.actorName, "the pause names who acted").toBeTruthy();
    const withSpecs = (row: { toValue: unknown }) => {
      const specs = (row.toValue as { specs?: string[] } | null)?.specs ?? [];
      expect([...specs].sort()).toEqual(pausedWith);
      return specs.join(", ");
    };

    const changes = page.getByTestId("milestone-scope-changes");
    await expect(changes.locator('[data-kind="paused"]').getByTestId("milestone-scope-change-what")).toHaveText(
      `Paused by ${pausedRow.actorName}: ${PAUSE_REASON} · with ${withSpecs(pausedRow)}`,
      { timeout: WRITE_MS },
    );
    await expect(changes.locator('[data-kind="unpaused"]').getByTestId("milestone-scope-change-what")).toHaveText(
      `Unpaused by ${unpausedRow.actorName}: ${UNPAUSE_REASON} · with ${withSpecs(unpausedRow)}`,
    );
    // Newest first: the unpause sits above the pause.
    await expect(changes.getByTestId("milestone-scope-change").first()).toHaveAttribute("data-kind", "unpaused");
  });
});
