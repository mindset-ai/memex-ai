import type { Page } from "@playwright/test";
import { test, expect, tenantPath, installAcEmission } from "./helpers/index.js";
import { seedOrgTenant, seedSpec } from "./helpers/retained.js";
import { seedIssue, setNewExperience } from "./helpers/seed.js";

// Journey 120 (spec-630): a Memex that starts with most features off. Seeding goes over
// the env-gated test surface [per std-28]; the sidebar is watched live, with no reload,
// so these runs also prove the bus-to-sidebar path. Every name is made up (std-31).

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-630/acs/ac-${n}`;

const T_APPEARS = "a cut-down Memex starts minimal and features appear as content and milestones arrive";
const T_SETTINGS = "an admin switches features in Features and a direct visit explains an empty page";
const T_EXISTING = "an existing Memex keeps its full sidebar and shows its features as on";

installAcEmission(test, import.meta.url, {
  [T_APPEARS]: [AC(2), AC(7), AC(10)],
  [T_SETTINGS]: [AC(3), AC(12)],
  [T_EXISTING]: [AC(4), AC(13)],
});

test.describe.configure({ timeout: 120_000 });
// The release switch is read live and every other journey runs with it off.
test.beforeEach(async () => {
  await setNewExperience(true);
});
test.afterEach(async () => {
  await setNewExperience(false);
});
test.use({ viewport: { width: 1600, height: 1000 } });

const API_URL = process.env.E2E_API_URL ?? `http://localhost:${process.env.E2E_SERVER_PORT ?? 8090}`;
const OPEN_MS = 30_000;
const LIVE_MS = 15_000;

async function memexFeatures(memexId: string, op: "cut-down" | "agent-document" | "verified-ac") {
  const res = await fetch(`${API_URL}/api/__test__/memex-features`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ memexId, op }),
  });
  expect(res.ok).toBe(true);
}

const nav = (page: Page) => page.getByTestId("primary-nav");
const item = (page: Page, name: string) => nav(page).getByRole("link", { name, exact: true });

async function open(page: Page, namespace: string, memex: string, path: string) {
  await page.goto(tenantPath(namespace, memex, path));
  await expect(item(page, "Specs")).toBeVisible({ timeout: OPEN_MS });
}

test(T_APPEARS, async ({ page, resources }) => {
  const tenant = await seedOrgTenant({ slug: resources.slug("j120a") });
  await memexFeatures(tenant.memexId, "cut-down");
  const spec = await seedSpec({ memexId: tenant.memexId, title: "Harbour dashboard" });

  await open(page, tenant.namespaceSlug, tenant.memexSlug, "/specs");
  await expect(nav(page).getByTestId("more-features-link")).toBeVisible({ timeout: OPEN_MS });
  await expect(item(page, "Standards")).toBeVisible();
  for (const name of ["Trails", "Skills", "Inbox", "QA Reports", "Pulse", "Insights", "Scaffold"]) {
    await expect(item(page, name)).toHaveCount(0);
  }
  await expect(nav(page).getByText("In-boxes")).toHaveCount(0);

  await seedIssue({ memexId: tenant.memexId, docId: spec.docId, title: "Tide table is stale", type: "bug" });
  // spec-648: Drift and Build Issues are one Inbox item, shown once either is on.
  await expect(item(page, "Inbox")).toBeVisible({ timeout: LIVE_MS });

  await memexFeatures(tenant.memexId, "agent-document");
  await expect(item(page, "Trails")).toBeVisible({ timeout: LIVE_MS });
  await expect(item(page, "Skills")).toBeVisible({ timeout: LIVE_MS });

  await memexFeatures(tenant.memexId, "verified-ac");
  await expect(item(page, "Pulse")).toBeVisible({ timeout: LIVE_MS });
  await expect(item(page, "Insights")).toBeVisible({ timeout: LIVE_MS });
});

test(T_SETTINGS, async ({ page, resources }) => {
  const tenant = await seedOrgTenant({ slug: resources.slug("j120b") });
  await memexFeatures(tenant.memexId, "cut-down");

  await open(page, tenant.namespaceSlug, tenant.memexSlug, "/specs");
  await nav(page).getByTestId("more-features-link").click();
  await expect(page.getByTestId("features-settings")).toBeVisible({ timeout: OPEN_MS });
  await expect(page.getByTestId("feature-row-specs-status")).toHaveText("Always on");

  const drift = page.getByTestId("feature-switch-drift");
  await expect(drift).toHaveAttribute("aria-checked", "false");
  await drift.click();
  await expect(drift).toHaveAttribute("aria-checked", "true");
  await expect(page.getByTestId("feature-row-drift-status")).toContainText("administrator");
  await expect(item(page, "Inbox")).toBeVisible();
  await drift.click();
  await expect(drift).toHaveAttribute("aria-checked", "false");
  await expect(item(page, "Inbox")).toHaveCount(0);

  await page.goto(tenantPath(tenant.namespaceSlug, tenant.memexSlug, "/qa-reports"));
  const notice = page.getByTestId("feature-off-notice");
  await expect(notice).toBeVisible({ timeout: OPEN_MS });
  await expect(notice).toContainText("QA Reports is switched off");
  await page.getByTestId("feature-off-turn-on").click();
  await expect(notice).toHaveCount(0);
  await expect(item(page, "QA Reports")).toBeVisible();
});

test(T_EXISTING, async ({ page, resources }) => {
  const tenant = await seedOrgTenant({ slug: resources.slug("j120c") });

  await open(page, tenant.namespaceSlug, tenant.memexSlug, "/specs");
  for (const name of ["Trails", "Skills", "Inbox", "QA Reports", "Pulse", "Insights", "Scaffold"]) {
    await expect(item(page, name)).toBeVisible({ timeout: OPEN_MS });
  }
  await expect(nav(page).getByTestId("more-features-link")).toHaveCount(0);

  await page.goto(tenantPath(tenant.namespaceSlug, tenant.memexSlug, "/settings"));
  await expect(page.getByTestId("feature-switch-trails")).toHaveAttribute("aria-checked", "true", { timeout: OPEN_MS });
  await expect(page.getByTestId("milestones-switch")).toBeVisible();
});
