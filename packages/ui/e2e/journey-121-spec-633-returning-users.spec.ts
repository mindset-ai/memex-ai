// Journey 121 — spec-633: a dormant user comes back into the new first run.
//
// Accounts are created with the release off, so they start as existing users, then aged
// through the env-gated test surface. Each sign-in goes through the real login form.

import {
  test,
  expect,
  bareUrl,
  emitAcEvents,
  makeDormant,
  readUsageEvents,
  seedSpecInMemex,
  setNewExperience,
  signupWithToken,
} from "./helpers/index.js";
import type { Page } from "@playwright/test";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-633/acs/ac-${n}`;
const PASSWORD = "correct-horse-battery-staple-9";
const LONG_AGO = new Date(0);

const JOURNEY_ACS: Record<string, number[]> = {
  "no Spec": [1, 3, 5, 7, 8],
  "with Specs": [1, 2, 5, 8],
  "recently active": [4],
};

// The dev harness otherwise signs every browser in as its dev user.
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => window.sessionStorage.setItem("memex-dev-logout", "1"));
});

test.afterEach(async ({}, testInfo) => {
  await setNewExperience(false);
  if (testInfo.status === "skipped") return;
  const group = Object.keys(JOURNEY_ACS).find((key) => testInfo.title.startsWith(key));
  await emitAcEvents(
    (JOURNEY_ACS[group ?? ""] ?? []).map(AC),
    testInfo.status === "passed" ? "pass" : "fail",
    `packages/ui/e2e/journey-121-spec-633-returning-users.spec.ts::${testInfo.title}`,
    testInfo.duration,
  );
});

async function existingAccount(email: string, days: number) {
  await setNewExperience(false);
  await signupWithToken({ email, password: PASSWORD });
  const account = await makeDormant({ email, days });
  await setNewExperience(true);
  return account;
}

async function signIn(page: Page, path: string, email: string) {
  await page.goto(bareUrl(path), { waitUntil: "commit" });
  const input = page.getByPlaceholder("you@company.com");
  await expect(input).toBeVisible({ timeout: 15_000 });
  await input.fill(email);
  await page.getByRole("button", { name: /continue/i }).click();
  const password = page.locator('input[type="password"]');
  await expect(password).toBeVisible({ timeout: 15_000 });
  await password.fill(PASSWORD);
  await page.locator('button[type="submit"]').click();
}

async function signOut(page: Page) {
  await page.evaluate(() => window.localStorage.clear());
  await page.context().clearCookies();
}

async function returningStarts(email: string) {
  const { events } = await readUsageEvents(email, LONG_AGO);
  return events.filter((event) => event.name === "experience.returning_started").length;
}

test("no Spec: signs in at a direct link, sets up a workspace and leaves the Personal Memex", async ({
  page,
  resources,
}) => {
  const email = resources.email("rt-empty", "memex.ai");
  await existingAccount(email, 45);

  await signIn(page, "/settings/integrations", email);
  await expect(page).toHaveURL(/\/onboarding/, { timeout: 15_000 });
  await expect(page.getByRole("heading", { name: "Set up your workspace" })).toBeVisible();
  await expect(page.getByText(/Welcome back/)).toBeVisible();

  const orgSlug = resources.slug("rt-acme");
  await page.getByLabel("Your name").fill("Sam Example");
  await page.getByLabel("Organization name").fill(`Acme ${orgSlug}`);
  await expect(page.getByTestId("workspace-address")).toContainText("/main");
  await page.getByRole("button", { name: "Create workspace" }).click();

  await expect(page).toHaveURL(/\/settings\/integrations/, { timeout: 20_000 });
  await expect.poll(() => returningStarts(email), { timeout: 15_000 }).toBe(1);

  await page.goto(bareUrl("/"), { waitUntil: "commit" });
  await expect(page).toHaveURL(/\/[a-z0-9-]+\/main\//, { timeout: 15_000 });
  await page.getByTitle("Switch Memex").first().click();
  const menu = page.getByTestId("memex-switcher-menu");
  await expect(menu).toContainText("Main");
  await expect(menu).not.toContainText(/personal/i);

  await signOut(page);
  await signIn(page, "/", email);
  await expect(page).toHaveURL(/\/[a-z0-9-]+\/main\//, { timeout: 15_000 });
  await expect(page.getByRole("heading", { name: "Set up your workspace" })).toHaveCount(0);
  expect(await returningStarts(email)).toBe(1);
});

test("with Specs: a direct link opens their Spec in the cut-down product", async ({ page, resources }) => {
  const email = resources.email("rt-specs", "memex.ai");
  await setNewExperience(false);
  await signupWithToken({ email, password: PASSWORD });
  const { memexId } = await makeDormant({ email, days: 45 });
  const spec = await seedSpecInMemex({ memexId, title: "Work worth keeping" });
  await makeDormant({ email, days: 45 });
  await setNewExperience(true);

  await signIn(page, "/", email);
  // They land on Home in the Memex they kept, told their work is still there.
  await expect(page).toHaveURL(/\/personal\/home$/, { timeout: 15_000 });
  await expect(page.getByRole("heading", { name: "Set up your workspace" })).toHaveCount(0);
  await expect(page.getByTestId("home-welcome-back")).toContainText("Welcome back", { timeout: 15_000 });
  const nav = page.getByTestId("primary-nav");
  await expect(nav.getByRole("link", { name: "Getting Started", exact: true })).toBeVisible({ timeout: 15_000 });
  await expect(nav.getByRole("link", { name: "Specs", exact: true })).toBeVisible();
  await expect(nav.getByRole("link", { name: "Trails", exact: true })).toHaveCount(0);
  const base = new URL(page.url()).pathname.split("/").slice(0, 3).join("/");

  await signOut(page);
  await signIn(page, `${base}/specs/${spec.handle}`, email);
  await expect(page).toHaveURL(new RegExp(`/specs/${spec.handle}`), { timeout: 15_000 });
  await expect(page.getByText("Work worth keeping").first()).toBeVisible({ timeout: 15_000 });
  expect(await returningStarts(email)).toBe(1);
});

test("recently active: signing in changes nothing", async ({ page, resources }) => {
  const email = resources.email("rt-recent", "memex.ai");
  await existingAccount(email, 5);
  await signIn(page, "/", email);
  await expect(page).toHaveURL(/\/personal\//, { timeout: 15_000 });
  await expect(page.getByRole("heading", { name: "Set up your workspace" })).toHaveCount(0);
  await page.getByTitle("Switch Memex").first().click();
  await expect(page.getByTestId("memex-switcher-menu")).toContainText(/personal/i);
  expect(await returningStarts(email)).toBe(0);
});
