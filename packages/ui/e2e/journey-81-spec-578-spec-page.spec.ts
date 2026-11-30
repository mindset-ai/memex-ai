import { test, expect, tenantPath } from "./helpers/index.js";
import { seedOrgTenant, seedSpec, seedSupersede, setDocStatus } from "./helpers/retained.js";
import { installAcEmission } from "./helpers/emit-ac.js";

// spec-578 t-4 — the PR-gate journey (std-28) for the new Spec page shell.
//
// ac-13: a Spec URL opens the Spec page through the real router. Since the spec-page
// redesign that is SpecPage (one document, no lenses, no tabs); the level bar and its
// "browsing never moves the Spec" test went with the lenses.
//
// T3 still looks for the near-title sensitive and supersession banners and the ⋯ menu's
// "Flag as sensitive": the new page has neither, so it fails (reported as a regression).
const SPEC = "mindset-prod/memex-building-itself/specs/spec-578";

const T1 = "a Spec URL opens the one-document Spec page, and there is no tabbed page";
const T3 = "the new Spec page shows the sensitive and supersession warnings under the title";

installAcEmission(test, import.meta.url, {
  [T1]: [`${SPEC}/acs/ac-13`],
});


test(T1, async ({ page, resources }) => {
  const tenant = await seedOrgTenant({ slug: resources.slug("j81a") });
  const spec = await seedSpec({ memexId: tenant.memexId, title: "Two designs journey" });
  await setDocStatus({ memexId: tenant.memexId, docId: spec.docId, status: "build" });
  const url = tenantPath(tenant.namespaceSlug, tenant.memexSlug, `/specs/${spec.handle}`);

  await page.goto(url);
  await expect(page.getByRole("heading", { level: 1, name: /Two designs journey/ })).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId("spec-page")).toBeVisible({ timeout: 15_000 });
  // The phase strip marks the Spec's phase; the old pages are not routed.
  const phases = page.getByTestId("spec-control-bar").getByRole("list", { name: "Phase" });
  await expect(phases.locator('[aria-current="step"]')).toHaveText(/Build/);
  await expect(page.getByTestId("spec-map-page")).toHaveCount(0);
  await expect(page.getByRole("button", { name: /^Narrative\b/ })).toHaveCount(0);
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

  await page.goto(tenantPath(tenant.namespaceSlug, tenant.memexSlug, `/specs/${old.handle}`));
  await expect(page.getByTestId("spec-map-page")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId("superseded-by-banner")).toBeVisible();
  await expect(page.getByTestId("superseded-by-banner")).toContainText(successor.handle);
  await expect(page.getByTestId("sensitive-banner")).toHaveCount(0);

  // Flag it sensitive from the page's ⋯ menu: the warning appears under the title.
  await page.getByRole("button", { name: "Actions for Replaced spec journey" }).click();
  await page.getByRole("menuitem", { name: "Flag as sensitive" }).click();
  await expect(page.getByTestId("sensitive-banner")).toBeVisible({ timeout: 15_000 });

  await page.goto(tenantPath(tenant.namespaceSlug, tenant.memexSlug, `/specs/${successor.handle}`));
  await expect(page.getByTestId("replaces-banner")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId("replaces-banner")).toContainText(old.handle);
});
