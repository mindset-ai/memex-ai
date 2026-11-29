// Journey 46 — spec-393 (workstream D of spec-388): the full lifecycle spine.
//
// The spec-388 review found there is no single continuous draft→specify→build→
// verify→done walk, and that the build→verify hop is the weak, untested seam.
// This journey closes that: it drives ONE spec through all five phases via the
// real UI status control (PhaseTabBar + TransitionSentence), asserting the phase
// pill flips at every hop — INCLUDING the build→verify and verify→done hops that
// journey-19 (which stops at specify→build) never reaches.
//
// Kill the shared-dev@ race (spec-393 dec-4 / ac-14): the structural race the
// spec-388 review found is journeys SHARING the dev user's MEMEX/spec journeyMilestones
// state (hasSpec-style flags that bleed across the serial suite). The fix is a
// UNIQUE, per-journey org + memex + spec whose state is isolated to this test —
// which is exactly what we seed below (resources.slug → torn down in afterEach).
//
// The browser auto-auths as dev@memex.ai. So we seed the org OWNED BY dev: that
// keeps dev a member/editor of THIS unique memex (TenantLayout would redirect a
// non-member away — the very std-7 behaviour journey-45 asserts), while the
// uniqueness of the org/memex/spec is what removes the cross-journey bleed. A
// spec-645: the one Spec page moves a Spec forward from its gate box ("Move to
// <next>"), confirmed — blocked moves go deliberately, the confirmation naming what
// blocks them. The stepper marks the current phase.

import {
  test,
  expect,
  tenantPath,
  DEV_EMAIL,
  ensureUser,
  seedOrg,
  seedSpecInMemex,
  emitAcEvents,
} from "./helpers/index.js";
import type { Page } from "@playwright/test";

const ACS = [
  "mindset-prod/memex-building-itself/specs/spec-393/acs/ac-13",
  "mindset-prod/memex-building-itself/specs/spec-393/acs/ac-14",
];

test.afterEach(async ({}, testInfo) => {
  if (testInfo.status === "skipped") return;
  await emitAcEvents(
    ACS,
    testInfo.status === "passed" ? "pass" : "fail",
    `packages/ui/e2e/journey-46-spec-393-full-lifecycle.spec.ts::${testInfo.title}`,
    testInfo.duration,
  );
});

// Move the Spec forward from the gate box and confirm.
async function moveForward(page: Page): Promise<void> {
  await page.getByTestId("gate-move").click({ timeout: 15_000 });
  const dialog = page.getByTestId("phase-move-dialog");
  await dialog.getByRole("button", { name: /^Move to / }).click();
  await expect(dialog).toHaveCount(0, { timeout: 15_000 });
}

async function expectCurrentPhase(page: Page, phase: string): Promise<void> {
  await expect(
    page.getByRole("navigation", { name: /phase levels/i }).locator(`[data-level="${phase}"]`),
  ).toHaveAttribute("aria-current", "step", { timeout: 15_000 });
}

test("full lifecycle: one spec walks draft→specify→build→verify→done via the UI status control", async ({
  page,
  resources,
}) => {
  // ── A UNIQUE per-journey org + memex + spec (isolated journeyMilestones state) ─
  // Owned by dev so the auto-authed browser is a member/editor of THIS memex; the
  // per-journey uniqueness (resources.slug) is what kills the shared-state bleed.
  await ensureUser(DEV_EMAIL);
  const org = await seedOrg({ ownerEmail: DEV_EMAIL, slug: resources.slug("lifecycle") });

  const { docId, handle } = await seedSpecInMemex({
    memexId: org.memexId,
    title: "Lifecycle Walk Spec",
    purpose: "Drive this spec through every phase.",
  });
  resources.docIds.push(docId);

  await page.goto(tenantPath(org.namespaceSlug, org.memexSlug, `/specs/${handle}`), {
    waitUntil: "commit",
  });
  await expect(
    page.getByRole("heading", { level: 1, name: /Lifecycle Walk Spec/ }),
  ).toBeVisible({ timeout: 15_000 });

  await expectCurrentPhase(page, "draft");
  for (const next of ["specify", "build", "verify", "done"]) {
    await moveForward(page);
    await expectCurrentPhase(page, next);
  }
  // Closed: the Done view is the record, with its Reopen control.
  await expect(page.getByTestId("done-summary")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId("done-reopen")).toBeVisible({ timeout: 15_000 });
});
