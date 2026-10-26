import type { Page } from "@playwright/test";
import { test, expect, tenantPath, emitAcEvents } from "./helpers/index.js";
import { seedOrgTenant } from "./helpers/retained.js";
import { getMilestone, seedMilestone, setMilestonesEnabled } from "./helpers/milestones.js";

// Journey 116 (spec-603 t-4 / t-6; dec-1, spec-590 issue-13) — two people edit the same
// milestone's references at once, and neither change is lost (std-28).
//
// Browser B is cut off from the live stream, so it never hears of A's change: that is the
// window the bug lived in (a page whose list lags another writer's). Then:
//   1. A adds reference R1.
//   2. B, still showing only R0, removes R0. Its write carries the revision it read, so the
//      server refuses it (409); B re-reads the milestone and re-applies only its own
//      removal to the fresh list.
//   3. Both changes stand: R1 is kept, R0 is gone — on B's page and on the server.
//
// Seeding goes over the env-gated test surface only [per std-28 cl-5]. The tenant is
// per-test (std-37); every name is made up (std-31). Navigation is path-based [per std-2].

const AC3 = "mindset-prod/memex-building-itself/specs/spec-603/acs/ac-3";
const AC7 = "mindset-prod/memex-building-itself/specs/spec-603/acs/ac-7";

const T1 = "two people edit a milestone's references at once: the later writer re-applies its own edit and the earlier one's add is kept";

const ACS_BY_TEST: Record<string, string[]> = { [T1]: [AC3, AC7] };

test.afterEach(async ({}, testInfo) => {
  if (testInfo.status === "skipped") return;
  const acRefs = ACS_BY_TEST[testInfo.title] ?? [];
  if (acRefs.length === 0) return;
  await emitAcEvents(
    acRefs,
    testInfo.status === "passed" ? "pass" : "fail",
    `packages/ui/e2e/journey-116-spec-603-milestone-concurrent-edits.spec.ts::${testInfo.title}`,
    testInfo.duration,
  );
});

test.use({ viewport: { width: 1600, height: 1000 } });
test.describe.configure({ timeout: 180_000 });

const FIRST_OPEN_MS = 30_000;
const WRITE_MS = 15_000;

const PATCH_OF = (handle: string) => (r: { request(): { method(): string }; url(): string }) =>
  r.request().method() === "PATCH" && new URL(r.url()).pathname.endsWith(`/milestones/${handle}`);

async function openMilestone(page: Page, path: string, label: string): Promise<void> {
  await page.goto(path);
  await expect(page.getByTestId("milestone-references"), "the page opens").toContainText(label, {
    timeout: FIRST_OPEN_MS,
  });
}

// ══════════════════════════════════════════════════════════════════════════════

test(T1, async ({ browser, resources }) => {
  const tenant = await seedOrgTenant({ slug: resources.slug("j116") });
  await setMilestonesEnabled(tenant.memexId, true);
  const r0 = { kind: "link" as const, label: "Pilot survey", url: "https://example.com/pilot-survey" };
  const r1 = { label: "Pricing sheet", url: "https://example.com/pricing-sheet" };
  const ms = await seedMilestone({
    memexId: tenant.memexId,
    title: "Harbour launch",
    tag: { kind: "new", value: `harbour-${resources.uniq}` },
    references: [r0],
  });
  const path = tenantPath(tenant.namespaceSlug, tenant.memexSlug, `/milestones/${ms.handle}`);

  const ctxA = await browser.newContext();
  const ctxB = await browser.newContext();
  try {
    // B never hears of A's change: its live stream is cut, so its list stays as it read it.
    await ctxB.route(/\/events(\?|$)/, (route) => route.abort());
    const a = await ctxA.newPage();
    const b = await ctxB.newPage();
    await openMilestone(a, path, r0.label);
    await openMilestone(b, path, r0.label);

    // ── 1. A adds R1 ──────────────────────────────────────────────────────────
    await a.getByRole("button", { name: "+ Add a reference: a Claude artifact, a Markdown file, a doc or a link" }).click();
    const row = a.getByTestId("milestone-reference-new");
    await row.getByLabel("Link", { exact: true }).fill(r1.url);
    await row.getByLabel("Label", { exact: true }).fill(r1.label);
    const aSaved = a.waitForResponse(PATCH_OF(ms.handle), { timeout: WRITE_MS });
    await row.getByLabel("Label", { exact: true }).press("Enter");
    expect((await aSaved).status(), "A's add is written").toBe(200);
    await expect(a.getByTestId("milestone-references")).toContainText(r1.label, { timeout: WRITE_MS });

    // B still shows only R0: the premise of the race, seen rather than assumed.
    await expect(b.getByTestId("milestone-references")).not.toContainText(r1.label);

    // ── 2. B removes R0 from its stale list: refused once (409), then re-applied ─
    const patches: number[] = [];
    b.on("response", (r) => {
      if (PATCH_OF(ms.handle)(r)) patches.push(r.status());
    });
    await b.getByTestId("milestone-references").getByRole("button", { name: `Remove reference ${r0.label}` }).click();
    await expect.poll(() => patches, { message: "B's stale write is refused, then re-applied" }).toEqual([409, 200]);

    // ── 3. Both changes stand ─────────────────────────────────────────────────
    await expect(b.getByTestId("milestone-references"), "B shows A's add").toContainText(r1.label, { timeout: WRITE_MS });
    await expect(b.getByTestId("milestone-references"), "and its own removal").not.toContainText(r0.label);
    const stored = await getMilestone(tenant.memexId, ms.handle);
    expect(stored?.references.map((r) => r.label), "the server kept both changes").toEqual([r1.label]);
  } finally {
    await ctxA.close();
    await ctxB.close();
  }
});
