import type { Page } from "@playwright/test";
import { test, expect, tenantPath, emitAcEvents } from "./helpers/index.js";
import { seedOrgTenant, seedStandard, seedComment } from "./helpers/retained.js";

// Journey 117 (spec-605 t-5): a Memex with more open drift than one page holds.
//
//   1. Two hundred and five open drift observations on one Standard, seeded through the
//      env-gated test surface. The page reads 200 rows a request, so five sit past the
//      first page.
//   2. The Inbox's Drift tab, on Everyone, lists all 205 items, oldest included, and the
//      page reached them by following the first page's cursor.
//
// spec-648 retired the Drift nav badge this journey used to read (ac-8, ac-19 of
// spec-605): the sidebar now has one Inbox item badged with the viewer's OWN items
// (spec-648 dec-2). These drift items are assigned to nobody, so the Inbox badge stays
// hidden — asserted here — and no page of drift rows is fetched to compute it.
//
// Seeding goes over the env-gated test surface only [per std-28]; the tenant is this
// test's own and every name is made up; navigation is path-based [per std-2].

const SPEC = "mindset-prod/memex-building-itself/specs/spec-605";
const AC7 = `${SPEC}/acs/ac-7`;
const AC20 = `${SPEC}/acs/ac-20`;
const AC_648_BADGE = "mindset-prod/memex-building-itself/specs/spec-648/acs/ac-4";

const T1 =
  "with more open drift than one page holds, the Inbox Drift tab lists every item and the Inbox badge counts none that are not the viewer's";

const ACS_BY_TEST: Record<string, string[]> = { [T1]: [AC7, AC20, AC_648_BADGE] };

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

/** Every inbox request the browser sends: the drift list (`…/drift`) or the badge's count (`…/inbox/count`). */
function recordDriftRequests(page: Page): URL[] {
  const seen: URL[] = [];
  page.on("request", (req) => {
    const url = new URL(req.url());
    if (/^\/api\/[^/]+\/[^/]+\/(drift|inbox\/count)$/.test(url.pathname)) seen.push(url);
  });
  return seen;
}

const isCount = (u: URL) => u.pathname.endsWith("/inbox/count");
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

  // 1. The Inbox badge, away from the Inbox: none of these items is the viewer's, so
  //    no badge, and no page of drift rows was read to decide that.
  await page.goto(tenantPath(tenant.namespaceSlug, tenant.memexSlug, "/specs"));
  const inbox = page.getByTestId("primary-nav").getByRole("link", { name: /^Inbox/ });
  await expect(inbox).toBeVisible({ timeout: FIRST_OPEN_MS });
  await expect.poll(() => driftRequests.filter(isCount).length, { timeout: FIRST_OPEN_MS }).toBeGreaterThan(0);
  await expect(page.getByTestId("inbox-nav-badge")).toHaveCount(0);
  expect(driftRequests.filter(isList).map((u) => u.href)).toStrictEqual([]);

  // 2. The Inbox's Drift tab on Everyone: every item, past the first page of 200.
  const listRequestsBefore = driftRequests.filter(isList).length;
  await inbox.click();
  await expect(page).toHaveURL(/\/inbox$/);
  await page.getByTestId("inbox-scope-everyone").click();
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
  // The Inbox first asked for the viewer's own items (its default), then for Everyone's.
  const tabRequests = driftRequests.filter(isList).slice(listRequestsBefore);
  expect(tabRequests[0].searchParams.get("assignee")).toBe("me");
  const pageRequests = tabRequests.filter((u) => !u.searchParams.has("assignee"));
  expect(pageRequests.length).toBeGreaterThan(0);
  expect(pageRequests.every((u) => u.searchParams.get("limit") === "200")).toBe(true);
  expect(pageRequests[0].searchParams.get("cursor")).toBeNull();
  expect(pageRequests.filter((u) => u.searchParams.get("cursor")).length).toBeGreaterThan(0);
});
