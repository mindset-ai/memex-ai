import { test, expect, tenantPath, bareUrl } from "./helpers/index.js";
import type { Page } from "@playwright/test";
import { seedOrgTenant, seedSpec, seedSupersede, setDocStatus } from "./helpers/retained.js";
import { installAcEmission } from "./helpers/emit-ac.js";

// spec-578 t-4 — the PR-gate journey (std-28) for the new Spec page shell.
//
// Two claims only a browser can make honestly:
//   * ac-13: the switch decides which page a Spec URL opens, through the real router,
//     and the tabbed page is untouched (no "Map" tab is ever added to it).
//   * ac-23: the level bar changes the view only. Clicking every level sends no
//     request that could move the Spec's phase, and the Spec is still in its phase
//     afterwards, read back from the server.
const SPEC = "mindset-prod/memex-building-itself/specs/spec-578";

const T1 = "a Spec URL opens the phase-lens page with the new design on, and the unchanged tabbed page with it off";
const T2 = "the level bar opens at the Spec's phase and browsing every level never moves the Spec";
const T3 = "the new Spec page shows the sensitive and supersession warnings under the title";

installAcEmission(test, import.meta.url, {
  [T1]: [`${SPEC}/acs/ac-13`],
  [T2]: [`${SPEC}/acs/ac-23`],
});

async function setSwitch(page: Page, on: boolean) {
  await page.goto(bareUrl("/settings/profile"));
  const toggle = page.getByRole("switch", { name: /new design/i });
  if ((await toggle.getAttribute("aria-checked")) !== String(on)) await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", String(on));
}

test(T1, async ({ page, resources }) => {
  const tenant = await seedOrgTenant({ slug: resources.slug("j81a") });
  const spec = await seedSpec({ memexId: tenant.memexId, title: "Two designs journey" });
  await setDocStatus({ memexId: tenant.memexId, docId: spec.docId, status: "build" });
  const url = tenantPath(tenant.namespaceSlug, tenant.memexSlug, `/specs/${spec.handle}`);

  // Off: the tabbed page, its sub-tabs, and no Map tab.
  await setSwitch(page, false);
  await page.goto(url);
  await expect(page.getByRole("heading", { level: 1, name: /Two designs journey/ })).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole("button", { name: /^Narrative\b/ })).toBeVisible();
  await expect(page.getByRole("button", { name: /^Map\b/ })).toHaveCount(0);
  await expect(page.getByTestId("spec-map-page")).toHaveCount(0);

  // On: the same URL opens the phase-lens page, with no tabbed sub-tab bar.
  await setSwitch(page, true);
  await page.goto(url);
  await expect(page.getByTestId("spec-map-page")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole("navigation", { name: /phase levels/i })).toBeVisible();
  await expect(page.getByRole("button", { name: /^Narrative\b/ })).toHaveCount(0);
});

test(T2, async ({ page, resources }) => {
  const tenant = await seedOrgTenant({ slug: resources.slug("j81b") });
  const spec = await seedSpec({ memexId: tenant.memexId, title: "Level bar journey" });
  await setDocStatus({ memexId: tenant.memexId, docId: spec.docId, status: "build" });
  await setSwitch(page, true);
  await page.goto(tenantPath(tenant.namespaceSlug, tenant.memexSlug, `/specs/${spec.handle}`));

  const bar = page.getByRole("navigation", { name: /phase levels/i });
  const level = (name: RegExp) => bar.getByRole("button", { name });
  await expect(level(/^Build/)).toHaveAttribute("aria-current", "step", { timeout: 15_000 });
  await expect(page.getByTestId("lens-build")).toBeVisible();

  // Record every write the level bar could cause. The presence heartbeat and
  // telemetry are the page's own background traffic, not phase moves. Only the
  // app's own host counts: third-party analytics (GA's collect) is not Memex's server.
  const appHost = new URL(bareUrl("/")).hostname;
  const writes: string[] = [];
  let appRequests = 0;
  page.on("request", (req) => {
    const u = req.url();
    if (new URL(u).hostname === appHost) appRequests += 1;
    if (req.method() === "GET" || new URL(u).hostname !== appHost) return;
    if (!/\/presence|\/telemetry/.test(u)) writes.push(`${req.method()} ${u}`);
  });

  for (const [name, lens] of [
    [/^Draft/, "specify"],
    [/^Specify/, "specify"],
    [/^Verify/, "verify"],
    [/^Done/, "done"],
    [/^Build/, "build"],
  ] as const) {
    await level(name).click();
    await expect(page.getByTestId(`lens-${lens}`)).toBeVisible();
    await expect(level(/^Build/)).toHaveAttribute("aria-current", "step");
  }
  expect(writes).toEqual([]);

  // Read the phase back from the server: still build. The reload's own reads also
  // prove the listener sees the app's host, so the empty list above is an observation.
  await page.reload();
  await expect(level(/^Build/)).toHaveAttribute("aria-current", "step", { timeout: 15_000 });
  expect(appRequests).toBeGreaterThan(0);
});

// spec-578 issue-3 (PR #752 post-merge review): the first version of the page dropped the
// near-title warnings the tabbed page shows. Sensitive is set through the page's own Spec
// bar (a real flow); supersession is MCP-only by design, so it is seeded through the
// real supersedeSpec service.
test(T3, async ({ page, resources }) => {
  const tenant = await seedOrgTenant({ slug: resources.slug("j81c") });
  const old = await seedSpec({ memexId: tenant.memexId, title: "Replaced spec journey" });
  const successor = await seedSpec({ memexId: tenant.memexId, title: "Successor spec journey" });
  await seedSupersede({ memexId: tenant.memexId, docId: old.docId, supersededByDocId: successor.docId });
  await setSwitch(page, true);

  await page.goto(tenantPath(tenant.namespaceSlug, tenant.memexSlug, `/specs/${old.handle}`));
  await expect(page.getByTestId("spec-map-page")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId("superseded-by-banner")).toBeVisible();
  await expect(page.getByTestId("superseded-by-banner")).toContainText(successor.handle);
  await expect(page.getByTestId("sensitive-banner")).toHaveCount(0);

  // Flag it sensitive from the new page's Spec bar: the warning appears under the title.
  await page.getByRole("button", { name: "Flag as sensitive" }).click();
  await expect(page.getByTestId("sensitive-banner")).toBeVisible({ timeout: 15_000 });

  await page.goto(tenantPath(tenant.namespaceSlug, tenant.memexSlug, `/specs/${successor.handle}`));
  await expect(page.getByTestId("replaces-banner")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId("replaces-banner")).toContainText(old.handle);
});
