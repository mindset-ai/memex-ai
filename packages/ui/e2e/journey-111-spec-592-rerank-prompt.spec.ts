import type { Locator, Page } from "@playwright/test";
import { test, expect, tenantPath, emitAcEvents } from "./helpers/index.js";
import { seedOrgTenant, seedSpec } from "./helpers/retained.js";
import { listMilestones, seedMilestone, setMilestonesEnabled } from "./helpers/milestones.js";

// Journey 111 (spec-592 t-11, journey 4) — the re-rank follow-up (std-28; Design & UX
// § The re-rank follow-up, std-23).
//
//   1. Drag the third milestone to the top: the note says only it moved and offers
//      "Copy prompt: reorder the boards to match", with the handover as plain helper text.
//   2. The link opens the "Reorder the boards to match prompt" dialog; the prompt names
//      the Memex, the milestone's canonical ref and the position the server reported.
//   3. Copy prompt shows the "Copied" confirmation, and the clipboard holds the prompt.
//
// The drag is REAL, as in journey 102: Playwright's mouse drives Chromium's native HTML5
// drag-and-drop from the row's drag handle onto the upper half of the first row. The move
// waits for the server's answer and is re-read through the test surface. Seeding goes over
// the env-gated test surface only [per std-28 cl-5]; the tenant is per-test (std-37),
// every name is made up (std-31), navigation is path-based [per std-2].

const AC27 = "mindset-prod/memex-building-itself/specs/spec-592/acs/ac-27";

const T1 =
  "after a drag to the top, the re-rank note offers the reorder-the-boards prompt, and copying it shows the confirmation";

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
    `packages/ui/e2e/journey-111-spec-592-rerank-prompt.spec.ts::${testInfo.title}`,
    testInfo.duration,
  );
});

test.use({ viewport: { width: 1400, height: 900 } });
test.describe.configure({ timeout: 90_000 });

const FIRST_OPEN_MS = 30_000;
const WRITE_MS = 15_000;

const COPY_LINK = "Copy prompt: reorder the boards to match";
const HANDOVER = "Paste it into a coding agent connected to Memex.";

const row = (page: Page, handle: string): Locator =>
  page.locator(`[data-testid="milestone-row"][data-handle="${handle}"]`);

async function shownOrder(page: Page): Promise<string[]> {
  return page.getByTestId("milestone-row").evaluateAll((els) => els.map((el) => el.getAttribute("data-handle") ?? ""));
}

/** Drag `source` (a row) by its handle onto the upper half of `target` (journey 102's dragRowAbove). */
async function dragRowAbove(page: Page, source: Locator, target: Locator): Promise<void> {
  const handle = source.getByTestId("milestone-drag-handle");
  await handle.scrollIntoViewIfNeeded();
  const from = await handle.boundingBox();
  const to = await target.boundingBox();
  if (!from || !to) throw new Error("dragRowAbove: a row or its drag handle is not rendered");
  const sx = from.x + from.width / 2;
  const sy = from.y + from.height / 2;
  const tx = to.x + to.width / 2;
  const ty = to.y + to.height * 0.25;
  await page.mouse.move(sx, sy);
  await page.mouse.down();
  // A small first hop starts the native drag; the stepped move fires dragover on the way.
  await page.mouse.move(sx + 8, sy + 8, { steps: 4 });
  await page.mouse.move(tx, ty, { steps: 20 });
  await page.mouse.move(tx, ty + 1, { steps: 2 });
  await page.mouse.up();
}

// ══════════════════════════════════════════════════════════════════════════════

test(T1, async ({ page, resources }) => {
  const tenant = await seedOrgTenant({ slug: resources.slug("j111") });
  const { memexId, namespaceSlug: ns, memexSlug: mx } = tenant;
  await setMilestonesEnabled(memexId, true);
  const spec = async (title: string) => (await seedSpec({ memexId, title })).docId;
  const orchard = await seedMilestone({
    memexId,
    title: "Orchard pilot",
    tag: { kind: "new", value: "orchard-pilot" },
    specDocIds: [await spec("Orchard intake form")],
  });
  const beacon = await seedMilestone({ memexId, title: "Beacon review", tag: { kind: "new", value: "beacon-review" } });
  const kestrel = await seedMilestone({
    memexId,
    title: "Kestrel rollout",
    tag: { kind: "new", value: "kestrel-rollout" },
    specDocIds: [await spec("Kestrel alerts")],
  });
  const milestoneRef = `${ns}/${mx}/milestones/${kestrel.handle}`;
  expect(kestrel.ref).toBe(milestoneRef);

  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto(tenantPath(ns, mx, "/milestones"));
  await expect(page.getByTestId("milestones-list"), "the ranked list").toBeVisible({ timeout: FIRST_OPEN_MS });
  await expect.poll(() => shownOrder(page)).toEqual([orchard.handle, beacon.handle, kestrel.handle]);
  // No re-rank yet, so no note.
  await expect(page.getByTestId("milestones-rerank-note")).toHaveCount(0);

  // ── 1. Drag to the top: the note, with its Prompt Button ────────────────────
  const ranked = page.waitForResponse(
    (r) => r.request().method() === "POST" && new URL(r.url()).pathname.endsWith(`/milestones/${kestrel.handle}/rank`),
    { timeout: WRITE_MS },
  );
  await dragRowAbove(page, row(page, kestrel.handle), row(page, orchard.handle));
  expect((await ranked).ok(), "the rank write succeeded").toBe(true);
  const afterDrag = [kestrel.handle, orchard.handle, beacon.handle];
  await expect.poll(() => shownOrder(page), { timeout: WRITE_MS }).toEqual(afterDrag);
  const stored = await listMilestones(memexId);
  expect(stored.map((m) => m.handle)).toEqual(afterDrag);
  const position = stored[0]!.position;
  expect(position).toBe(1);

  const note = page.getByTestId("milestones-rerank-note");
  await expect(note).toContainText(`Only ${kestrel.handle} moved. Its Specs keep their places on the boards.`);
  const copyLink = note.getByRole("button", { name: `${COPY_LINK}. ${HANDOVER}` });
  await expect(copyLink).toBeVisible();
  await expect(copyLink).toContainText(COPY_LINK);
  await expect(note.getByTestId("milestones-rerank-helper")).toHaveText(HANDOVER);

  // ── 2. The prompt dialog, with the milestone's ref and position ─────────────
  await copyLink.click();
  const dialog = page.getByRole("dialog", { name: "Reorder the boards to match prompt" });
  await expect(dialog).toBeVisible();
  const prompt = dialog.locator("pre");
  await expect(prompt).toContainText(`You are working in Memex (${ns}/${mx})`);
  await expect(prompt).toContainText(`The milestone ${milestoneRef} has just moved to priority ${position}`);
  await expect(prompt).toContainText("Do not change any milestone's rank");

  // ── 3. Copy: the confirmation, and the clipboard holds the prompt ───────────
  await dialog.getByRole("button", { name: "Copy prompt" }).click();
  await expect(dialog.getByTestId("copy-confirmation")).toBeVisible();
  const clip = await page.evaluate(() => navigator.clipboard.readText());
  expect(clip).toContain(`The milestone ${milestoneRef} has just moved to priority ${position}`);
  expect(clip).toContain(`list({ of: 'milestones', memex: '${ns}/${mx}' })`);
  await dialog.getByRole("button", { name: "Close" }).last().click();
  await expect(dialog).toBeHidden();
  // The note stays until it is dismissed.
  await expect(note).toBeVisible();
  await note.getByRole("button", { name: "Dismiss" }).click();
  await expect(note).toHaveCount(0);
});
