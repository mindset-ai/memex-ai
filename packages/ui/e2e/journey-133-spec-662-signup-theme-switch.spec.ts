// Journey 133 — spec-662: a newcomer picks light or dark while setting up, and it sticks.
//
// Through the real screens, in a fresh browser: the sign-in form starts light (dec-4) and
// carries no switch (dec-5); "Set up your workspace" (name, organisation, Memex) shows the
// light/dark switch reading light; flipping it turns the page dark at once; and the app
// they land in, and a reload of it, stay dark. The verification email is the one step a
// browser cannot read, so its token
// comes from the env-gated test surface, as in journey-130. No raw SQL (std-28).

import type { Page } from "@playwright/test";
import { test, expect, bareUrl, emitAcEvents, issueVerificationToken } from "./helpers/index.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-662/acs/ac-${n}`;
const PASSWORD = "correct-horse-battery-staple-9";
const FILE = "packages/ui/e2e/journey-133-spec-662-signup-theme-switch.spec.ts";

test.describe.configure({ timeout: 120_000 });

// Sign-ups are limited per address (AUTH_LIMITS.signup); give each newcomer its own, as
// journey-130 does. The dev harness otherwise signs a token-less browser in as its dev user.
const newcomerAddress = () =>
  `10.${Array.from({ length: 3 }, () => Math.floor(Math.random() * 254) + 1).join(".")}`;

test.beforeEach(async ({ page, context }) => {
  await context.setExtraHTTPHeaders({ "x-forwarded-for": newcomerAddress() });
  await page.addInitScript(() => {
    try {
      window.sessionStorage.setItem("memex-dev-logout", "1");
    } catch {
      // Without storage the sign-in screen does not show and the first assertion says so.
    }
  });
});

test.afterEach(async ({}, testInfo) => {
  if (testInfo.status === "skipped") return;
  await emitAcEvents(
    [1, 2, 4, 8, 11, 12].map(AC),
    testInfo.status === "passed" ? "pass" : "fail",
    `${FILE}::${testInfo.title}`,
    testInfo.duration,
  );
});

const html = (page: Page) => page.locator("html");
const themeSwitch = (page: Page) => page.getByRole("switch", { name: "Dark mode" });

test("a newcomer starts light, switches to dark on Set up your workspace, and the app stays dark", async ({
  page,
  resources,
}) => {
  const email = resources.email("j133-theme", "memex.ai");

  // ── A fresh browser starts light; the sign-in form has no switch (dec-5) ────
  await page.goto(bareUrl("/login"));
  const input = page.getByPlaceholder("you@company.com");
  await expect(input).toBeVisible({ timeout: 15_000 });
  await expect(html(page)).toHaveClass(/\blight\b/);
  await expect(themeSwitch(page)).toHaveCount(0);
  await input.fill(email);
  await page.getByRole("button", { name: /continue/i }).click();
  await expect(page.getByRole("heading", { name: /^sign up$/i })).toBeVisible({ timeout: 15_000 });
  await expect(themeSwitch(page)).toHaveCount(0);
  await page.locator('input[type="password"]').fill(PASSWORD);
  await page.locator('button[type="submit"]').click();
  await expect(page.getByRole("heading", { name: "Confirm your email" })).toBeVisible({ timeout: 15_000 });

  // ── Verify; "Set up your workspace" shows the switch, reading light ─────────
  const verification = await issueVerificationToken(email);
  await page.goto(bareUrl(`/verify-email?token=${encodeURIComponent(verification)}`), { waitUntil: "commit" });
  await expect(page.getByRole("heading", { name: /You're all set!/ })).toBeVisible({ timeout: 15_000 });
  await page.getByRole("button", { name: /Continue to your Memex/ }).click();

  await expect(page.getByRole("heading", { name: "Set up your workspace" })).toBeVisible({ timeout: 15_000 });
  await expect(themeSwitch(page)).toBeVisible();
  await expect(themeSwitch(page)).toHaveAttribute("aria-checked", "false");
  await expect(html(page)).toHaveClass(/\blight\b/);

  // ── Flip it: the page turns dark at once ────────────────────────────────────
  await themeSwitch(page).click();
  await expect(themeSwitch(page)).toHaveAttribute("aria-checked", "true");
  await expect(html(page)).toHaveClass(/\bdark\b/);
  await expect(html(page)).not.toHaveClass(/\blight\b/);

  await page.getByLabel("Your name").fill("Sam Example");
  await page.getByLabel("Organization name").fill(`Lumen ${resources.slug("j133")}`);
  await page.getByRole("button", { name: "Create workspace" }).click();

  // ── The app they land in is dark, and stays dark after a reload ─────────────
  await expect(page).toHaveURL(/\/[a-z0-9-]+\/main\/home$/, { timeout: 20_000 });
  await expect(page.getByTestId("primary-nav")).toBeVisible({ timeout: 15_000 });
  await expect(html(page)).toHaveClass(/\bdark\b/);
  await expect(page.getByTitle("Switch to light mode")).toBeVisible(); // the sidebar button agrees
  await page.reload();
  await expect(page.getByTestId("primary-nav")).toBeVisible({ timeout: 15_000 });
  await expect(html(page)).toHaveClass(/\bdark\b/);
  await expect(html(page)).not.toHaveClass(/\blight\b/);
});
