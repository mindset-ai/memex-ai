import { test, expect, tenantPath, emitAcEvents } from "./helpers/index.js";
import { seedOpenDecision } from "./helpers/seed.js";
import { seedOrgTenant, seedSection, seedSpec, setDocStatus } from "./helpers/retained.js";

// Journey 123 (spec-647 t-4) — the Specs page is a list by default.
//
//   1. A fresh visit opens the LIST: one row per Spec with handle, title, phase and its
//      one status (ac-1); phase tabs carry counts that match the rows under them (ac-2).
//   2. The ⋯ menu holds Code-grounded only, Has QA report, Archived specs and Manage tags;
//      "Has QA report" narrows to ?qa=1, and a link to ?qa=1 opens with it on (ac-5).
//   3. Switching to Board shows slim cards — title, owner, one status, no tag chips — and
//      the choice is remembered on the next visit (ac-3, ac-4).

const SPEC = "mindset-prod/memex-building-itself/specs/spec-647";
const ac = (n: number) => `${SPEC}/acs/ac-${n}`;
const ACS_BY_TEST: Record<string, string[]> = {};
const FIRST_OPEN_MS = 30_000;

test.afterEach(async ({}, testInfo) => {
  if (testInfo.status === "skipped") return;
  const acRefs = ACS_BY_TEST[testInfo.title] ?? [];
  if (acRefs.length === 0) return;
  await emitAcEvents(
    acRefs,
    testInfo.status === "passed" ? "pass" : "fail",
    `packages/ui/e2e/journey-123-spec-647-specs-list.spec.ts::${testInfo.title}`,
    testInfo.duration,
  );
});

async function seedThree(slug: string) {
  const tenant = await seedOrgTenant({ slug });
  const draft = await seedSpec({ memexId: tenant.memexId, title: "Draft with a question" });
  await seedOpenDecision({
    memexId: tenant.memexId,
    docId: draft.docId,
    title: "Which queue?",
    options: [{ label: "A" }, { label: "B" }],
  });
  const build = await seedSpec({ memexId: tenant.memexId, title: "Build with a report" });
  await setDocStatus({ memexId: tenant.memexId, docId: build.docId, status: "specify" });
  await setDocStatus({ memexId: tenant.memexId, docId: build.docId, status: "build" });
  await seedSection({
    memexId: tenant.memexId,
    docId: build.docId,
    title: "QA Report",
    content: "What this session changed.",
    sectionType: "qa_report",
  });
  const quiet = await seedSpec({ memexId: tenant.memexId, title: "Quiet draft" });
  return { tenant, draft, build, quiet };
}

const T1 = "the Specs page opens as a list with phase tabs, counts and one status per row";
ACS_BY_TEST[T1] = [ac(1), ac(2)];
test(T1, async ({ page, resources }) => {
  const { tenant, draft, build } = await seedThree(resources.slug("j123a"));
  await page.goto(tenantPath(tenant.namespaceSlug, tenant.memexSlug, "/specs"));

  const list = page.getByTestId("spec-list");
  await expect(list).toBeVisible({ timeout: FIRST_OPEN_MS });
  await expect(page.getByTestId("kanban-board")).toHaveCount(0);
  await expect(page.getByTestId("spec-row")).toHaveCount(3);

  const draftRow = page.locator(`[data-testid="spec-row"][data-handle="${draft.handle}"]`);
  await expect(draftRow).toContainText(draft.handle);
  // spec-664: a new Spec starts in Specify (Draft is a flag, not a phase).
  await expect(draftRow.getByTestId("spec-row-phase")).toHaveText(/specify/i);
  await expect(draftRow.getByTestId("spec-status")).toHaveText("1 decision");
  const buildRow = page.locator(`[data-testid="spec-row"][data-handle="${build.handle}"]`);
  await expect(buildRow.getByTestId("spec-row-phase")).toHaveText(/build/i);

  // Tabs: counts match the rows each one shows.
  await expect(page.getByTestId("phase-tab-count-active")).toHaveText("3");
  await expect(page.getByTestId("phase-tab-count-specify")).toHaveText("2");
  await expect(page.getByTestId("phase-tab-count-draft")).toHaveText("0");
  await expect(page.getByTestId("phase-tab-count-build")).toHaveText("1");
  await expect(page.getByTestId("phase-tab-count-done")).toHaveText("0");
  await page.getByTestId("phase-tab-specify").click();
  await expect(page.getByTestId("spec-row")).toHaveCount(2);
  await page.getByTestId("phase-tab-build").click();
  await expect(page.getByTestId("spec-row")).toHaveCount(1);
  await expect(page).toHaveURL(/phase=build/);
});

const T2 = "the ⋯ menu holds the rarer filters, and Has QA report is a shareable ?qa=1";
ACS_BY_TEST[T2] = [ac(5), ac(11)];
test(T2, async ({ page, resources }) => {
  const { tenant } = await seedThree(resources.slug("j123b"));
  await page.goto(tenantPath(tenant.namespaceSlug, tenant.memexSlug, "/specs"));
  await expect(page.getByTestId("spec-list")).toBeVisible({ timeout: FIRST_OPEN_MS });

  const row = page.getByTestId("specs-filter-row");
  await expect(row.getByTestId("search-palette-trigger-board")).toBeVisible();
  await expect(row.getByTestId("specs-filter-mine")).toBeVisible();
  await expect(row.getByTestId("specs-filter-everyone")).toBeVisible();
  await expect(row.getByTestId("tag-filter-toggle")).toBeVisible();

  await page.getByRole("button", { name: "More filters and views" }).click();
  await expect(page.getByRole("menuitem")).toHaveText([
    "Code-grounded only",
    "Has QA report",
    "Archived specs",
    "Manage tags",
  ]);
  await page.getByRole("menuitem", { name: "Has QA report" }).click();
  await expect(page).toHaveURL(/qa=1/);
  await expect(page.getByTestId("spec-row")).toHaveCount(1);
  await expect(page.getByTestId("spec-row-title")).toHaveText("Build with a report");

  // A link straight to ?qa=1 (where the retired QA Reports page sends people) opens filtered.
  await page.goto(tenantPath(tenant.namespaceSlug, tenant.memexSlug, "/specs?qa=1"));
  await expect(page.getByTestId("spec-row")).toHaveCount(1, { timeout: FIRST_OPEN_MS });
  await expect(page.getByTestId("clear-all-filters")).toBeVisible();

  // Archived specs is reachable from the menu.
  await page.getByRole("button", { name: "More filters and views" }).click();
  await page.getByRole("menuitem", { name: "Archived specs" }).click();
  await expect(page).toHaveURL(/\/specs\/archive$/);
});

const T3 = "Board is a remembered toggle, and its cards carry title, owner and one status";
ACS_BY_TEST[T3] = [ac(3), ac(4), ac(10)];
test(T3, async ({ page, resources }) => {
  const { tenant } = await seedThree(resources.slug("j123c"));
  const specsUrl = tenantPath(tenant.namespaceSlug, tenant.memexSlug, "/specs");
  await page.goto(specsUrl);
  await expect(page.getByTestId("spec-list")).toBeVisible({ timeout: FIRST_OPEN_MS });

  await page.getByTestId("specs-view-board").click();
  const board = page.getByTestId("kanban-board");
  await expect(board).toBeVisible();
  const draftCard = page
    .getByTestId("kanban-column-specify")
    .getByTestId("spec-card")
    .filter({ hasText: "Draft with a question" });
  await expect(draftCard.getByTestId("spec-status")).toHaveText("1 decision");
  await expect(draftCard.getByTestId("spec-card-tags")).toHaveCount(0);
  await expect(draftCard.getByTestId("spec-parent")).toHaveCount(0);
  await expect(draftCard.getByTestId("code-grounded-badge")).toHaveCount(0);
  await expect(draftCard.getByTestId("spec-health-strip")).toHaveCount(0);

  // Remembered: a fresh visit opens on the board.
  await page.goto(specsUrl);
  await expect(page.getByTestId("kanban-board")).toBeVisible({ timeout: FIRST_OPEN_MS });
  await expect(page.getByTestId("specs-view-board")).toHaveAttribute("aria-pressed", "true");

  // And back to the list, remembered too.
  await page.getByTestId("specs-view-list").click();
  await page.goto(specsUrl);
  await expect(page.getByTestId("spec-list")).toBeVisible({ timeout: FIRST_OPEN_MS });
});
