import type { Page } from "@playwright/test";
import { test, expect, tenantPath, emitAcEvents } from "./helpers/index.js";
import { seedOrgTenant, seedStandard, seedComment } from "./helpers/retained.js";

// Journey 117 (spec-605 t-5): a Memex with more open drift than one page holds.
//
//   1. Two hundred and five open drift observations on one Standard, seeded through the
//      env-gated test surface. The page reads 200 rows a request, so five sit past the
//      first page.
//   2. On the Specs board the sidebar's drift count (spec-646: on the Inbox item) reads 205, and the only drift request the
//      browser sent was the count-only route: no page of inbox rows was fetched to
//      compute it.
//   3. Opening the Drift page lists all 205 items, oldest included, and
//      the page reached them by following the first page's cursor.
//
// Seeding goes over the env-gated test surface only [per std-28]; the tenant is this
// test's own and every name is made up; navigation is path-based [per std-2].

const SPEC = "mindset-prod/memex-building-itself/specs/spec-605";
const AC7 = `${SPEC}/acs/ac-7`;
const AC8 = `${SPEC}/acs/ac-8`;
const AC19 = `${SPEC}/acs/ac-19`;
const AC20 = `${SPEC}/acs/ac-20`;

const T1 =
  "with more open drift than one page holds, the badge reads the true count from the count route and the Drift page lists every item";

const ACS_BY_TEST: Record<string, string[]> = { [T1]: [AC7, AC8, AC19, AC20] };

// Pass and fail both emit; a skipped test emits nothing.
test.afterEach(async ({}, testInfo) => {
  if (testInfo.status === "skipped") return;
  const acRefs = ACS_BY_TEST[testInfo.title] ?? [];
  if (acRefs.length === 0) return;
  await emitAcEvents(
    acRefs,
    testInfo.status === "passed" ? "pass" : "fail",
    `packages/ui/e2e/journey-117-spec-605-drift-inbox-true-count.spec.ts::${testInfo.title}`,
    testInfo.duration,
  );
});

// 205 comments seeded one after another (so their order is their numbering), then two
// page loads that each wait on real round trips.
test.describe.configure({ timeout: 180_000 });

const OPEN_ITEMS = 205;
const FIRST_OPEN_MS = 30_000;

/** Every drift request the browser sends: the list (`…/drift`) or the count (`…/drift/count`). */
function recordDriftRequests(page: Page): URL[] {
  const seen: URL[] = [];
  page.on("request", (req) => {
    const url = new URL(req.url());
    if (/^\/api\/[^/]+\/[^/]+\/drift(\/count)?$/.test(url.pathname)) seen.push(url);
  });
  return seen;
}

const isCount = (u: URL) => u.pathname.endsWith("/drift/count");
const isList = (u: URL) => u.pathname.endsWith("/drift");

test(T1, async ({ page, resources }) => {
  const slug = resources.slug("j117");
  const tenant = await seedOrgTenant({ slug });
  const standard = await seedStandard({
    memexId: tenant.memexId,
    title: "Response Caching Standard",
    body: "Cache every idempotent read.",
  });
  for (let i = 1; i <= OPEN_ITEMS; i++) {
    await seedComment({
      memexId: tenant.memexId,
      target: "section",
      targetId: standard.sectionId,
      commentType: "drift",
      content: `Divergence number ${i}: a handler caches a mutating response.`,
    });
  }

  const driftRequests = recordDriftRequests(page);

  // 1. The badge, away from the Drift page: nothing here needs inbox rows.
  await page.goto(tenantPath(tenant.namespaceSlug, tenant.memexSlug, "/specs"));
  // spec-646: Drift folds into the Inbox item, whose count is open drift plus my open
  // issues (none here).
  const badge = page.getByTestId("inbox-nav-badge");
  await expect(badge).toHaveText(String(OPEN_ITEMS), { timeout: FIRST_OPEN_MS });
  expect(driftRequests.filter(isCount).length).toBeGreaterThan(0);
  expect(driftRequests.filter(isList).map((u) => u.href)).toStrictEqual([]);

  // 2. Open the Drift page: every item, past the first page of 200.
  const listRequestsBefore = driftRequests.filter(isList).length;
  await page.goto(tenantPath(tenant.namespaceSlug, tenant.memexSlug, "/drift"));
  await expect(page).toHaveURL(/\/drift$/);
  const rows = page.getByTestId("drift-inbox-row");
  await expect(rows).toHaveCount(OPEN_ITEMS, { timeout: FIRST_OPEN_MS });
  // Every item exactly once, newest first. The oldest ones are those a single page of
  // 200 would have left out.
  const handles = await page.getByTestId("drift-comment-handle").allTextContents();
  expect(handles).toStrictEqual(
    Array.from({ length: OPEN_ITEMS }, (_, i) => `#${OPEN_ITEMS - i}`),
  );

  // The page started from the first page and then asked for the next one by cursor.
  // (A dev build mounts effects twice, so the first page may be requested twice.)
  const pageRequests = driftRequests.filter(isList).slice(listRequestsBefore);
  expect(pageRequests.length).toBeGreaterThan(0);
  expect(pageRequests.every((u) => u.searchParams.get("limit") === "200")).toBe(true);
  expect(pageRequests[0].searchParams.get("cursor")).toBeNull();
  expect(pageRequests.filter((u) => u.searchParams.get("cursor")).length).toBeGreaterThan(0);

  // The badge on the Drift page agrees with what the page lists.
  await expect(badge).toHaveText(String(OPEN_ITEMS));
});
