import type { Locator, Page } from "@playwright/test";
import { test, expect, tenantPath, emitAcEvents } from "./helpers/index.js";
import { seedOrgTenant, seedSpec, setDocStatus } from "./helpers/retained.js";
import { seedMilestone, setMilestonesEnabled } from "./helpers/milestones.js";

// Journey 108 (spec-592 t-11, journey 1) — the burn-up on an In progress milestone
// (std-28; Design & UX § Burn-up, dec-1, dec-4; prototype story 1).
//
//   1. A started milestone of four Specs: one moved to Verify after Start (a recorded
//      spec_phase_changed row) and one taken out with a reason (a scope drop).
//   2. The milestone's page shows the burn-up: the three series (Specs in scope, Reached
//      Verify, Done), the legend in that order, the "Original plan: 4 Specs" mark, the
//      Target line and the "−1" scope drop on its day with the Spec and its reason. The
//      chart's counts and summary are exactly the server's burn-up, read back through the
//      test surface (readBurnup, the one function the page's route calls).
//   3. Move another member Spec to Verify through the test surface: Reached Verify rises
//      on the open page, without a reload (the page re-reads on the bus, std-8).
//
// A journey has no clock to move, so the milestone starts today and the burn-up has one
// day: the series are the Start day's single points, as Design & UX's "Start day" rule
// says. The series are asserted from the server's points: one point each on one day, a
// line each on more (a run that crosses GMT midnight), so the check is never weakened.
// Multi-day lines are covered by BurnupChart's component tests; no back-dating seam, by choice.
//
// Seeding goes over the env-gated test surface only [per std-28 cl-5]; the tenant is
// per-test (std-37), every name is made up (std-31), navigation is path-based [per std-2].

const AC27 = "mindset-prod/memex-building-itself/specs/spec-592/acs/ac-27";

const T1 =
  "an In progress milestone's burn-up shows its three series, legend, original plan, target and scope drop, and Reached Verify rises when a Spec moves to Verify";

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
    `packages/ui/e2e/journey-108-spec-592-burnup.spec.ts::${testInfo.title}`,
    testInfo.duration,
  );
});

test.use({ viewport: { width: 1400, height: 1000 } });
test.describe.configure({ timeout: 120_000 });

const FIRST_OPEN_MS = 30_000;
const LIVE_MS = 15_000;

const DROP_REASON = "Moved to the next release by the depot leads.";

// ── The test surface (spec-592 t-11's two routes) ───────────────────────────

const API_URL = process.env.E2E_API_URL ?? `http://localhost:${process.env.E2E_SERVER_PORT ?? 8090}`;

async function testSurface<T>(method: "GET" | "POST", path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${API_URL}/api/__test__${path}`, {
    method,
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) throw new Error(`__test__ ${method} ${path} failed (${res.status}): ${await res.text()}`);
  return (await res.json()) as T;
}

/** The fields of readBurnup's answer this journey checks (ui/src/api/milestoneBurnup.ts). */
interface BurnupView {
  range: { start: string; end: string; today: string };
  originalPlan: { specCount: number };
  target: { date: string | null };
  points: Array<{ date: string; inScope: number; reachedVerify: number; done: number }>;
  current: { inScope: number; reachedVerify: number; done: number };
  drops: Array<{ date: string; count: number; specs: Array<{ handle: string; reason: string | null }> }>;
}

async function readBurnup(memexId: string, handle: string): Promise<BurnupView> {
  const q = `memexId=${encodeURIComponent(memexId)}&handle=${encodeURIComponent(handle)}`;
  return (await testSurface<{ burnup: BurnupView }>("GET", `/milestone-burnup?${q}`)).burnup;
}

/** Take Specs out of a milestone by removing its bound tag (a scope drop). */
async function untagFromMilestone(memexId: string, handle: string, specDocIds: string[], reason: string) {
  return testSurface<{ removed: number; specHandles: string[] }>("POST", "/untag-specs-from-milestone", {
    memexId,
    handle,
    specDocIds,
    reason,
  });
}

/** A `YYYY-MM-DD` calendar date `days` after today in GMT (targets are GMT dates, spec-590 dec-6). */
function gmtDatePlus(days: number): string {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + days)).toISOString().slice(0, 10);
}

/** The chart's summary words for a burn-up (burnupText.ts's burnupSummary, from the server's counts). */
function summaryPattern(b: BurnupView): RegExp {
  const specs = b.current.inScope === 1 ? "Spec" : "Specs";
  return new RegExp(
    `^${b.current.inScope} ${specs} in scope, ${b.current.reachedVerify} reached Verify, ${b.current.done} Done, target \\d{1,2} \\w{3}( \\d{4})?$`,
  );
}

// ── Page helpers ────────────────────────────────────────────────────────────

const SERIES = ["scope", "verify", "done"] as const;

/** One mark per series: the Start day's point on a one-day burn-up, its line on more days. */
async function expectSeries(chart: Locator, b: BurnupView): Promise<void> {
  const testId = b.points.length === 1 ? "milestone-burnup-point" : "milestone-burnup-line";
  const other = b.points.length === 1 ? "milestone-burnup-line" : "milestone-burnup-point";
  for (const series of SERIES) {
    await expect(chart.locator(`[data-testid="${testId}"][data-series="${series}"]`), `${series} series`).toHaveCount(1);
  }
  await expect(chart.getByTestId(other)).toHaveCount(0);
}

/** The chart's counts as data attributes, which BurnupChart takes from the burn-up's `current`. */
async function expectCounts(chart: Locator, b: BurnupView): Promise<void> {
  await expect(chart).toHaveAttribute("data-in-scope", String(b.current.inScope), { timeout: LIVE_MS });
  await expect(chart).toHaveAttribute("data-reached-verify", String(b.current.reachedVerify), { timeout: LIVE_MS });
  await expect(chart).toHaveAttribute("data-done", String(b.current.done), { timeout: LIVE_MS });
  await expect(chart).toHaveAttribute("aria-label", summaryPattern(b));
}

async function openMilestone(page: Page, ns: string, mx: string, handle: string): Promise<Locator> {
  await page.goto(tenantPath(ns, mx, `/milestones/${handle}`));
  await expect(page.getByTestId("milestone-page")).toBeVisible({ timeout: FIRST_OPEN_MS });
  const section = page.getByTestId("milestone-burnup");
  await expect(section.getByRole("heading", { name: "Burn-up" })).toBeVisible();
  const chart = section.getByTestId("milestone-burnup-chart");
  await expect(chart, "the chart, not its loading, error or empty state").toBeVisible({ timeout: LIVE_MS });
  return chart;
}

// ══════════════════════════════════════════════════════════════════════════════

test(T1, async ({ page, resources }) => {
  // ── 1. A started milestone with a phase change and a scope drop ─────────────
  const tenant = await seedOrgTenant({ slug: resources.slug("j108") });
  const { memexId, namespaceSlug: ns, memexSlug: mx } = tenant;
  await setMilestonesEnabled(memexId, true);
  const intake = await seedSpec({ memexId, title: "Lantern intake form" });
  const exportSpec = await seedSpec({ memexId, title: "Lantern export" });
  const alerts = await seedSpec({ memexId, title: "Lantern alerts" });
  const digest = await seedSpec({ memexId, title: "Lantern digest" });
  const ms = await seedMilestone({
    memexId,
    title: "Lantern rollout",
    tag: { kind: "new", value: "lantern-rollout" },
    targetDate: gmtDatePlus(30),
    specDocIds: [intake.docId, exportSpec.docId, alerts.docId, digest.docId],
    start: true,
  });
  expect(ms.started, "Lantern rollout is In progress").toBe(true);
  // After Start, so the phase change is recorded in the milestone's history (t-2).
  await setDocStatus({ memexId, docId: alerts.docId, status: "verify" });
  const dropped = await untagFromMilestone(memexId, ms.handle, [digest.docId], DROP_REASON);
  expect(dropped.removed).toBe(1);
  expect(dropped.specHandles).not.toContain(digest.handle);

  const before = await readBurnup(memexId, ms.handle);
  expect(before.originalPlan.specCount, "the plan recorded at Start").toBe(4);
  expect(before.current, "after the drop and the move to Verify").toEqual({ inScope: 3, reachedVerify: 1, done: 0 });
  expect(before.drops).toEqual([
    expect.objectContaining({ date: before.range.today, count: 1, specs: [expect.objectContaining({ handle: digest.handle, reason: DROP_REASON })] }),
  ]);

  // ── 2. The page's burn-up shows the server's burn-up ────────────────────────
  const chart = await openMilestone(page, ns, mx, ms.handle);
  await expectCounts(chart, before);
  await expectSeries(chart, before);
  await expect(page.getByTestId("milestone-burnup-legend-item")).toHaveText(["Specs in scope", "Reached Verify", "Done"]);
  await expect
    .poll(() =>
      page.getByTestId("milestone-burnup-legend-item").evaluateAll((els) => els.map((el) => el.getAttribute("data-series"))),
    )
    .toEqual([...SERIES]);
  await expect(chart.getByTestId("milestone-burnup-original-plan")).toHaveText("Original plan: 4 Specs");
  await expect(chart.getByTestId("milestone-burnup-target")).toHaveText("Target");
  const drop = chart.locator(`[data-testid="milestone-burnup-drop"][data-date="${before.range.today}"]`);
  await expect(drop).toHaveCount(1);
  await expect(drop).toContainText("−1");
  await expect(drop).toHaveAttribute("aria-label", new RegExp(`1 Spec left scope\\. ${digest.handle} Lantern digest left · ${DROP_REASON.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`));
  await expect(chart.getByTestId("milestone-burnup-drop")).toHaveCount(1);

  // ── 3. Another Spec reaches Verify: the open page's line rises ──────────────
  await setDocStatus({ memexId, docId: exportSpec.docId, status: "verify" });
  const after = await readBurnup(memexId, ms.handle);
  expect(after.current, "Reached Verify rose by one").toEqual({ inScope: 3, reachedVerify: 2, done: 0 });
  expect(after.points.at(-1)?.reachedVerify).toBe(2);
  await expectCounts(chart, after);
  await expectSeries(chart, after);
  await expect(chart.getByTestId("milestone-burnup-original-plan")).toHaveText("Original plan: 4 Specs");
});
