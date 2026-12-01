// Journey 123 — spec-649: one Memex settings page, a smaller account menu, the Standards
// list, and Organisation from a Personal Memex.
//
//   - The gear beside the Memex switcher opens Memex settings and Invite teammates.
//   - Memex settings has General, Features, Members, Keys and Agent instructions tabs, in
//     ?tab=; /keys and /scaffold forward to their tabs.
//   - The account menu holds only the person's own items and help; nothing about the Memex.
//   - Organisation from a Personal Memex is a plain empty state, never "List members failed".
//   - Standards has one layout, the list.
//
// The user is the dev harness user: admin of a seeded org Memex, owner of a Personal Memex.
// Seeding goes over the env-gated test surface [std-28]; every name is made up (std-31).

import type { Page } from "@playwright/test";
import {
  test,
  expect,
  tenantPath,
  installAcEmission,
  getPersonalMemexByEmail,
  DEV_EMAIL,
  DEV_NAME,
} from "./helpers/index.js";
import { seedOrgTenant } from "./helpers/retained.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-649/acs/ac-${n}`;

const T_GEAR = "the gear opens Memex settings, whose tabs replace Memex keys and the Scaffold";
const T_MENU = "the account menu holds only the person's own items and help";
const T_PERSONAL = "Organisation from a Personal Memex shows a plain empty state";
const T_STANDARDS = "Standards shows the list, with no list/map toggle";

installAcEmission(test, import.meta.url, {
  [T_GEAR]: [AC(1), AC(9), AC(12), AC(4)],
  [T_MENU]: [AC(2), AC(13)],
  [T_PERSONAL]: [AC(2), AC(13)],
  [T_STANDARDS]: [AC(5), AC(14)],
});

test.describe.configure({ timeout: 120_000 });

const OPEN_MS = 30_000;

async function openTenant(page: Page, ns: string, mx: string, path: string) {
  await page.goto(tenantPath(ns, mx, path));
  await expect(page.getByTestId("primary-nav")).toBeVisible({ timeout: OPEN_MS });
}

test(T_GEAR, async ({ page, resources }) => {
  const tenant = await seedOrgTenant({ slug: resources.slug("j123g") });
  await openTenant(page, tenant.namespaceSlug, tenant.memexSlug, "/specs");

  // The sidebar no longer carries the Scaffold.
  await expect(page.getByTestId("primary-nav").getByRole("link", { name: "Scaffold", exact: true })).toHaveCount(0);

  await page.getByTestId("memex-gear").click();
  const gear = page.getByTestId("memex-gear-menu");
  await expect(gear.getByRole("menuitem", { name: "Invite teammates" })).toBeVisible();
  await gear.getByRole("menuitem", { name: "Invite teammates" }).click();
  const invite = page.getByRole("heading", { name: /^Invite members to / });
  await expect(invite).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(invite).toHaveCount(0);

  await page.getByTestId("memex-gear").click();
  await page.getByTestId("memex-gear-menu").getByRole("menuitem", { name: "Memex settings" }).click();
  await expect(page).toHaveURL(new RegExp(`/${tenant.namespaceSlug}/${tenant.memexSlug}/settings$`));
  const settings = page.getByTestId("memex-settings");
  await expect(settings).toHaveAttribute("data-tab", "general", { timeout: OPEN_MS });
  for (const tab of ["General", "Features", "Members", "Keys", "Agent instructions"]) {
    await expect(settings.getByRole("button", { name: tab, exact: true })).toBeVisible();
  }

  // Features: the switches, with Milestones in the same list.
  await settings.getByRole("button", { name: "Features", exact: true }).click();
  await expect(page).toHaveURL(/\?tab=features$/);
  await expect(page.getByTestId("features-settings")).toBeVisible();
  await expect(page.getByTestId("feature-row-milestones")).toBeVisible();
  await expect(page.getByTestId("milestones-switch")).toBeVisible();
  await expect(page.getByTestId("feature-switch-drift")).toBeVisible();

  // Members: the organisation's members, the dev user among them.
  await settings.getByRole("button", { name: "Members", exact: true }).click();
  await expect(page.getByTestId("members-list")).toContainText(DEV_NAME, { timeout: OPEN_MS });
  // Its Organisation link stays in this Memex (it once went to the flat /org, which
  // opened the Personal Memex's empty Organisation page instead).
  await expect(page.getByTestId("members-settings").getByRole("link", { name: "Organisation" })).toHaveAttribute(
    "href",
    `/${tenant.namespaceSlug}/${tenant.memexSlug}/org`,
  );

  // The old addresses forward to their tabs.
  await page.goto(tenantPath(tenant.namespaceSlug, tenant.memexSlug, "/keys"));
  await expect(page).toHaveURL(/\/settings\?tab=keys$/, { timeout: OPEN_MS });
  await expect(page.getByRole("heading", { name: "Emission Keys" })).toBeVisible({ timeout: OPEN_MS });

  await page.goto(tenantPath(tenant.namespaceSlug, tenant.memexSlug, "/scaffold"));
  await expect(page).toHaveURL(/\/settings\?tab=agent-instructions$/, { timeout: OPEN_MS });
  await expect(page.getByTestId("scaffold-inspect-page")).toBeVisible({ timeout: OPEN_MS });
  await expect(page.getByRole("heading", { level: 1, name: "Agent instructions" })).toBeVisible();
});

test(T_MENU, async ({ page, resources }) => {
  const tenant = await seedOrgTenant({ slug: resources.slug("j123m") });
  await openTenant(page, tenant.namespaceSlug, tenant.memexSlug, "/specs");

  await page.getByText(DEV_NAME, { exact: true }).click();
  const menu = page.getByTestId("user-menu");
  await expect(menu).toBeVisible();
  const rows = await menu.evaluate((el) =>
    Array.from(el.children)
      .map((child) => (child.getAttribute("role") === "separator" ? "|" : (child.textContent ?? "").trim()))
      // What's new shows only while there are notes; Email preview is development-only.
      .filter((row) => row !== "What's new" && row !== "Email preview"),
  );
  expect(rows).toEqual(["My profile", "Integrations", "Organisation", "|", "Docs", "Book a call", "|", "Sign out"]);
  await expect(menu.getByRole("link", { name: "Memex settings" })).toHaveCount(0);
  await expect(menu.getByRole("link", { name: "Memex keys" })).toHaveCount(0);

  await menu.getByRole("link", { name: "Organisation" }).click();
  await expect(page.getByTestId("org-config")).toBeVisible({ timeout: OPEN_MS });
  await expect(page.getByRole("heading", { level: 1, name: "Organisation" })).toBeVisible();
});

test(T_PERSONAL, async ({ page }) => {
  const personal = await getPersonalMemexByEmail(DEV_EMAIL);
  expect(personal, "the dev user's Personal Memex").not.toBeNull();
  const { namespaceSlug, memexSlug } = personal!;

  await openTenant(page, namespaceSlug, memexSlug, "/specs");
  await page.getByText(DEV_NAME, { exact: true }).click();
  await expect(page.getByTestId("user-menu").getByRole("link", { name: "Organisation" })).toHaveCount(0);
  await page.keyboard.press("Escape");

  // A typed or bookmarked address still lands somewhere plain, not on an error.
  await page.goto(tenantPath(namespaceSlug, memexSlug, "/org"));
  await expect(page.getByTestId("org-config-personal")).toBeVisible({ timeout: OPEN_MS });
  await expect(page.getByText(/List members failed/)).toHaveCount(0);

  // Memex settings → Members says the same.
  await page.goto(tenantPath(namespaceSlug, memexSlug, "/settings?tab=members"));
  await expect(page.getByTestId("members-personal-empty")).toBeVisible({ timeout: OPEN_MS });
});

test(T_STANDARDS, async ({ page, resources }) => {
  const tenant = await seedOrgTenant({ slug: resources.slug("j123s") });
  await openTenant(page, tenant.namespaceSlug, tenant.memexSlug, "/standards");
  await expect(page.getByTestId("standards-search")).toBeVisible({ timeout: OPEN_MS });
  await expect(page.getByTestId("standards-view-toggle")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "map", exact: true })).toHaveCount(0);
});
