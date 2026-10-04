import { test, expect, tenantPath, bareUrl, switchToEditing } from "./helpers/index.js";
import type { Page } from "@playwright/test";
import { seedOrgTenant, seedSpec, setDocStatus, getDocStatus } from "./helpers/retained.js";
import { installAcEmission } from "./helpers/emit-ac.js";

// spec-578 t-19 (dec-18) — the PR-gate journey (std-28) for moving a Spec's phase from
// the new design. Found on prod after the beta opened: the new page had no way to move
// a phase at all. It now has a "Change spec state" select on the byline; choosing a
// state opens a confirmation with the tabbed page's warnings, and only its confirm
// button moves the Spec.
const SPEC = "mindset-prod/memex-building-itself/specs/spec-578";
const T1 = "an editor moves a Spec to the next phase from the new design, and the page follows";

installAcEmission(test, import.meta.url, {
  [T1]: [`${SPEC}/acs/ac-54`],
});

async function setSwitch(page: Page, on: boolean) {
  await page.goto(bareUrl("/settings/profile"));
  const toggle = page.getByRole("switch", { name: /new design/i });
  if ((await toggle.getAttribute("aria-checked")) !== String(on)) await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", String(on));
}

test(T1, async ({ page, resources }) => {
  const tenant = await seedOrgTenant({ slug: resources.slug("j95a") });
  const spec = await seedSpec({ memexId: tenant.memexId, title: "Phase move journey" });
  await setDocStatus({ memexId: tenant.memexId, docId: spec.docId, status: "build" });

  await setSwitch(page, true);
  await page.goto(tenantPath(tenant.namespaceSlug, tenant.memexSlug, `/specs/${spec.handle}`));
  const bar = page.getByRole("navigation", { name: /phase levels/i });
  const level = (name: RegExp) => bar.getByRole("button", { name });
  await expect(level(/^Build/)).toHaveAttribute("aria-current", "step", { timeout: 15_000 });
  // The phase move is an editor call, as on the tabbed page (spec-182).
  await switchToEditing(page);

  // The editor's phase prompt sits under the level row.
  await expect(page.getByTestId("phase-handoff-line")).toContainText("Copy the Build prompt");

  // Browsing a level is still only a view: no question, the Spec stays in build.
  await level(/^Verify/).click();
  await expect(page.getByTestId("lens-verify")).toBeVisible();
  await expect(page.getByTestId("transition-sentence")).toHaveCount(0);

  // The select asks first; with no task built, it warns in the tabbed page's words.
  const select = page.getByRole("button", { name: "Change spec state" });
  await select.click();
  await page.getByRole("menuitemradio", { name: /^Verify/ }).click();
  const dialog = page.getByRole("dialog", { name: "Change spec state" });
  await expect(dialog).toContainText("Move this spec from Build to Verify?");
  await expect(dialog.getByTestId("phase-move-warnings")).toContainText("must be created and completed before Verify");
  // The confirm wears the accent, as the Detail's actions do.
  const accent = await page.evaluate(() => {
    const [r, g, b] = getComputedStyle(document.documentElement).getPropertyValue("--ch-accent").trim().split(/\s+/);
    return `rgb(${r}, ${g}, ${b})`;
  });
  const confirm = dialog.getByRole("button", { name: "Move to Verify" });
  await expect(confirm).toHaveCSS("background-color", accent);

  // Cancel leaves the Spec where it is.
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toHaveCount(0);
  expect(await getDocStatus(spec.docId)).toBe("build");

  // Confirm moves it, and the page follows: Verify is now where the Spec is.
  await select.click();
  await page.getByRole("menuitemradio", { name: /^Verify/ }).click();
  await confirm.click();
  await expect(dialog).toHaveCount(0);
  await expect(level(/^Verify/)).toHaveAttribute("aria-current", "step", { timeout: 15_000 });
  await expect(page.getByTestId("phase-handoff-line")).toContainText("Copy the Verify prompt");
  expect(await getDocStatus(spec.docId)).toBe("verify");
});
