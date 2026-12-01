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
// Navigation is path-based [per std-2].
//
// The Spec page redesign: the page has no phase controls (the coding agent moves the
// phase from a copied prompt). The gate's facts now read in the job panel's steps, and
// the move to Build is offered as the bar's "Get ready to build" prompt, shown only
// once nothing blocks it. A decision is decided through the agent too, so this journey
// resolves it over the REST surface (what the MCP tool calls). A done Spec is read top
// to bottom as the record: there is nothing to open, and nothing on the page moves it.

import { test, expect, tenantPath, seedAc, seedTask, seedOpenDecision, emitAcEvents } from "./helpers/index.js";
import {
  seedOrgTenant,
  seedSpec,
  setDocStatus,
  consolidateNarrative,
  getDocStatus,
  tenantApiUrl,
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
  const decision = await seedOpenDecision({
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

  // The job panel's steps carry the gate's sentence: keep it open.
  await page.addInitScript(() => window.localStorage.setItem("memex:spec-page:job-collapsed", "0"));
  await page.goto(
    tenantPath(tenant.namespaceSlug, tenant.memexSlug, `/specs/${spec.handle}`)
  );
  const job = page.locator("#your-job");
  const ready = page.getByTestId("spec-control-bar").getByRole("button", { name: "Copy prompt: Get ready to build" });
  // While the decision is open, the decisions blocker leads — no narrative talk.
  await expect(job).toContainText(/1 of 1 decision unresolved/, { timeout: 15_000 });
  await expect(job).not.toContainText(/text needs updating/i);
  await expect(ready).toHaveCount(0);
  await expect(page.getByText("Exercise the spec-narrative staleness gate.")).toBeVisible();

  // Resolve the decision as the agent does (the REST surface the MCP tool shares).
  const resolved = await page.request.post(
    tenantApiUrl(tenant.namespaceSlug, tenant.memexSlug, `decisions/${decision.decisionId}/resolve`),
    { data: { resolution: "Amber" }, headers: { "Content-Type": "application/json" } }
  );
  expect(resolved.ok()).toBeTruthy();

  // All decisions resolved + AC present + never consolidated → the page states the
  // staleness condition, and the move to Build is still not offered.
  await expect(job).toContainText(/the text needs updating to match the decisions/, { timeout: 15_000 });
  await expect(job.getByRole("button", { name: /^Copy prompt: / }).first()).toBeVisible();
  await expect(ready).toHaveCount(0);

  // Consolidate (what assess_spec({mode:'consolidate'}) stamps) → the live change
  // stream refreshes the doc and the staleness clears: nothing blocks, and the bar
  // offers the move to Build.
  await consolidateNarrative({ memexId: tenant.memexId, docId: spec.docId });
  await expect(job).not.toContainText(/text needs updating/i, { timeout: 15_000 });
  await expect(ready).toBeVisible({ timeout: 15_000 });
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

  // The done Spec reads as the record, top to bottom: the narrative, the tasks and
  // the criteria are all on the page, inline — nothing to open.
  const pageRoot = page.getByTestId("spec-page");
  await expect(pageRoot.locator("section#s-1")).toContainText("The whole narrative readable in place.", { timeout: 15_000 });
  await expect(pageRoot.locator("#tasks")).toContainText("Ship the read control");
  await expect(pageRoot.locator("#criteria")).toContainText("Readers read without reopening.");
  await expect(pageRoot.locator("#your-job")).toContainText("Done. This page is the record.");

  // The phase strip marks Done, and reading moved nothing: the Spec never left `done`.
  const phase = page.getByTestId("spec-control-bar").getByRole("list", { name: "Phase" });
  await expect(phase.locator('li[aria-current="step"]')).toHaveText("Done");
  expect(await getDocStatus(spec.docId)).toBe("done");
});
