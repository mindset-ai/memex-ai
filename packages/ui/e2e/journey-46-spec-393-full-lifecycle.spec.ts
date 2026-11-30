// Journey 46 — spec-393 (workstream D of spec-388): the full lifecycle spine.
//
// The spec-388 review found there is no single continuous draft→specify→build→
// verify→done walk, and that the build→verify hop is the weak, untested seam.
// This journey closes that: it walks ONE spec through all five phases and asserts
// what the Spec page shows in each — INCLUDING the build→verify and verify→done hops
// that journey-19 (which stops at specify→build) never reaches.
//
// The redesigned Spec page has no phase-move control: the coding agent moves the phase
// through the copied prompts, after asking the person. So the moves go through the
// env-gated test surface (setDocStatus → the real updateDocStatus service), and the
// journey asserts the page: the phase strip marks the phase (Draft reads as Specify),
// the job panel names the phase's job, and the bar offers that phase's one prompt.
//
// Kill the shared-dev@ race (spec-393 dec-4 / ac-14): the structural race the
// spec-388 review found is journeys SHARING the dev user's MEMEX/spec journeyMilestones
// state (hasSpec-style flags that bleed across the serial suite). The fix is a
// UNIQUE, per-journey org + memex + spec whose state is isolated to this test —
// which is exactly what we seed below (resources.slug → torn down in afterEach).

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
import { setDocStatus } from "./helpers/retained.js";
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

const PHASES: { status: string; shown: string; job: RegExp; prompt: string | null }[] = [
  { status: "draft", shown: "Specify", job: /agree what gets built/, prompt: "Work through this Spec" },
  { status: "specify", shown: "Specify", job: /agree what gets built/, prompt: "Work through this Spec" },
  { status: "build", shown: "Build", job: /let your agent build it/, prompt: "Build this Spec" },
  { status: "verify", shown: "Verify", job: /check it really works/, prompt: "Verify this Spec" },
  { status: "done", shown: "Done", job: /This page is the record/, prompt: null },
];

async function expectPhase(page: Page, p: (typeof PHASES)[number]): Promise<void> {
  const strip = page.getByTestId("spec-control-bar").getByRole("list", { name: "Phase" });
  await expect(strip.locator('li[aria-current="step"]')).toHaveText(p.shown, { timeout: 15_000 });
  await expect(page.locator("#your-job-h")).toContainText(p.job);
  const bar = page.getByTestId("spec-control-bar");
  if (p.prompt) await expect(bar.getByRole("button", { name: `Copy prompt: ${p.prompt}` })).toBeVisible();
  else await expect(bar.getByTestId("copy-prompt")).toHaveCount(0);
}

test("full lifecycle: one spec walks draft→specify→build→verify→done, and the Spec page follows each phase", async ({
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
  await page.addInitScript(() => window.localStorage.setItem("memex:spec-page:job-collapsed", "0"));

  await page.goto(tenantPath(org.namespaceSlug, org.memexSlug, `/specs/${handle}`), {
    waitUntil: "commit",
  });
  await expect(
    page.getByRole("heading", { level: 1, name: /Lifecycle Walk Spec/ }),
  ).toBeVisible({ timeout: 15_000 });

  await expectPhase(page, PHASES[0]);
  for (const p of PHASES.slice(1)) {
    await setDocStatus({ memexId: org.memexId, docId, status: p.status });
    // The open page follows the move live; a reload then reads the same.
    await expectPhase(page, p);
    await page.reload();
    await expectPhase(page, p);
  }
  // Closed: the page is the record, and reopening is handed to the agent.
  await expect(page.getByRole("button", { name: /^Copy prompt: .*[Rr]eopen/ })).toBeVisible();
});
