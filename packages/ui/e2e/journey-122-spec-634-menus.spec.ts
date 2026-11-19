// Journey 122 — spec-634 issues 1, 6 and 7: the sidebar and the account menu.
//
//   issue-1 (ac-2): a new-experience user never sees the Getting started card, and its
//                   shown event never fires for them; an existing user still gets it.
//   issue-6 (ac-3): nothing in the app offers the desktop download, for anyone.
//   issue-7 (ac-4): the account menu has Docs, opening memex.ai/docs in a new tab, and no
//                   intro-video entry, for everyone.
//
// The new user signs up cold and sets up a workspace through the real screens, with the
// release switch on (and always restored). The existing user is the dev harness user in a
// seeded org Memex, with the switch off.

import type { Page } from "@playwright/test";
import {
  test,
  expect,
  bareUrl,
  installAcEmission,
  readUsageEvents,
  setNewExperience,
  signupWithToken,
  tenantPath,
  DEV_NAME,
} from "./helpers/index.js";
import { seedOrgTenant } from "./helpers/retained.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-634/acs/ac-${n}`;
const PASSWORD = "correct-horse-battery-staple-9";
const T_NEW = "new user: no Getting started card anywhere, and the menu offers Docs but no desktop app";
const T_EXISTING = "existing user: keeps the card without its desktop row, and the menu offers Docs";

installAcEmission(test, import.meta.url, {
  [T_NEW]: [AC(2), AC(3), AC(4)],
  [T_EXISTING]: [AC(2), AC(3), AC(4)],
});

test.describe.configure({ timeout: 150_000 });
test.afterEach(async () => {
  await setNewExperience(false);
});

/** The account menu's contract for every user after spec-634. */
async function expectMenu(page: Page, name: string) {
  await page.getByText(name, { exact: true }).click();
  const docs = page.getByTestId("user-menu-docs");
  await expect(docs).toBeVisible();
  await expect(docs).toHaveText("Docs");
  await expect(docs).toHaveAttribute("href", "https://memex.ai/docs");
  await expect(docs).toHaveAttribute("target", "_blank");
  await expect(docs).toHaveAttribute("rel", "noopener noreferrer");
  await expect(page.getByTestId("user-menu-watch-video")).toHaveCount(0);
  await expect(page.getByTestId("user-menu-download-app")).toHaveCount(0);
  await expect(page.getByText(/intro video/i)).toHaveCount(0);
  await expect(page.getByText(/desktop app/i)).toHaveCount(0);
  await expect(page.locator('a[href*="memex.ai/download"]')).toHaveCount(0);
  await expect(page.getByTestId("user-menu-book-a-call")).toBeVisible();

  // Docs opens a new tab on the docs site, leaving the app where it was.
  const appUrl = page.url();
  const popupPromise = page.context().waitForEvent("page");
  await docs.click();
  const popup = await popupPromise;
  expect(popup.url()).toContain("memex.ai/docs");
  await popup.close();
  expect(page.url()).toBe(appUrl);
}

test(T_NEW, async ({ page, resources }) => {
  await setNewExperience(true);
  const email = resources.email("j122-new", "memex.ai");
  const { verificationToken } = await signupWithToken({ email, password: PASSWORD });
  const since = new Date();
  // Docs points off-site; the cold env has no network, so answer it locally.
  await page.context().route("https://memex.ai/docs**", (route) =>
    route.fulfill({ status: 200, contentType: "text/html", body: "<title>Docs</title>" }),
  );

  await page.goto(bareUrl(`/verify-email?token=${encodeURIComponent(verificationToken)}`), {
    waitUntil: "commit",
  });
  await expect(page.getByRole("heading", { name: /You're all set!/ })).toBeVisible({ timeout: 15_000 });
  await page.getByRole("button", { name: /Continue to your Memex/ }).click();
  await expect(page).toHaveURL(/\/onboarding/, { timeout: 15_000 });
  await page.getByLabel("Your name").fill("Sam Menus");
  await page.getByLabel("Organization name").fill(`Menus ${resources.slug("j122")}`);
  await page.getByRole("button", { name: "Create workspace" }).click();
  await expect(page).toHaveURL(/\/[a-z0-9-]+\/main\/home$/, { timeout: 20_000 });
  const [namespace, memex] = new URL(page.url()).pathname.split("/").filter(Boolean);

  // issue-1: no card on Home, nor on the other pages a new user can reach.
  await expect(page.getByTestId("primary-nav")).toBeVisible({ timeout: 15_000 });
  for (const path of ["/home", "/specs", "/standards"]) {
    await page.goto(tenantPath(namespace!, memex!, path));
    await expect(page.getByTestId("primary-nav")).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId("getting-started-card")).toHaveCount(0);
  }

  await expectMenu(page, "Sam Menus");

  // issue-1: the card's events never fired for this user.
  const { events } = await readUsageEvents(email, since);
  expect(events.filter((event) => event.name.startsWith("getting_started.")).map((e) => e.name)).toEqual([]);
});

test(T_EXISTING, async ({ page, resources }) => {
  await setNewExperience(false);
  await page.context().route("https://memex.ai/docs**", (route) =>
    route.fulfill({ status: 200, contentType: "text/html", body: "<title>Docs</title>" }),
  );
  // A clean device, so no earlier dismissal hides the card.
  await page.addInitScript(() => {
    for (const key of Object.keys(window.localStorage)) {
      if (key.startsWith("memex.gettingStarted.")) window.localStorage.removeItem(key);
    }
  });
  const tenant = await seedOrgTenant({ slug: resources.slug("j122-existing") });
  await page.goto(tenantPath(tenant.namespaceSlug, tenant.memexSlug, "/specs"));
  await expect(page.getByTestId("primary-nav")).toBeVisible({ timeout: 30_000 });

  // issue-1: today's behaviour holds — the card is there. issue-6: without its desktop row.
  const card = page.getByTestId("getting-started-card");
  await expect(card).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId("getting-started-call-row")).toBeVisible();
  await expect(page.getByTestId("getting-started-app-row")).toHaveCount(0);
  await expect(card.getByText(/desktop app/i)).toHaveCount(0);

  await expectMenu(page, DEV_NAME);
});
