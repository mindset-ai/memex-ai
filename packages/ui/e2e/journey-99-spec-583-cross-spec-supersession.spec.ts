import { test, expect, tenantPath, emitAcEvents } from "./helpers/index.js";
import { addOrgMember, ensureUser, seedAc } from "./helpers/seed.js";
import {
  acceptAcSupersession,
  seedAcProposal,
  seedOpenDecision,
  seedOrgTenant,
  seedSpec,
  setDocStatus,
} from "./helpers/retained.js";

// Journey 99 (spec-583 t-13, dec-6) — a resolved decision on one Spec changes a
// criterion on another, and both Specs see it for what it is.
//
//   • In the Drift Inbox, the row on the criterion's Spec (Y) says "cross-Spec — from
//     spec-X/dec-1" and can be discussed (ac-28).
//   • Filtered to the causing Spec (X), the same row is read-only: "Proposed on
//     spec-Y, awaiting spec-Y", with no Discuss (ac-28).
//   • Once Y's owner accepts it, Y's AC tab shows the criterion "revised by
//     spec-X/dec-1" (ac-29). Together with the service tier (a closed Y is not
//     reopened by the proposal or the accept, t-9/t-10), that is ac-4's outcome.
//
// The proposal and the accept are not browser acts (supersession is MCP-only, the
// inbox offers a handoff), so they go through the env-gated test surface, as in
// journey-98. Path-based navigation [per std-2]; no raw SQL [per std-28].

const AC583 = (n: number) => `mindset-prod/memex-building-itself/specs/spec-583/acs/ac-${n}`;
const ACS_BY_TEST: Record<string, string[]> = {};

test.afterEach(async ({}, testInfo) => {
  if (testInfo.status === "skipped") return;
  const acRefs = ACS_BY_TEST[testInfo.title] ?? [];
  if (acRefs.length === 0) return;
  await emitAcEvents(
    acRefs,
    testInfo.status === "passed" ? "pass" : "fail",
    `packages/ui/e2e/journey-99-spec-583-cross-spec-supersession.spec.ts::${testInfo.title}`,
    testInfo.duration,
  );
});

const ORIGINAL = "The exporter writes a CSV.";
const REPLACEMENT = "The exporter writes a PDF.";

const TEST_1 =
  "a change filed from another Spec is labelled on both Specs and revises the criterion without reopening it";
ACS_BY_TEST[TEST_1] = [AC583(28), AC583(29), AC583(4)];

test(TEST_1, async ({ page, resources }) => {
  const slug = resources.slug("j99");
  const tenant = await seedOrgTenant({ slug });
  const yOwnerEmail = `${slug}-y-owner@memex.test`;
  await ensureUser(yOwnerEmail);
  const yOwner = await addOrgMember({ orgId: tenant.orgId, email: yOwnerEmail });

  const x = await seedSpec({ memexId: tenant.memexId, title: "Exports move to PDF" });
  const y = await seedSpec({ memexId: tenant.memexId, title: "The exporter", createdByUserId: yOwner.userId });
  const ac = await seedAc({ memexId: tenant.memexId, docId: y.docId, kind: "implementation", statement: ORIGINAL });
  await setDocStatus({ memexId: tenant.memexId, docId: y.docId, status: "build" });

  const cause = await seedOpenDecision({
    memexId: tenant.memexId,
    docId: x.docId,
    title: "Every export is a PDF",
    options: [{ label: "PDF" }, { label: "Keep CSV" }],
    resolution: "PDF, everywhere.",
  });
  const proposed = await seedAcProposal({
    memexId: tenant.memexId,
    acId: ac.acId,
    decisionId: cause.decisionId,
    proposedStatement: REPLACEMENT,
    rationale: "exports moved to PDF",
  });

  // ── Y's side: the row names where the change comes from, and is decidable.
  await page.goto(tenantPath(tenant.namespaceSlug, tenant.memexSlug, "/drift?scope=everyone"), { waitUntil: "commit" });
  const row = page.locator(`[data-testid="drift-inbox-row"][data-comment-id="${proposed.commentId}"]`);
  await expect(row).toBeVisible({ timeout: 15_000 });
  await expect(row.getByTestId("drift-cross-spec")).toContainText(`cross-Spec · from ${x.handle}/dec-${cause.seq}`);
  await expect(row.getByTestId("drift-discuss-button")).toBeVisible();
  await expect(row.getByTestId("drift-awaiting-other-spec")).toHaveCount(0);

  // ── X's side: the same proposal, read-only, waiting on Y.
  await page.goto(tenantPath(tenant.namespaceSlug, tenant.memexSlug, `/drift?doc=${x.handle}`), { waitUntil: "commit" });
  const onX = page.locator(`[data-testid="drift-inbox-row"][data-comment-id="${proposed.commentId}"]`);
  await expect(onX).toBeVisible({ timeout: 15_000 });
  await expect(onX.getByTestId("drift-awaiting-other-spec")).toContainText(`Proposed on ${y.handle}, awaiting ${y.handle}`);
  await expect(onX.getByTestId("drift-discuss-button")).toHaveCount(0);

  // ── Y's owner accepts it: the criterion is revised in place, attributed to X.
  await acceptAcSupersession({ memexId: tenant.memexId, commentId: proposed.commentId, actorUserId: yOwner.userId });

  await page.goto(tenantPath(tenant.namespaceSlug, tenant.memexSlug, `/specs/${y.handle}`), { waitUntil: "commit" });
  // spec-645: the criterion is read in the Build view's drawer.
  await page.getByRole("navigation", { name: /phase levels/i }).locator('[data-level="build"]').click({ timeout: 15_000 });
  await expect(page.getByTestId("lens-build")).toBeVisible();
  const acNode = page.locator('[data-testid="map-node"][data-handle^="ac-"]').first();
  const showSettled = page.getByTestId("build-groups").locator('[data-group="ac"]').getByRole("button", { name: /^Show \d+ settled$/ });
  if (await showSettled.count()) await showSettled.click();
  await acNode.click();
  const acPanel = page.locator('[data-testid="item-detail"]');
  await expect(acPanel).toContainText(REPLACEMENT);
  await expect(acPanel.getByTestId("ac-revised-by")).toContainText(`revised by ${x.handle}/dec-${cause.seq}`);
  // The revision reads unproven on Y's record until a test passes after it.
  await page.getByRole("navigation", { name: /phase levels/i }).locator('[data-level="done"]').click();
  await expect(page.getByTestId("done-lens")).toContainText("1 revised");
});
