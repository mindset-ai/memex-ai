import { test, expect, tenantPath, seedAc, seedIssue } from "./helpers/index.js";
import { seedOrgTenant, seedSection, seedSpec, setDocStatus } from "./helpers/retained.js";

// spec-578 t-8 — the PR-gate journey (std-28) for reading a Spec in verify.
//
// Since the spec-page redesign there is no verify lens, report selector, Stats level or
// map: a Spec in verify reads as the same one document, with every QA report in full in
// its QA report section (in session order), the criteria with their results, and the
// open issues. What is left before done is named in the job panel's "Waiting on you",
// and each entry links to its item on the page.
const T1 = "a Spec in verify reads every QA report in full, and what is left before done links to its item";

test(T1, async ({ page, resources }) => {
  const tenant = await seedOrgTenant({ slug: resources.slug("j86a") });
  const spec = await seedSpec({ memexId: tenant.memexId, title: "Verify lens journey" });
  await seedSection({ memexId: tenant.memexId, docId: spec.docId, sectionType: "qa_report", title: "QA Report — first session", content: "The first session shipped the switch." });
  await seedSection({ memexId: tenant.memexId, docId: spec.docId, sectionType: "qa_report-2", title: "QA Report", content: "## 1. Front-end\nThe map now draws every link. More detail follows." });
  const ac = await seedAc({ memexId: tenant.memexId, docId: spec.docId, statement: "Totals reconcile" });
  const issue = await seedIssue({ memexId: tenant.memexId, docId: spec.docId, title: "Rounding is off by a cent" });
  await setDocStatus({ memexId: tenant.memexId, docId: spec.docId, status: "verify" });

  await page.addInitScript(() => window.localStorage.setItem("memex:spec-page:job-collapsed", "1"));
  await page.goto(tenantPath(tenant.namespaceSlug, tenant.memexSlug, `/specs/${spec.handle}`));
  await expect(page.getByTestId("spec-page")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId("spec-control-bar").getByRole("list", { name: "Phase" }).locator('[aria-current="step"]')).toHaveText(/Verify/);
  await expect(page.locator('[data-testid="map-node"]')).toHaveCount(0);

  // Both QA reports, each in full, in the QA report section; and nowhere else.
  const qa = page.getByRole("region", { name: "QA report" });
  await expect(qa).toContainText("The first session shipped the switch.");
  await expect(qa).toContainText("The map now draws every link. More detail follows.");
  await expect(qa.getByRole("heading", { name: "1. Front-end" })).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Contents" }).getByRole("link", { name: /QA report/ })).toHaveAttribute("href", "#qa-report");

  // The untested criterion and the open issue, each on the page.
  await expect(page.locator(`#ac-${ac.seq}`)).toContainText("Untested");
  await expect(page.getByRole("region", { name: "Issues" }).locator(`#issue-${issue.seq}`)).toContainText("Rounding is off by a cent");

  // What is left before done: the open issue is waiting on you, and its link lands on it.
  const waiting = page.locator("#your-job").getByRole("list", { name: "Waiting on you" });
  const entry = waiting.getByRole("link", { name: /1 open issue/ });
  await expect(entry).toHaveAttribute("href", `#issue-${issue.seq}`);
  await entry.click();
  await expect(page.locator(`#issue-${issue.seq}`)).toBeInViewport();
});
