import { test, expect, tenantPath, bareUrl, seedAc, seedIssue, seedOpenDecision, seedTask } from "./helpers/index.js";
import { seedOrgTenant, seedSection, seedSpec } from "./helpers/retained.js";
import type { Page } from "@playwright/test";

// spec-page redesign — the PR-gate journey (std-28) for READING the new Spec page
// (packages/ui/src/spec-page/SpecPage.tsx).
//
// Through the real router and server:
//   * the Spec reads as one document, top to bottom: the narrative sections, then
//     Decisions, Acceptance criteria, Tasks, Issues and Activity — no tabs, no lenses;
//   * the Contents nav scrolls the page to the section it names;
//   * a /decisions/dec-N deep link lands on that decision, an /issues/issue-N deep link
//     on that issue;
//   * the phase strip marks the current phase, and a draft Spec reads as Specify.
//
// No AC tags yet: the redesign has no Memex Spec of its own to tag against.
const T1 = "the Spec reads as one document in order, and Contents scrolls to a section";
const T2 = "a decision deep link lands on that decision";
const T3 = "an issue deep link lands on that issue";
const T4 = "the phase strip marks the current phase; a draft Spec reads as Specify";
const T5 = "a comment's ?issue= link to a closed issue opens its fold, lands on it, and leaves the URL clean";

// Enough narrative that the working record starts well below the fold, so a scroll
// (from Contents or a deep link) is something the test can see happen.
const LONG = Array.from(
  { length: 14 },
  (_, i) => `Paragraph ${i + 1} of the purpose. Invoices go out on the first of the month and the export has to reconcile against the ledger, line by line, before anyone signs it off.`,
).join("\n\n");

async function seedReadingSpec(slugPrefix: string, slug: (p: string) => string) {
  const tenant = await seedOrgTenant({ slug: slug(slugPrefix) });
  const spec = await seedSpec({ memexId: tenant.memexId, title: "Invoice export", purpose: LONG });
  const approach = await seedSection({
    memexId: tenant.memexId,
    docId: spec.docId,
    title: "Approach",
    content: `${LONG}\n\nThe approach section closes the narrative.`,
  });
  const dec = await seedOpenDecision({
    memexId: tenant.memexId,
    docId: spec.docId,
    title: "Export granularity",
    context: "Finance reconciles per line; sales reads per invoice.",
    options: [{ label: "Per invoice" }, { label: "Per line item" }],
  });
  const ac = await seedAc({ memexId: tenant.memexId, docId: spec.docId, statement: "Exports reconcile with the ledger" });
  const task = await seedTask({ memexId: tenant.memexId, docId: spec.docId, title: "Build the exporter" });
  const issue = await seedIssue({ memexId: tenant.memexId, docId: spec.docId, type: "bug", title: "Export crashes on an empty month" });
  return { tenant, spec, approach, dec, ac, task, issue };
}

async function openSpec(page: Page, ns: string, mx: string, path: string) {
  // Keep the job panel open, whatever an earlier journey in this browser chose.
  await page.addInitScript(() => {
    try {
      localStorage.setItem("memex:spec-page:job-collapsed", "0");
    } catch {
      /* storage blocked: the panel defaults to open */
    }
  });
  await page.goto(tenantPath(ns, mx, path));
  await expect(page.getByTestId("spec-page")).toBeVisible({ timeout: 15_000 });
}

test(T1, async ({ page, resources }) => {
  const s = await seedReadingSpec("j125r", (p) => resources.slug(p));
  await openSpec(page, s.tenant.namespaceSlug, s.tenant.memexSlug, `/specs/${s.spec.handle}`);
  await expect(page.getByRole("heading", { level: 1, name: "Invoice export" })).toBeVisible();

  // One document, top to bottom: narrative sections first, then the working record.
  const sheet = page.getByRole("article", { name: "Spec" });
  await expect(sheet.locator(`#issue-${s.issue.seq}`)).toBeAttached({ timeout: 10_000 });
  const ids = await sheet.locator("section[id]").evaluateAll((els) => els.map((e) => e.id));
  expect(ids.slice(0, 2)).toEqual([expect.stringMatching(/^s-\d+$/), `s-${s.approach.seq}`]);
  expect(ids.slice(2)).toEqual(["decisions", "criteria", "tasks", "issues", "activity"]);

  // Every item sits in its own section, under its handle.
  await expect(sheet.locator(`#decisions #dec-${s.dec.seq}`)).toContainText("Export granularity");
  await expect(sheet.locator(`#criteria #ac-${s.ac.seq}`)).toContainText("Exports reconcile with the ledger");
  await expect(sheet.locator(`#tasks #t-${s.task.seq}`)).toContainText("Build the exporter");
  await expect(sheet.locator(`#issues #issue-${s.issue.seq}`)).toContainText("Export crashes on an empty month");
  await expect(sheet.getByRole("heading", { level: 2, name: "Approach" })).toBeVisible();
  // No tabs: nothing is hidden behind a switch.
  await expect(page.getByRole("tab")).toHaveCount(0);

  // Contents lists every part, and a link scrolls the page to it.
  const contents = page.getByRole("navigation", { name: "Contents" });
  for (const label of ["Your job", "Approach", "Decisions", "Comments", "Acceptance criteria", "Tasks", "Issues", "Activity"]) {
    await expect(contents.getByRole("link", { name: new RegExp(`^${label}\\b`) })).toBeVisible();
  }
  const criteria = page.locator("#criteria");
  await expect(criteria).not.toBeInViewport();
  await contents.getByRole("link", { name: /^Acceptance criteria\b/ }).click();
  await expect(criteria).toBeInViewport();
  // In-page navigation: the URL stays on the Spec.
  await expect(page).toHaveURL(new RegExp(`/specs/${s.spec.handle}$`));

  await contents.getByRole("link", { name: /^Activity\b/ }).click();
  await expect(page.locator("#activity")).toBeInViewport();
  await contents.getByRole("link", { name: /^Approach\b/ }).click();
  await expect(page.locator(`#s-${s.approach.seq}`)).toBeInViewport();
});

test(T2, async ({ page, resources }) => {
  const s = await seedReadingSpec("j125d", (p) => resources.slug(p));
  await openSpec(page, s.tenant.namespaceSlug, s.tenant.memexSlug, `/specs/${s.spec.handle}/decisions/dec-${s.dec.seq}`);
  const dec = page.locator(`#dec-${s.dec.seq}`);
  await expect(dec).toContainText("Export granularity");
  await expect(dec).toBeInViewport({ timeout: 10_000 });
  // The page under the link is the whole Spec, not a decision-only view.
  await expect(page.getByRole("heading", { level: 1, name: "Invoice export" })).toBeAttached();
  await expect(page.locator("#criteria")).toBeAttached();
});

test(T3, async ({ page, resources }) => {
  const s = await seedReadingSpec("j125i", (p) => resources.slug(p));
  await openSpec(page, s.tenant.namespaceSlug, s.tenant.memexSlug, `/specs/${s.spec.handle}/issues/issue-${s.issue.seq}`);
  const issue = page.locator(`#issue-${s.issue.seq}`);
  await expect(issue).toContainText("Export crashes on an empty month");
  await expect(issue).toBeInViewport({ timeout: 10_000 });
});

test(T4, async ({ page, resources }) => {
  const tenant = await seedOrgTenant({ slug: resources.slug("j125p") });
  // seedSpec leaves the Spec in draft: the page shows it as Specify.
  const spec = await seedSpec({ memexId: tenant.memexId, title: "Draft reads as Specify" });
  await openSpec(page, tenant.namespaceSlug, tenant.memexSlug, `/specs/${spec.handle}`);
  const strip = page.getByTestId("spec-control-bar").getByRole("list", { name: "Phase" });
  await expect(strip.getByRole("listitem")).toHaveText(["Specify", "Build", "Verify", "Done"]);
  await expect(strip.locator('li[aria-current="step"]')).toHaveText("Specify");
  await expect(strip.locator('li[aria-current="step"]')).toHaveCount(1);
  // There is no Draft step, and no control on the strip moves the phase.
  await expect(strip.getByText("Draft")).toHaveCount(0);
  await expect(strip.getByRole("button")).toHaveCount(0);
  await expect(page.locator("#your-job")).toContainText("Your job: agree what gets built");
});

test(T5, async ({ page, resources }) => {
  const s = await seedReadingSpec("j125q", (p) => resources.slug(p));
  // Close the issue: the page folds closed issues away, behind a count.
  const base = `${bareUrl("/").replace(/\/$/, "")}/api/${s.tenant.namespaceSlug}/${s.tenant.memexSlug}`;
  const closed = await page.request.post(`${base}/issues/${s.issue.issueId}/status`, { data: { status: "resolved" } });
  expect(closed.ok(), await closed.text()).toBe(true);
  // A link inside a comment (TaskLink / DecisionLink style) carries the item as a query.
  await openSpec(page, s.tenant.namespaceSlug, s.tenant.memexSlug, `/specs/${s.spec.handle}?issue=issue-${s.issue.seq}`);
  const issue = page.locator(`#issue-${s.issue.seq}`);
  await expect(issue).toBeInViewport({ timeout: 10_000 });
  await expect(issue).toContainText("Export crashes on an empty month");
  await expect(page.getByRole("region", { name: "Issues" }).locator("details[open]")).toHaveCount(1);
  // Followed once and dropped, so a reload does not follow it again.
  await expect(page).not.toHaveURL(/[?&]issue=/);
});
