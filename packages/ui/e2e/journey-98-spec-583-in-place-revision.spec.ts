import { test, expect, tenantPath, emitAcEvents } from "./helpers/index.js";
import { seedAc, seedTestEvent } from "./helpers/seed.js";
import {
  acceptAcSupersession,
  seedAcProposal,
  seedOpenDecision,
  seedOrgTenant,
  seedSpec,
  setDocStatus,
} from "./helpers/retained.js";

// Journey 98 (spec-583 t-2) — accepting a supersession rewrites the criterion IN
// PLACE, and a person who has the Spec open sees it happen.
//
// Before spec-583 the accept retired the criterion and minted a successor under a
// new handle. What a reader now has to see instead:
//   • the SAME handle carrying the NEW statement — no second criterion appears;
//   • without a reload: the accept emits `ac updated` on the bus [std-8], and the
//     open criterion (spec-645: in the Build view's drawer) must pick it up from
//     the live stream;
//
// The verdict reset (an old pass never proves the new statement) is asserted on
// every derivation surface at the service tier — spec-583-in-place-accept and the
// t-3 matrix — rather than read off a badge here.
//
// The accept itself is not a browser act — the Drift Inbox offers a handoff to the
// agent, not an Accept button (spec-143 dec-3) — so it is driven through the
// env-gated test surface, exactly as journey-75/76 do. Path-based navigation
// [per std-2]; no raw SQL [per std-28].

const AC583 = (n: number) => `mindset-prod/memex-building-itself/specs/spec-583/acs/ac-${n}`;
const ACS_BY_TEST: Record<string, string[]> = {};

test.afterEach(async ({}, testInfo) => {
  if (testInfo.status === "skipped") return;
  const acRefs = ACS_BY_TEST[testInfo.title] ?? [];
  if (acRefs.length === 0) return;
  await emitAcEvents(
    acRefs,
    testInfo.status === "passed" ? "pass" : "fail",
    `packages/ui/e2e/journey-98-spec-583-in-place-revision.spec.ts::${testInfo.title}`,
    testInfo.duration,
  );
});

const ORIGINAL = "The exporter writes one row per invoice.";
const REPLACEMENT = "The exporter writes one row per invoice LINE ITEM.";

const TEST_1 =
  "an accepted revision appears on the open Spec under the same handle, without a reload";
ACS_BY_TEST[TEST_1] = [AC583(1), AC583(8)];

test(TEST_1, async ({ page, resources }) => {
  const slug = resources.slug("j98");
  const tenant = await seedOrgTenant({ slug });
  const spec = await seedSpec({ memexId: tenant.memexId, title: "The exporter reconciles" });

  const ac = await seedAc({
    memexId: tenant.memexId,
    docId: spec.docId,
    kind: "implementation",
    statement: ORIGINAL,
  });
  // GREEN first: the reset only means something on a criterion that was proven.
  await seedTestEvent({
    subjectRef: ac.subjectRef!,
    status: "pass",
    testIdentifier: "packages/server/src/exporter.test.ts::one row",
  });
  const decision = await seedOpenDecision({
    memexId: tenant.memexId,
    docId: spec.docId,
    title: "Billing moved to line-item granularity",
    options: [{ label: "Per line item" }, { label: "Keep per invoice" }],
  });
  const proposed = await seedAcProposal({
    memexId: tenant.memexId,
    acId: ac.acId,
    decisionId: decision.decisionId,
    proposedStatement: REPLACEMENT,
    rationale: "billing moved to line items",
  });
  await setDocStatus({ memexId: tenant.memexId, docId: spec.docId, status: "build" });

  await page.goto(
    tenantPath(tenant.namespaceSlug, tenant.memexSlug, `/specs/${spec.handle}`),
    { waitUntil: "commit" },
  );
  // The criterion is green, so settled: it is folded in the Build view until asked for.
  await expect(page.getByTestId("lens-build")).toBeVisible({ timeout: 15_000 });
  await page.getByTestId("build-groups").locator('[data-group="ac"]').getByRole("button", { name: /^Show \d+ settled$/ }).click();
  const acNodes = page.locator('[data-testid="map-node"][data-handle^="ac-"]');
  await expect(acNodes).toHaveCount(1);
  await page.locator(`[data-testid="map-node"][data-handle="ac-${ac.seq}"]`).click();
  // The statement itself (the drawer also lists the open proposal's comment).
  const acPanel = page.getByRole("region", { name: `ac-${ac.seq}` }).getByTestId("ac-statement");
  // Preconditions on the open page: the old text, one criterion.
  await expect(acPanel).toContainText(ORIGINAL);
  await expect(acPanel).not.toContainText(REPLACEMENT);

  // A marker on the window: if the page reloads, it is gone, so its survival
  // proves the update arrived over the live stream rather than a navigation.
  await page.evaluate(() => {
    (window as unknown as { __j98NoReload: boolean }).__j98NoReload = true;
  });

  await acceptAcSupersession({ memexId: tenant.memexId, commentId: proposed.commentId });

  // The new statement, under the same handle, on the page that was already open.
  await expect(acPanel).toContainText(REPLACEMENT, { timeout: 15_000 });
  await expect(acPanel).not.toContainText(ORIGINAL);
  // No successor: still one criterion, under the same handle.
  await expect(acNodes).toHaveCount(1);
  await expect(page.locator(`[data-testid="map-node"][data-handle="ac-${ac.seq + 1}"]`)).toHaveCount(0);

  expect(
    await page.evaluate(() => (window as unknown as { __j98NoReload?: boolean }).__j98NoReload),
  ).toBe(true);
});

const TEST_2 =
  "the Drift Inbox row shows the tests tagged to the criterion beside before/after";
ACS_BY_TEST[TEST_2] = [AC583(19)];

test(TEST_2, async ({ page, resources }) => {
  // dec-5 point 6. Keeping the handle removed the moment a retag forced someone to
  // open the test file; this row gives it back where the accept is decided. The
  // reviewer should read "proposed replacement" against the test names below it.
  const slug = resources.slug("j98b");
  const tenant = await seedOrgTenant({ slug });
  const spec = await seedSpec({ memexId: tenant.memexId, title: "The exporter writes files" });
  const ac = await seedAc({
    memexId: tenant.memexId,
    docId: spec.docId,
    kind: "implementation",
    statement: "The exporter writes a CSV.",
  });
  await seedTestEvent({
    subjectRef: ac.subjectRef!,
    status: "pass",
    testIdentifier: "packages/server/src/exporter.test.ts::writes a CSV",
  });
  const decision = await seedOpenDecision({
    memexId: tenant.memexId,
    docId: spec.docId,
    title: "Export PDF instead",
    options: [{ label: "PDF" }, { label: "Keep CSV" }],
  });
  await seedAcProposal({
    memexId: tenant.memexId,
    acId: ac.acId,
    decisionId: decision.decisionId,
    proposedStatement: "The exporter writes a PDF.",
    rationale: "customers asked for PDF",
  });

  await page.goto(tenantPath(tenant.namespaceSlug, tenant.memexSlug, "/drift?scope=everyone"));
  await expect(page.getByTestId("drift-ac-handle")).toHaveText(`ac-${ac.seq}`, { timeout: 15_000 });
  // Collapsed: nothing of the diff — the list included — is in the DOM (spec-498).
  await expect(page.getByTestId("drift-ac-tagged-tests")).toHaveCount(0);

  await page.getByTestId("drift-ac-supersession-toggle").click();
  await expect(page.getByTestId("drift-ac-after")).toContainText("The exporter writes a PDF.");
  const tagged = page.getByTestId("drift-ac-tagged-test");
  await expect(tagged).toHaveCount(1);
  await expect(tagged.first()).toContainText("exporter.test.ts::writes a CSV");
  await expect(tagged.first()).toHaveAttribute("data-status", "pass");
});

const TEST_3 =
  "the Spec's record names a revised criterion until a pass after the change re-proves it";
ACS_BY_TEST[TEST_3] = [AC583(16), AC583(6)];

test(TEST_3, async ({ page, resources }) => {
  // dec-5 point 7. A revised criterion stays in the live set, so coverage cannot
  // hide it the way it hides a superseded one; what the reader needs is the count of
  // criteria whose old green no longer counts — and to see it clear once re-proven.
  const slug = resources.slug("j98c");
  const tenant = await seedOrgTenant({ slug });
  const spec = await seedSpec({ memexId: tenant.memexId, title: "The exporter reconciles" });
  const ac = await seedAc({ memexId: tenant.memexId, docId: spec.docId, kind: "implementation", statement: ORIGINAL });
  await seedTestEvent({ subjectRef: ac.subjectRef!, status: "pass", testIdentifier: "packages/server/src/exporter.test.ts::one row" });
  const decision = await seedOpenDecision({
    memexId: tenant.memexId,
    docId: spec.docId,
    title: "Billing moved to line-item granularity",
    options: [{ label: "Per line item" }, { label: "Keep per invoice" }],
  });
  const proposed = await seedAcProposal({
    memexId: tenant.memexId,
    acId: ac.acId,
    decisionId: decision.decisionId,
    proposedStatement: REPLACEMENT,
    rationale: "billing moved to line items",
  });
  await setDocStatus({ memexId: tenant.memexId, docId: spec.docId, status: "build" });
  await acceptAcSupersession({ memexId: tenant.memexId, commentId: proposed.commentId });

  const specUrl = tenantPath(tenant.namespaceSlug, tenant.memexSlug, `/specs/${spec.handle}`);
  // spec-645: the count is read on the Done view's record (the tabbed AC panel is gone).
  const doneView = async () => {
    await page.goto(specUrl, { waitUntil: "commit" });
    await page.getByRole("navigation", { name: /phase levels/i }).locator('[data-level="done"]').click({ timeout: 15_000 });
    const record = page.getByTestId("done-lens");
    await expect(record).toBeVisible({ timeout: 15_000 });
    return record;
  };
  await expect(await doneView()).toContainText("1 revised");

  // Re-proof: a pass after the change. The count clears.
  await seedTestEvent({ subjectRef: ac.subjectRef!, status: "pass", testIdentifier: "packages/server/src/exporter.test.ts::line items" });
  await expect(await doneView()).not.toContainText("revised");
});
