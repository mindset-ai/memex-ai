import { test, expect, tenantPath, bareUrl } from "./helpers/index.js";
import type { Page } from "@playwright/test";
import { seedOrgTenant, seedSpec, setDocStatus } from "./helpers/retained.js";
import { installAcEmission } from "./helpers/emit-ac.js";

// spec-578 t-12 — the PR-gate journey (std-28) for the switch's two sides on a Spec page.
//
// On: the Spec opens in the new Spec view, and the root carries the new design. Off
// again: the very same Spec opens on today's tabbed page, and the root carries nothing
// (exactly as today — ac-10). The whole existing suite runs with the switch off, which
// is the other half of "both designs are covered while both exist" (ac-36).
const SPEC = "mindset-prod/memex-building-itself/specs/spec-578";
const T1 = "a Spec page follows the switch both ways: the new Spec view when on, today's tabbed page when off";

installAcEmission(test, import.meta.url, { [T1]: [`${SPEC}/acs/ac-10`, `${SPEC}/acs/ac-36`] });

async function setSwitch(page: Page, on: boolean) {
  await page.goto(bareUrl("/settings/profile"));
  const toggle = page.getByRole("switch", { name: /new design/i });
  if ((await toggle.getAttribute("aria-checked")) !== String(on)) await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", String(on));
}

test(T1, async ({ page, resources }) => {
  const tenant = await seedOrgTenant({ slug: resources.slug("j92a") });
  const spec = await seedSpec({ memexId: tenant.memexId, title: "Both designs journey", purpose: "Read either way." });
  await setDocStatus({ memexId: tenant.memexId, docId: spec.docId, status: "build" });
  const specUrl = tenantPath(tenant.namespaceSlug, tenant.memexSlug, `/specs/${spec.handle}`);

  // On: the new Spec view, the new design on the root.
  await setSwitch(page, true);
  await page.goto(specUrl);
  await expect(page.getByTestId("spec-map-page")).toBeVisible({ timeout: 15_000 });
  await expect(page.locator("html")).toHaveAttribute("data-design", "new");
  await expect(page.getByRole("navigation", { name: /phase levels/i })).toBeVisible();

  // Off: the same Spec on today's tabbed page, and nothing on the root.
  await setSwitch(page, false);
  await page.goto(specUrl);
  await expect(page.getByRole("button", { name: "Narrative", exact: true })).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId("spec-map-page")).toHaveCount(0);
  await expect(page.locator("html")).not.toHaveAttribute("data-design", /.*/);
});
