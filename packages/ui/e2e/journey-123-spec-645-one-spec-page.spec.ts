import { test, expect, tenantPath, bareUrl } from "./helpers/index.js";
import { getDocStatus, seedOrgTenant, seedSpec, setDocStatus } from "./helpers/retained.js";
import { installAcEmission } from "./helpers/emit-ac.js";

// spec-645 — the PR-gate journey (std-28) for the one Spec page.
//
// Through the real router and server:
//   * every browser gets the same page: no new-design switch in My profile, and a
//     stored "off" choice is ignored and dropped (ac-1, ac-9);
//   * the header has an Ask button, one ⋯ menu holding every Spec action, one
//     "Copy <phase> prompt" button and no posture control (ac-2, ac-8);
//   * the assistant column is closed when the page opens and Ask opens it (ac-4);
//
// The redesigned Spec page (spec-page/SpecPage) has no phase-move controls and no Build
// map, so the stepper/gate-box test (ac-6, ac-7) and the Build-groups/drawer test (ac-3)
// were removed with them.
const SPEC = "mindset-prod/memex-building-itself/specs/spec-645";
const T1 = "every browser gets the one Spec page: no design switch, and a stored choice is ignored and dropped";
const T2 = "the header has Ask, one ⋯ menu with every Spec action, one Copy-prompt button and no posture control; the assistant opens only from Ask";

installAcEmission(test, import.meta.url, {
  [T1]: [`${SPEC}/acs/ac-1`, `${SPEC}/acs/ac-9`, `${SPEC}/acs/ac-5`],
  [T2]: [`${SPEC}/acs/ac-2`, `${SPEC}/acs/ac-4`, `${SPEC}/acs/ac-8`],
});

test(T1, async ({ page, resources }) => {
  const tenant = await seedOrgTenant({ slug: resources.slug("j123a") });
  const spec = await seedSpec({ memexId: tenant.memexId, title: "One page journey" });

  await page.goto(bareUrl("/settings/profile"));
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole("switch", { name: /new design/i })).toHaveCount(0);

  // A browser that chose "off" for the old switch still gets the one page, and the
  // stored choice is gone after load.
  await page.evaluate(() => localStorage.setItem("memex.newDesign", "off"));
  await page.goto(tenantPath(tenant.namespaceSlug, tenant.memexSlug, `/specs/${spec.handle}`));
  await expect(page.getByTestId("spec-page")).toBeVisible({ timeout: 15_000 });
  expect(await page.evaluate(() => localStorage.getItem("memex.newDesign"))).toBeNull();
  await expect(page.locator("html")).not.toHaveAttribute("data-design", /.*/);
  // No tabbed page anywhere: no Narrative / Decisions & ACs sub-tabs.
  await expect(page.getByRole("button", { name: /^Narrative\b/ })).toHaveCount(0);

  // /docs/:id for a Spec lands on the same page.
  await page.goto(tenantPath(tenant.namespaceSlug, tenant.memexSlug, `/docs/${spec.handle}`));
  await expect(page).toHaveURL(new RegExp(`/specs/${spec.handle}$`));
  await expect(page.getByTestId("spec-page")).toBeVisible({ timeout: 15_000 });
});

test(T2, async ({ page, resources }) => {
  const tenant = await seedOrgTenant({ slug: resources.slug("j123b") });
  const spec = await seedSpec({ memexId: tenant.memexId, title: "Header journey" });
  await setDocStatus({ memexId: tenant.memexId, docId: spec.docId, status: "build" });
  await page.goto(tenantPath(tenant.namespaceSlug, tenant.memexSlug, `/specs/${spec.handle}`));
  await expect(page.getByTestId("spec-page")).toBeVisible({ timeout: 15_000 });

  // ac-4: the assistant column is closed on open (its collapsed strip shows), and the
  // strip opens it (spec-page redesign: the page carries no second Ask button).
  await expect(page.getByTestId("doc-chat-collapsed")).toBeVisible();
  await page.getByTestId("doc-chat-collapsed").click();
  await expect(page.getByTestId("doc-chat-collapsed")).toHaveCount(0);
  // The column has only the assistant (details open in place on the sheet), so it shows
  // its own heading rather than a tab bar.
  await expect(page.getByRole("heading", { name: /^Spec assistant/ })).toBeVisible();

  // ac-2 / ac-8: no posture control, one Copy-prompt button, one ⋯ menu.
  await expect(page.getByText(/you are (editing|reviewing)/i)).toHaveCount(0);
  await expect(page.getByRole("button", { name: /change spec state|manage spec/i })).toHaveCount(0);
  // The phase's Copy prompt is the one in the fixed bar.
  const prompt = page.getByTestId("spec-control-bar").getByTestId("copy-prompt");
  await expect(prompt).toHaveCount(1);
  await expect(prompt).toContainText("Build this Spec");
  await page.getByRole("button", { name: "Actions for Header journey" }).click();
  const items = page.getByRole("menuitem");
  await expect(items).toHaveText([
    // spec-697: no "Spec Coding Agent" item; the copy-prompt buttons hand the Spec over.
    "Rename", "Share", "Download MD",
    // spec-664: "Mark as draft" — a label beside the phase, offered in any phase.
    "Flag as sensitive", "Mark as draft", "Pause…", "Move back to Specify", "Stats",
    "Create new version", "Move to another memex", "Archive",
  ]);
  // Sensitive from the menu: the banner appears.
  await page.getByRole("menuitem", { name: "Flag as sensitive" }).click();
  await expect(page.getByTestId("sensitive-banner")).toBeVisible({ timeout: 10_000 });
  // Stats from the menu: a view over the Spec, never a phase move.
  await page.getByRole("button", { name: "Actions for Header journey" }).click();
  await page.getByRole("menuitem", { name: "Stats" }).click();
  await expect(page.getByTestId("spec-stats-dialog")).toBeVisible();
  expect(await getDocStatus(spec.docId)).toBe("build");
});
