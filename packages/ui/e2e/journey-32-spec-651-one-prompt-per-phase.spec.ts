import { test, expect, tenantPath } from "./helpers/index.js";
import { seedOrgTenant, seedSpec, setDocStatus } from "./helpers/retained.js";
import { emitAcEvents } from "./helpers/emit-ac.js";

// Journey 32 (spec-651, replacing spec-287's per-posture journey): one permission
// level, one prompt per phase.
//
// spec-287 offered a different coding-agent prompt per posture in Specify — a
// "Review prompt" to the default reviewer, the "Specify prompt" to someone who had
// switched to editing — behind a "You are editing / reviewing" pill. spec-651
// removed per-Spec roles: everyone who can open a Memex can do everything on every
// Spec. So a member who neither created the Spec nor was ever promoted:
//   • sees NO posture control anywhere on the page (ac-2),
//   • sees the phase's ONE handoff prompt — never a review prompt (ac-2),
//   • can drive the Spec forward: the page offers them the forward-driving handoff
//     an editor used to get, with no promotion step first (ac-1).
// The Spec is seeded with no creator, so nothing about the viewer is special.

const SPEC651 = "mindset-prod/memex-building-itself/specs/spec-651";

const ACS_BY_TEST: Record<string, string[]> = {
  "a member sees no posture control and the phase's one prompt": [
    `${SPEC651}/acs/ac-2`,
    `${SPEC651}/acs/ac-8`,
    `${SPEC651}/acs/ac-1`,
  ],
};

test.afterEach(async ({}, testInfo) => {
  if (testInfo.status === "skipped") return;
  const refs = ACS_BY_TEST[testInfo.title];
  if (!refs) return;
  await emitAcEvents(
    refs,
    testInfo.status === "passed" ? "pass" : "fail",
    `packages/ui/e2e/journey-32-spec-651-one-prompt-per-phase.spec.ts::${testInfo.title}`,
    testInfo.duration,
  );
});

test("a member sees no posture control and the phase's one prompt", async ({ page, resources }) => {
  const tenant = await seedOrgTenant({ slug: resources.slug("j32") });
  const spec = await seedSpec({
    memexId: tenant.memexId,
    title: "One prompt per phase",
    purpose: "Exercise the single per-phase handoff for every member.",
  });
  await setDocStatus({ memexId: tenant.memexId, docId: spec.docId, status: "specify" });

  await page.addInitScript(() => window.localStorage.setItem("memex:spec-page:job-collapsed", "0"));
  await page.goto(tenantPath(tenant.namespaceSlug, tenant.memexSlug, `/specs/${spec.handle}`));

  // The page itself is the load anchor.
  await expect(page.getByTestId("spec-page")).toBeVisible({ timeout: 15_000 });

  // ── The phase's one prompt, offered straight away — no promotion first (ac-1, ac-2) ──
  // The control bar carries the phase's one copy-prompt button; in Specify it is "Work
  // through this Spec", and a member who neither created the Spec nor was promoted gets it.
  const bar = page.getByTestId("spec-control-bar");
  const phasePrompt = bar.getByRole("button", { name: "Work through this Spec", exact: true });
  await expect(phasePrompt).toBeVisible({ timeout: 15_000 });
  await expect(bar.getByTestId("copy-prompt")).toHaveCount(1);
  // The job panel's step prompts are offered to the member too.
  await expect(page.locator("#your-job").getByTestId("copy-prompt").first()).toBeVisible();

  // ── No review prompt, and no posture control anywhere (ac-2) ──
  await expect(page.getByTestId("copy-prompt").filter({ hasText: /Review/i })).toHaveCount(0);
  await expect(page.getByText(/Copy (the )?Review prompt/)).toHaveCount(0);
  await expect(page.getByText(/You are (editing|reviewing)/i)).toHaveCount(0);
  await expect(page.getByRole("menuitemradio", { name: /Editing|Reviewing/i })).toHaveCount(0);

  // The answer holds across a reload (nothing was waiting on a role fetch).
  await page.reload();
  await expect(page.getByTestId("spec-control-bar").getByRole("button", { name: "Work through this Spec", exact: true })).toBeVisible({
    timeout: 15_000,
  });
  await expect(page.getByText(/You are (editing|reviewing)/i)).toHaveCount(0);
});
