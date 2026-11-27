// Journey 20 — Verify-phase acts on criteria and issues (spec-188 / std-28 PR-gate
// journey), on the one Spec page (spec-645): each is done from the item's drawer in the
// Build view.
//
//   1. Manual AC acceptance — "Mark as accepted" (the human override for criteria a
//      digital test can't exercise), its provenance, evidence-wins precedence (a
//      seeded failing emission suppresses the acceptance), and "Un-accept".
//   2. A proposed criterion is admitted into the Spec by acceptance, and un-accept
//      keeps it there (spec-600).
//   3. Issue resolution — Resolve and Won't fix from the drawer, the "resolved"
//      vocabulary, and no Convert-to-Task outside Build (spec-188 dec-4).
//
// The tabbed page's AC header metrics, issue progress bar and task-completion tiles
// went with it (spec-645); their journeys went too.
//
// Seeding is HTTP-only over the __test__ surface (spec-172 dec-2). Navigation is
// path-based [per std-2].
import { test, expect, tenantPath, seedAc, seedIssue, seedTestEvent, emitAcEvents, openBuildItem, buildItem } from "./helpers/index.js";
import { seedOrgTenant, seedSpec, setDocStatus } from "./helpers/retained.js";

const SPEC188 = "mindset-prod/memex-building-itself/specs/spec-188";
const SPEC600 = "mindset-prod/memex-building-itself/specs/spec-600";

const T1 = "AC acceptance: mark accepted → provenance, evidence suppresses, un-accept restores";
const T2 = "AC acceptance admits a proposed criterion into the Spec; un-accept keeps it there";
const T3 = "Issue resolution: Resolve and Won't fix from the drawer, resolved vocabulary, no convert outside Build";

const ACS_BY_TEST: Record<string, string[]> = {
  [T1]: [`${SPEC188}/acs/ac-1`, `${SPEC188}/acs/ac-9`, `${SPEC188}/acs/ac-10`, `${SPEC188}/acs/ac-12`],
  [T2]: [`${SPEC600}/acs/ac-2`, `${SPEC600}/acs/ac-3`],
  [T3]: [`${SPEC188}/acs/ac-3`, `${SPEC188}/acs/ac-4`, `${SPEC188}/acs/ac-11`, `${SPEC188}/acs/ac-12`, `${SPEC188}/acs/ac-13`],
};

test.afterEach(async ({}, testInfo) => {
  if (testInfo.status === "skipped") return;
  const refs = ACS_BY_TEST[testInfo.title];
  if (!refs) return;
  await emitAcEvents(
    refs,
    testInfo.status === "passed" ? "pass" : "fail",
    `packages/ui/e2e/journey-20-verify-acceptance-issues.spec.ts::${testInfo.title}`,
    testInfo.duration,
  );
});

test(T1, async ({ page, resources }) => {
  const tenant = await seedOrgTenant({ slug: resources.slug("j20a") });
  const spec = await seedSpec({ memexId: tenant.memexId, title: "Verify acceptance journey" });
  const ac = await seedAc({
    memexId: tenant.memexId,
    docId: spec.docId,
    kind: "scope",
    statement: "The onboarding flow feels right (no digital test can assert this).",
  });
  expect(ac.subjectRef).not.toBeNull();
  await setDocStatus({ memexId: tenant.memexId, docId: spec.docId, status: "verify" });
  const url = tenantPath(tenant.namespaceSlug, tenant.memexSlug, `/specs/${spec.handle}`);
  const handle = `ac-${ac.seq}`;

  await page.goto(url);
  let drawer = await openBuildItem(page, handle);
  await expect(buildItem(page, handle)).toHaveAttribute("data-state", "pending");

  // ── Mark as accepted (ac-1): settled, with its provenance ─────────────────
  await drawer.getByTestId("ac-accept-button").click();
  await expect(buildItem(page, handle)).toHaveAttribute("data-state", "settled", { timeout: 10_000 });
  await expect(drawer.getByTestId("ac-accepted-provenance")).toContainText("accepted by");

  // ── Evidence wins (ac-9 / dec-2): a failing emission suppresses ───────────
  await seedTestEvent({ subjectRef: ac.subjectRef!, status: "fail" });
  await page.goto(url);
  drawer = await openBuildItem(page, handle);
  await expect(buildItem(page, handle)).toHaveAttribute("data-state", "blocking");
  await expect(drawer.getByTestId("ac-accepted-provenance")).toContainText("suppressed by failing tests");

  // The same test passing again → back to accepted, no re-accept needed.
  await seedTestEvent({ subjectRef: ac.subjectRef!, status: "pass" });
  await page.goto(url);
  drawer = await openBuildItem(page, handle);
  await expect(buildItem(page, handle)).toContainText("Accepted");

  // ── Un-accept (ac-10): the test-derived state returns ──────────────────────
  await drawer.getByTestId("ac-unaccept-button").click();
  await expect(buildItem(page, handle)).toContainText("Verified", { timeout: 10_000 });
  await expect(drawer.getByTestId("ac-accepted-provenance")).toHaveCount(0);
});

// spec-600 dec-1: a proposed criterion is outside the Spec until the acceptance admits
// it, and un-accept does not take it back out.
test(T2, async ({ page, resources }) => {
  const tenant = await seedOrgTenant({ slug: resources.slug("j20d") });
  const spec = await seedSpec({ memexId: tenant.memexId, title: "Proposed acceptance journey" });
  const ac = await seedAc({
    memexId: tenant.memexId,
    docId: spec.docId,
    kind: "scope",
    statement: "An agent proposed this criterion.",
    status: "proposed",
  });
  await setDocStatus({ memexId: tenant.memexId, docId: spec.docId, status: "verify" });
  const handle = `ac-${ac.seq}`;

  await page.goto(tenantPath(tenant.namespaceSlug, tenant.memexSlug, `/specs/${spec.handle}`));
  const drawer = await openBuildItem(page, handle);
  // Proposed: not yet part of the Spec.
  await expect(buildItem(page, handle)).toContainText("Proposed");

  // ── Mark as accepted admits it (ac-2) ──────────────────────────────────────
  await drawer.getByTestId("ac-accept-button").click();
  await expect(buildItem(page, handle)).toContainText("Accepted", { timeout: 10_000 });

  // ── Un-accept keeps it in the Spec (ac-3): an active, untested criterion ──
  await drawer.getByTestId("ac-unaccept-button").click();
  await expect(buildItem(page, handle)).toContainText("Untested", { timeout: 10_000 });
  await expect(buildItem(page, handle)).toHaveAttribute("data-state", "pending");
});

test(T3, async ({ page, resources }) => {
  const tenant = await seedOrgTenant({ slug: resources.slug("j20b") });
  const spec = await seedSpec({ memexId: tenant.memexId, title: "Issue resolution journey" });
  const bug = await seedIssue({ memexId: tenant.memexId, docId: spec.docId, type: "bug", title: "Open bug to resolve" });
  const todo = await seedIssue({ memexId: tenant.memexId, docId: spec.docId, type: "todo", title: "Open todo to drop" });
  await setDocStatus({ memexId: tenant.memexId, docId: spec.docId, status: "verify" });

  await page.goto(tenantPath(tenant.namespaceSlug, tenant.memexSlug, `/specs/${spec.handle}`));

  // ── Resolve (ac-3); no Convert-to-Task outside Build (ac-13) ──────────────
  let drawer = await openBuildItem(page, `issue-${bug.seq}`);
  await expect(drawer.getByTestId("issue-convert")).toHaveCount(0);
  await drawer.getByTestId("issue-resolve").click();
  // ac-4: "resolved", never "closed".
  await expect(buildItem(page, `issue-${bug.seq}`)).toContainText("Resolved", { timeout: 10_000 });
  await expect(buildItem(page, `issue-${bug.seq}`)).not.toContainText(/closed/i);

  // ── Won't fix (ac-11) ──────────────────────────────────────────────────────
  drawer = await openBuildItem(page, `issue-${todo.seq}`);
  await drawer.getByTestId("issue-wontfix").click();
  await expect(buildItem(page, `issue-${todo.seq}`)).toContainText("Won't fix", { timeout: 10_000 });
  // A dealt-with issue carries no dispositions.
  await expect(drawer.getByTestId("issue-resolve")).toHaveCount(0);
});
