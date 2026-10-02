import { test, expect, tenantPath, bareUrl, seedAc, seedIssue } from "./helpers/index.js";
import type { Page } from "@playwright/test";
import { seedOrgTenant, seedSection, seedSpec, setDocStatus } from "./helpers/retained.js";
import { installAcEmission } from "./helpers/emit-ac.js";

// spec-578 t-8 — the PR-gate journey (std-28) for the verify lens.
//
// A Spec in verify opens, with the switch on, on its QA reports — newest session first,
// the untitled one labelled by its first sentence — with the selected report in full,
// today's Stats view under the Stats level (t-14), and a "before done" callout that
// lists the untested AC and the open issue, each opening the map at that item.
// t-14 (ac-45, ac-46): the callout is the prototype's — a summary, then one chip per item —
// and a chip opens the map with that item selected, its neighbourhood lit and the rest
// dimmed, even though the page scrolls under a pointer that has not moved.
const SPEC = "mindset-prod/memex-building-itself/specs/spec-578";
const T1 = "the verify lens reads the QA reports newest first with the Spec's stats, and the before-done callout opens the map at each item";

installAcEmission(test, import.meta.url, { [T1]: [`${SPEC}/acs/ac-25`, `${SPEC}/acs/ac-45`, `${SPEC}/acs/ac-46`] });

async function setSwitch(page: Page, on: boolean) {
  await page.goto(bareUrl("/settings/profile"));
  const toggle = page.getByRole("switch", { name: /new design/i });
  if ((await toggle.getAttribute("aria-checked")) !== String(on)) await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", String(on));
}

test(T1, async ({ page, resources }) => {
  const tenant = await seedOrgTenant({ slug: resources.slug("j86a") });
  const spec = await seedSpec({ memexId: tenant.memexId, title: "Verify lens journey" });
  await seedSection({ memexId: tenant.memexId, docId: spec.docId, sectionType: "qa_report", title: "QA Report — first session", content: "The first session shipped the switch." });
  await seedSection({ memexId: tenant.memexId, docId: spec.docId, sectionType: "qa_report-2", title: "QA Report", content: "## 1. Front-end\nThe map now draws every link. More detail follows." });
  const ac = await seedAc({ memexId: tenant.memexId, docId: spec.docId, statement: "Totals reconcile" });
  const issue = await seedIssue({ memexId: tenant.memexId, docId: spec.docId, title: "Rounding is off by a cent" });
  await setDocStatus({ memexId: tenant.memexId, docId: spec.docId, status: "verify" });

  await setSwitch(page, true);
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

  // t-14: the stats are not in the verify lens; they are the last level, Stats — today's
  // Stats view, from the real insights API. Back to verify for the callout.
  await expect(page.getByTestId("spec-summary-strip")).toHaveCount(0);
  const levels = page.getByRole("navigation", { name: /phase levels/i });
  await levels.getByRole("button", { name: /^Stats/ }).click();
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
  // The map arrives at the AC: selected and lit, the unrelated issue dimmed.
  const node = (h: string) => page.locator(`[data-testid="map-node"][data-handle="${h}"]`);
  await expect(node(`ac-${ac.seq}`)).toHaveAttribute("aria-pressed", "true");
  await expect(node(`ac-${ac.seq}`)).toHaveCSS("opacity", "1");
  await expect(node(`issue-${issue.seq}`)).toHaveCSS("opacity", "0.14");
  // Escape clears the selection, and the dim with it.
  await page.keyboard.press("Escape");
  await expect(node(`issue-${issue.seq}`)).toHaveCSS("opacity", "1");

  await setSwitch(page, false);
});
