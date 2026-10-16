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
//     open AC panel must pick it up from the live stream;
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
  const acPanel = page.getByTestId("ac-panel");
  await expect(acPanel).toBeVisible({ timeout: 15_000 });
  // Preconditions on the open page: the old text, one criterion, green.
  await expect(acPanel).toContainText(ORIGINAL);
  await expect(acPanel).not.toContainText(REPLACEMENT);
  await expect(acPanel.getByText(`ac-${ac.seq}`, { exact: true })).toHaveCount(1);

  // A marker on the window: if the page reloads, it is gone, so its survival
  // proves the update arrived over the live stream rather than a navigation.
  await page.evaluate(() => {
    (window as unknown as { __j98NoReload: boolean }).__j98NoReload = true;
  });

  await acceptAcSupersession({ memexId: tenant.memexId, commentId: proposed.commentId });

  // The new statement, under the same handle, on the page that was already open.
  await expect(acPanel).toContainText(REPLACEMENT, { timeout: 15_000 });
  await expect(acPanel).not.toContainText(ORIGINAL);
  await expect(acPanel.getByText(`ac-${ac.seq}`, { exact: true })).toHaveCount(1);
  // No successor: no next handle anywhere on the panel.
  await expect(acPanel.getByText(`ac-${ac.seq + 1}`, { exact: true })).toHaveCount(0);
  // Nothing was superseded, so the panel carries no superseded count.
  await expect(page.getByTestId("ac-superseded-count")).toHaveCount(0);

  expect(
    await page.evaluate(() => (window as unknown as { __j98NoReload?: boolean }).__j98NoReload),
  ).toBe(true);
});
