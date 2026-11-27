// Journey 21 — spec-196 (std-28 PR-gate journey).
//
// Two user-facing flows this Spec adds:
//
//   1. The specify→build narrative gate: with every decision resolved but the
//      spec narrative stale (decisions newer than narrativeLastConsolidatedAt),
//      the Rubicon line states that the SPEC NARRATIVE must be updated — with
//      the how — instead of offering the move to Build. Once consolidation
//      stamps the timestamp, the advancement offer appears. (ac-3, ac-4, ac-9)
//   2. The done view's "Read the spec" control: any viewer expands the full
//      record inline — narrative sections + decisions/tasks/ACs/issues — with
//      no reopen and no phase change. (ac-12)
//
// Seeding goes over the env-gated test surface (no raw SQL): seed-spec,
// seed-open-decision, seed-ac, seed-task, set-doc-status, consolidate-narrative.
// Navigation is path-based [per std-2]. spec-645: on the one Spec page the gate box
// carries the sentence, and "Read the spec" opens the narrative view.

import {
  test,
  expect,
  tenantPath,
  openBuildItem,
  buildItem,
  seedAc,
  seedTask,
  seedOpenDecision,
  emitAcEvents,
} from "./helpers/index.js";
import {
  seedOrgTenant,
  seedSpec,
  setDocStatus,
  consolidateNarrative,
  getDocStatus,
} from "./helpers/retained.js";

const SPEC196 = "mindset-prod/memex-building-itself/specs/spec-196";
const ACS_BY_TEST: Record<string, string[]> = {
  "specify→build gate: stale narrative blocks the offer; consolidation restores it": [
    `${SPEC196}/acs/ac-3`,
    `${SPEC196}/acs/ac-4`,
    `${SPEC196}/acs/ac-9`,
  ],
  '"Read the spec" on a done Spec: full record inline, no reopen, no phase change': [
    `${SPEC196}/acs/ac-12`,
  ],
};

test.afterEach(async ({}, testInfo) => {
  if (testInfo.status === "skipped") return;
  const refs = ACS_BY_TEST[testInfo.title];
  if (!refs) return;
  await emitAcEvents(
    refs,
    testInfo.status === "passed" ? "pass" : "fail",
    `packages/ui/e2e/journey-21-spec-196-narrative.spec.ts::${testInfo.title}`,
    testInfo.duration
  );
});

test("specify→build gate: stale narrative blocks the offer; consolidation restores it", async ({
  page,
  resources,
}) => {
  const tenant = await seedOrgTenant({ slug: resources.slug("j21a") });
  const spec = await seedSpec({
    memexId: tenant.memexId,
    title: "Narrative gate journey",
    purpose: "Exercise the spec-narrative staleness gate.",
  });

  // Shape the rubric so the ONLY remaining specify→build condition after the
  // decision resolves is narrative freshness: an AC exists, one open decision.
  await seedAc({
    memexId: tenant.memexId,
    docId: spec.docId,
    kind: "scope",
    statement: "The gate journey passes.",
  });
  await seedOpenDecision({
    memexId: tenant.memexId,
    docId: spec.docId,
    title: "Pick the gate's colour",
    context: "Amber or green.",
    options: [
      { label: "Amber", trade_offs: "Cautious." },
      { label: "Green", trade_offs: "Confident." },
    ],
  });
  await setDocStatus({ memexId: tenant.memexId, docId: spec.docId, status: "specify" });

  await page.goto(
    tenantPath(tenant.namespaceSlug, tenant.memexSlug, `/specs/${spec.handle}`)
  );
  // While the decision is open, the decisions blocker leads — no narrative talk.
  // spec-645: the gate box carries the sentence; the stepper only views.
  const rubicon = page.getByTestId("gate-box").getByTestId("phase-directive");
  await expect(rubicon).toContainText(/1 Decision must be resolved/i, { timeout: 15_000 });
  await expect(rubicon).not.toContainText(/spec narrative/i);
  await expect(page.getByText("Exercise the spec-narrative staleness gate.")).toBeVisible();

  // Resolve the decision through the real UI: picking an option IS the answer.
  const panel = await openBuildItem(page, "dec-1");
  await expect(panel).toContainText(/Pick the gate's colour/, { timeout: 15_000 });
  await panel.getByTestId("open-option-1").check();
  await expect(buildItem(page, "dec-1")).toHaveAttribute("data-state", "settled", { timeout: 15_000 });

  // All decisions resolved + AC present + never consolidated → the gate states the
  // staleness condition WITH the how-to tail.
  await expect(rubicon).toContainText(
    /The spec narrative must be updated to reflect the resolved decisions before this spec can move to Build — use the refresh action to generate the update prompt\./,
    { timeout: 15_000 }
  );

  // Consolidate (what assess_spec({mode:'consolidate'}) stamps) → the live change
  // stream refreshes the doc and the staleness clears: nothing blocks, and the
  // confirmation carries no warning.
  await consolidateNarrative({ memexId: tenant.memexId, docId: spec.docId });
  await expect(rubicon).toHaveCount(0, { timeout: 15_000 });
  await page.getByTestId("gate-move").click();
  await expect(page.getByTestId("phase-move-dialog")).toContainText("Move this spec from Specify to Build?");
  await expect(page.getByTestId("phase-move-warnings")).toHaveCount(0);
});

test('"Read the spec" on a done Spec: full record inline, no reopen, no phase change', async ({
  page,
  resources,
}) => {
  const tenant = await seedOrgTenant({ slug: resources.slug("j21b") });
  const spec = await seedSpec({
    memexId: tenant.memexId,
    title: "Done read journey",
    purpose: "The whole narrative readable in place.",
  });
  await seedTask({
    memexId: tenant.memexId,
    docId: spec.docId,
    title: "Ship the read control",
    status: "complete",
  });
  await seedAc({
    memexId: tenant.memexId,
    docId: spec.docId,
    kind: "scope",
    statement: "Readers read without reopening.",
  });
  await setDocStatus({ memexId: tenant.memexId, docId: spec.docId, status: "done" });

  await page.goto(
    tenantPath(tenant.namespaceSlug, tenant.memexSlug, `/specs/${spec.handle}`)
  );

  // The done record renders, with Reopen (write access) and "Read the spec".
  const report = page.getByTestId("done-summary");
  await expect(report).toContainText(/completed on/, { timeout: 15_000 });
  await expect(page.getByTestId("done-reopen")).toBeVisible();

  // spec-645: "Read the spec" opens the narrative view — reading, not reopening.
  await page.getByTestId("done-read-spec").click();
  await expect(page.getByTestId("specify-lens")).toContainText("The whole narrative readable in place.");
  // The Spec never left `done`.
  const stepper = page.getByRole("navigation", { name: /phase levels/i });
  await expect(stepper.locator('[data-level="done"]')).toHaveAttribute("aria-current", "step");
  expect(await getDocStatus(spec.docId)).toBe("done");
});
