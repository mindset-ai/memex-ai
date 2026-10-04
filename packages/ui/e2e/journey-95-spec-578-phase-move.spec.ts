import { test, expect, tenantPath, bareUrl, switchToEditing } from "./helpers/index.js";
import type { Page } from "@playwright/test";
import { seedOrgTenant, seedSpec, setDocStatus, getDocStatus } from "./helpers/retained.js";
import { installAcEmission } from "./helpers/emit-ac.js";

// spec-578 t-19 (dec-18) — the PR-gate journey (std-28) for moving a Spec's phase from
// the new design. Found on prod after the beta opened: the new page had no way to move
// a phase at all. It now mounts the tabbed page's own TransitionSentence: browsing the
// next level asks the question, and only Yes moves the Spec.
const SPEC = "mindset-prod/memex-building-itself/specs/spec-578";
const T1 = "an editor moves a Spec to the next phase from the new design, and the page follows";

installAcEmission(test, import.meta.url, {
  [T1]: [`${SPEC}/acs/ac-53`],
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

  // Browsing Verify asks; with no task built, it says what blocks the move first.
  await level(/^Verify/).click();
  const sentence = page.getByTestId("level-row").getByTestId("transition-sentence");
  await expect(sentence).toContainText("Move this spec anyway?");
  // Yes and No wear the accent, as the Detail's actions do: Yes filled, No outlined.
  const accent = await page.evaluate(() => {
    const [r, g, b] = getComputedStyle(document.documentElement).getPropertyValue("--ch-accent").trim().split(/\s+/);
    return `rgb(${r}, ${g}, ${b})`;
  });
  await expect(sentence.getByRole("button", { name: "Yes" })).toHaveCSS("background-color", accent);
  await expect(sentence.getByRole("button", { name: "No" })).toHaveCSS("border-top-color", accent);
  // No leaves the Spec where it is and returns to its level.
  await sentence.getByRole("button", { name: "No" }).click();
  await expect(level(/^Build/)).toHaveAttribute("aria-pressed", "true");
  expect(await getDocStatus(spec.docId)).toBe("build");

  // Yes moves it, and the page follows: Verify is now where the Spec is.
  await level(/^Verify/).click();
  await sentence.getByRole("button", { name: "Yes" }).click();
  await expect(level(/^Verify/)).toHaveAttribute("aria-current", "step", { timeout: 15_000 });
  await expect(page.getByTestId("lens-verify")).toBeVisible();
  await expect(page.getByTestId("phase-handoff-line")).toContainText("Copy the Verify prompt");
  expect(await getDocStatus(spec.docId)).toBe("verify");
});
