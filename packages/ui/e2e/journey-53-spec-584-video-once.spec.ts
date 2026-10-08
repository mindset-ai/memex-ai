// Journey 53 — spec-584: the simple first run. Intro video once, then your own Memex.
//
// Supersedes spec-507's "a new user never meets the video" journey. spec-584 brings
// the video back as a shown-ONCE first surface (stamped on view, dec-1), so the guard
// worth having now is the full first-run shape plus the ways it could regress into
// spec-444's per-session wall:
//
//   1. a brand-new signup lands on /welcome after the name step (ac-1);
//   2. its single exit, "Continue to Memex", lands on their own personal Memex —
//      never the featured building-itself Memex (ac-3, ac-4);
//   3. going back to the bare origin does NOT show the video again (ac-2 — the
//      re-wall spec-507 removed must stay removed);
//   4. a flat-route deep link is never walled (spec-507's FlatShell guard, kept);
//   5. the account menu still reaches the video on purpose (ac-5).
//
// Covers (verified via emitAcEvents at the end): spec-584 ac-1..ac-5.

import {
  test,
  expect,
  bareUrl,
  emitAcEvents,
  signupWithToken,
} from "./helpers/index.js";

const ACS = [1, 2, 3, 4, 5].map(
  (n) => `mindset-prod/memex-building-itself/specs/spec-584/acs/ac-${n}`,
);

test.afterEach(async ({}, testInfo) => {
  if (testInfo.status === "skipped") return;
  await emitAcEvents(
    ACS,
    testInfo.status === "passed" ? "pass" : "fail",
    `packages/ui/e2e/journey-53-spec-584-video-once.spec.ts::${testInfo.title}`,
    testInfo.duration,
  );
});

test("a new user sees the intro video once, then lands in their own Memex", async ({
  page,
  resources,
}) => {
  const email = resources.email("video-once", "memex.ai");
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
  await page.getByRole("button", { name: /Continue to your Memex/ }).click();

  await expect(page).toHaveURL(/\/onboarding/, { timeout: 15_000 });
  await expect(async () => {
    await page.getByPlaceholder("Your display name").fill("Video Once User");
    await expect(page.getByRole("button", { name: /^Continue$/ })).toBeEnabled({
      timeout: 2_000,
    });
  }).toPass({ timeout: 15_000 });
  await page.getByRole("button", { name: /^Continue$/ }).click();

  // ── 1. ac-1: the first surface after the name step is the intro video. ────────
  await expect(page).toHaveURL(/\/welcome(\?|#|$)/, { timeout: 30_000 });
  // Assert on the heading (plain DOM text) rather than the <video> box — its src is a
  // real external GCS asset the cold e2e env may not fetch, leaving zero dimensions.
  await expect(page.getByRole("heading", { name: /Let's dive in/ })).toBeVisible({
    timeout: 15_000,
  });
  await expect(page.getByTestId("welcome-video-player")).toBeAttached();
  await expect(page.getByTestId("welcome-video-skip")).toHaveCount(0);
  await expect(page.getByTestId("welcome-video-close")).toHaveCount(0);

  // ── 2. ac-3 / ac-4: the single exit lands on their OWN personal Memex. ────────
  const exit = page.getByTestId("welcome-video-back");
  await expect(exit).toHaveText(/Continue to Memex/);
  await exit.click();
  await expect(page).toHaveURL(/\/personal\/trails(\?|#|$)/, { timeout: 15_000 });
  await expect(page).not.toHaveURL(/memex-building-itself/);
  await expect(page.getByTestId("primary-nav")).toBeVisible({ timeout: 15_000 });

  // ── 3. ac-2: back at the bare origin, the video does NOT come back. ───────────
  // Record the trail from here on, so a bounce through /welcome and back would fail
  // even though the final URL looked right.
  const visited: string[] = [];
  page.on("framenavigated", (frame) => {
    if (frame === page.mainFrame()) visited.push(frame.url());
  });
  await page.goto(bareUrl("/"), { waitUntil: "commit" });
  await expect(page).toHaveURL(/\/personal\/trails(\?|#|$)/, { timeout: 15_000 });

  // ── 4. The flat-route deep link is never walled (spec-507's FlatShell guard). ──
  await page.goto(bareUrl("/settings/integrations"), { waitUntil: "commit" });
  await expect(page).toHaveURL(/\/settings\/integrations/, { timeout: 15_000 });
  expect(
    visited.filter((u) => u.includes("/welcome")),
    `unexpected /welcome redirect after the first view: ${visited.join(" → ")}`,
  ).toEqual([]);

  // ── 5. ac-5: the account menu still reaches the video on purpose. ─────────────
  // Assert the entry's href directly rather than driving the popup, whose close
  // re-render races the SPA Link navigation.
  await page.getByRole("button", { name: /Video Once User/ }).click();
  const watchEntry = page.getByTestId("user-menu-watch-video");
  await expect(watchEntry).toBeVisible();
  await expect(watchEntry).toHaveAttribute("href", "/welcome");
});
