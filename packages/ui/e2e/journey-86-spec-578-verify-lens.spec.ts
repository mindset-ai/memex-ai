import { test, expect, tenantPath, seedAc, seedIssue } from "./helpers/index.js";
import { seedOrgTenant, seedSection, seedSpec, setDocStatus } from "./helpers/retained.js";
import { installAcEmission } from "./helpers/emit-ac.js";

// spec-578 t-8 — the PR-gate journey (std-28) for the verify lens.
//
// A Spec in verify opens, with the switch on, on its QA reports — newest session first,
// the untitled one labelled by its first sentence — with the selected report in full,
// today's Stats view under the Stats level (t-14), and a "before done" callout that
// lists the untested AC and the open issue, each opening the map at that item.
// t-14 (ac-52, ac-46): the callout is the prototype's — a summary, then one chip per item —
// and a chip opens the map with that item selected, its neighbourhood lit and the rest
// dimmed, even though the page scrolls under a pointer that has not moved.
const SPEC = "mindset-prod/memex-building-itself/specs/spec-578";
const T1 = "the verify lens reads the QA reports newest first with the Spec's stats, and the before-done callout opens the map at each item";

installAcEmission(test, import.meta.url, { [T1]: [`${SPEC}/acs/ac-57`, `${SPEC}/acs/ac-52`] });


test(T1, async ({ page, resources }) => {
  const tenant = await seedOrgTenant({ slug: resources.slug("j86a") });
  const spec = await seedSpec({ memexId: tenant.memexId, title: "Verify lens journey" });
  await seedSection({ memexId: tenant.memexId, docId: spec.docId, sectionType: "qa_report", title: "QA Report — first session", content: "The first session shipped the switch." });
  await seedSection({ memexId: tenant.memexId, docId: spec.docId, sectionType: "qa_report-2", title: "QA Report", content: "## 1. Front-end\nThe map now draws every link. More detail follows." });
  const ac = await seedAc({ memexId: tenant.memexId, docId: spec.docId, statement: "Totals reconcile" });
  const issue = await seedIssue({ memexId: tenant.memexId, docId: spec.docId, title: "Rounding is off by a cent" });
  await setDocStatus({ memexId: tenant.memexId, docId: spec.docId, status: "verify" });

  await page.goto(tenantPath(tenant.namespaceSlug, tenant.memexSlug, `/specs/${spec.handle}`));
  const lens = page.getByTestId("verify-lens");
  await expect(lens).toBeVisible({ timeout: 15_000 });
  await expect(page.locator('[data-testid="map-node"]')).toHaveCount(0);

  // Newest session first; the default-titled one reads as its first sentence.
  const options = page.getByTestId("qa-report-selector").getByRole("button");
  await expect(options).toHaveCount(2);
  await expect(options.nth(0)).toContainText("The map now draws every link.");
  await expect(options.nth(1)).toContainText("QA Report — first session");
  await expect(page.getByTestId("qa-report-content")).toContainText("The map now draws every link.");
  await options.nth(1).click();
  await expect(page.getByTestId("qa-report-content")).toContainText("The first session shipped the switch.");

  // The stats are not in the verify view; spec-645: they open from the ⋯ menu (and sit in
  // the Done view) — today's Stats view, from the real insights API. Back to verify.
  await expect(page.getByTestId("spec-summary-strip")).toHaveCount(0);
  const levels = page.getByRole("navigation", { name: /phase levels/i });
  await page.getByRole("button", { name: "Actions for Verify lens journey" }).click();
  await page.getByRole("menuitem", { name: "Stats" }).click();
  await expect(page.getByTestId("lens-stats")).toBeVisible();
  await expect(page.getByTestId("spec-summary-strip")).toBeVisible({ timeout: 15_000 });
  await levels.getByRole("button", { name: /^Verify/ }).click();
  await expect(lens).toBeVisible();

  // What is left before done, each opening the map at that item.
  const callout = page.getByTestId("before-done-callout");
  await expect(callout).toContainText("Before done: 1 untested AC · 1 open issue");
  await expect(callout.getByRole("button", { name: `issue-${issue.seq} · Rounding is off by a cent` })).toBeVisible();
  await callout.getByRole("button", { name: `ac-${ac.seq} · untested` }).click();
  await expect(page.getByTestId("lens-build")).toBeVisible();
  await expect(page.getByRole("region", { name: `ac-${ac.seq}` })).toBeVisible();
  // The Build view arrives at the AC, selected.
  const node = (h: string) => page.locator(`[data-testid="map-node"][data-handle="${h}"]`);
  await expect(node(`ac-${ac.seq}`)).toHaveAttribute("aria-pressed", "true");
  // Escape clears the selection.
  await page.keyboard.press("Escape");
  await expect(node(`ac-${ac.seq}`)).toHaveAttribute("aria-pressed", "false");
});
