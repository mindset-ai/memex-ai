import { test, expect, tenantPath, emitAcEvents, openBuildItem } from "./helpers/index.js";
import { seedAc } from "./helpers/seed.js";
import { seedAcProposal, seedOpenDecision, seedOrgTenant, seedSpec, setDocStatus } from "./helpers/retained.js";

// Journey 124 (spec-657 dec-3) — a person settles a criterion rewrite from the Drift
// Inbox, with no agent conversation.
//
// A criterion rewrite was already authorised by a decision; the person usually only
// needs to say yes. So its Inbox row carries Accept and Reject. Two proposals are
// seeded through the env-gated test surface [per std-28]; one is accepted and one
// rejected by clicking, and the outcome is read back on the Spec page, never on an API
// response. Navigation is path-based [per std-2].

const AC_14 = "mindset-prod/memex-building-itself/specs/spec-657/acs/ac-14";
const AC_12 = "mindset-prod/memex-building-itself/specs/spec-657/acs/ac-12";
const AC_5 = "mindset-prod/memex-building-itself/specs/spec-657/acs/ac-5";

const KEEP_A = "The exporter writes one row per invoice.";
const NEW_A = "The exporter writes one row per invoice LINE ITEM.";
const KEEP_B = "The ledger is reconciled nightly.";
const NEW_B = "The ledger is reconciled hourly.";

const TITLE = "a criterion rewrite is accepted and another rejected from the Drift Inbox";

test.afterEach(async ({}, testInfo) => {
  if (testInfo.status === "skipped") return;
  await emitAcEvents(
    [AC_14, AC_12, AC_5],
    testInfo.status === "passed" ? "pass" : "fail",
    `packages/ui/e2e/journey-124-spec-657-inbox-decide-rewrite.spec.ts::${testInfo.title}`,
    testInfo.duration,
  );
});

test(TITLE, async ({ page, resources }) => {
  const tenant = await seedOrgTenant({ slug: resources.slug("j124") });
  const spec = await seedSpec({ memexId: tenant.memexId, title: "The exporter reconciles to the ledger" });
  const a = await seedAc({ memexId: tenant.memexId, docId: spec.docId, kind: "implementation", statement: KEEP_A });
  const b = await seedAc({ memexId: tenant.memexId, docId: spec.docId, kind: "implementation", statement: KEEP_B });
  const decision = await seedOpenDecision({
    memexId: tenant.memexId,
    docId: spec.docId,
    title: "Billing moved to line-item granularity",
    options: [{ label: "Per line item" }, { label: "Keep per invoice" }],
  });
  const toAccept = await seedAcProposal({
    memexId: tenant.memexId,
    acId: a.acId,
    decisionId: decision.decisionId,
    proposedStatement: NEW_A,
  });
  const toReject = await seedAcProposal({
    memexId: tenant.memexId,
    acId: b.acId,
    decisionId: decision.decisionId,
    proposedStatement: NEW_B,
  });
  await setDocStatus({ memexId: tenant.memexId, docId: spec.docId, status: "build" });

  // ── 1. Both rows carry Accept and Reject beside Discuss ──
  await page.goto(tenantPath(tenant.namespaceSlug, tenant.memexSlug, "/drift?scope=everyone"));
  const rowOf = (commentId: string) =>
    page.locator(`[data-testid="drift-inbox-row"][data-comment-id="${commentId}"]`);
  const acceptRow = rowOf(toAccept.commentId);
  const rejectRow = rowOf(toReject.commentId);
  await expect(acceptRow).toBeVisible({ timeout: 15_000 });
  await expect(rejectRow).toBeVisible();
  for (const row of [acceptRow, rejectRow]) {
    await expect(row.getByRole("button", { name: /^accept$/i })).toBeVisible();
    await expect(row.getByRole("button", { name: /^reject$/i })).toBeVisible();
    await expect(row.getByTestId("drift-discuss-button")).toBeVisible();
  }

  // ── 2. Accept one: its row leaves the inbox ──
  await acceptRow.getByRole("button", { name: /^accept$/i }).click();
  await expect(acceptRow).toHaveCount(0, { timeout: 15_000 });
  await expect(rejectRow).toBeVisible();

  // ── 3. Reject the other: its row leaves too ──
  await rejectRow.getByRole("button", { name: /^reject$/i }).click();
  await expect(rejectRow).toHaveCount(0, { timeout: 15_000 });

  // ── 4. On the Spec: the accepted criterion reads the new statement, the rejected
  //       one its original, and neither still says a change is proposed ──
  const specPath = tenantPath(tenant.namespaceSlug, tenant.memexSlug, `/specs/${spec.handle}`);
  await page.goto(specPath, { waitUntil: "commit" });
  let panel = await openBuildItem(page, `ac-${a.seq}`);
  await expect(panel.getByTestId("ac-statement")).toContainText(NEW_A, { timeout: 15_000 });
  await expect(panel.getByTestId("ac-proposal-marker")).toHaveCount(0);

  await page.goto(specPath, { waitUntil: "commit" });
  panel = await openBuildItem(page, `ac-${b.seq}`);
  await expect(panel.getByTestId("ac-statement")).toContainText(KEEP_B, { timeout: 15_000 });
  await expect(panel.getByTestId("ac-statement")).not.toContainText(NEW_B);
  await expect(panel.getByTestId("ac-proposal-marker")).toHaveCount(0);
});
