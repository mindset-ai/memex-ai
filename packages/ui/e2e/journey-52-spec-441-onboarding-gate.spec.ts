// Journey 52 — spec-441: /onboarding name-capture gate for email/password signups.
//
// A fresh email/password user arrives with no display name. spec-441 restores the
// routing wall that sends them to /onboarding (name capture) before they can reach
// any authenticated surface. This journey walks the full arc: signup → email
// verification → intercepted at /onboarding → fills name → into the app.
//
// Covers:
//   ac-1 — nameless authenticated user is redirected to /onboarding, not into the app.
//   ac-2 — after submitting a name on /onboarding, the gate clears and the user reaches
//           the app. spec-646: the universal landing is Specs (via the /home redirect).
//
// (ac-6 covered the Home Canvas onboarding tracker's steps; that surface is retired on
//  this branch — Specs is the default landing — so the ac-6 assertion is dropped. The
//  identity-step-removed-by-spec-433 clamp went with the Home Canvas, deleted in spec-697;
//  the App units cover the landing.)
//
// Runs as a fresh per-test email — NOT dev@memex.ai — so the new session JWT proves
// the browser is authenticated as the signup user (spec-172 issue-1 fix applies here
// too: the dev bypass only fires on token-less requests).

import {
  test,
  expect,
  bareUrl,
  emitAcEvents,
  signupWithToken,
  completeWorkspaceSetup,
} from "./helpers/index.js";

const ACS = [
  "mindset-prod/memex-building-itself/specs/spec-441/acs/ac-1",
  "mindset-prod/memex-building-itself/specs/spec-441/acs/ac-2",
];

test.afterEach(async ({}, testInfo) => {
  if (testInfo.status === "skipped") return;
  await emitAcEvents(
    ACS,
    testInfo.status === "passed" ? "pass" : "fail",
    `packages/ui/e2e/journey-52-spec-441-onboarding-gate.spec.ts::${testInfo.title}`,
    testInfo.duration,
  );
});

test(
  "email/password signup → intercepted at /onboarding (ac-1) → gives a name → lands in the app (ac-2)",
  async ({ page, resources }) => {
    const email = resources.email("gate-newuser", "memex.ai");
    const { verificationToken } = await signupWithToken({
      email,
      password: "correct-horse-battery-staple-9",
    });

    // Real verification — stamps email_verified_at and stores the session JWT
    // client-side (acceptSession). Postmark is never contacted.
    await page.goto(
      bareUrl(`/verify-email?token=${encodeURIComponent(verificationToken)}`),
      { waitUntil: "commit" },
    );
    await expect(
      page.getByRole("heading", { name: /You're all set!/ }),
    ).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText(email)).toBeVisible();

    // Continue — the user has no display name, so spec-441's RootRedirect gate
    // intercepts and redirects to /onboarding before the app landing renders.
    await page.getByRole("button", { name: /Continue to your Memex/ }).click();

    // ac-1: nameless authenticated user is sent to /onboarding, not into the app.
    // spec-649: the new first run is the only one, so the name is given on "Set up your
    // workspace" (spec-629), together with the organisation's name.
    await expect(page).toHaveURL(/\/onboarding/, { timeout: 15_000 });

    // ac-2: once the name is given, the gate is satisfied and the user reaches the app,
    // on Getting Started in their new Memex.
    await completeWorkspaceSetup(page, { name: "Gate User", orgName: `Gate ${resources.slug("j52")}` });
    // The app shell is rendered (not the /onboarding gate) — the name gate has cleared.
    await expect(page.getByTestId("primary-nav")).toBeVisible({ timeout: 15_000 });
    await expect(page).not.toHaveURL(/\/onboarding/);
  },
);
