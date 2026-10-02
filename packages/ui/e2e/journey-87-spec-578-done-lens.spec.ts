import { test, expect, tenantPath, bareUrl, seedIssue, seedTask } from "./helpers/index.js";
import type { Page } from "@playwright/test";
import { seedOrgTenant, seedSpec, setDocStatus } from "./helpers/retained.js";
import { installAcEmission } from "./helpers/emit-ac.js";

// spec-578 t-9 — the PR-gate journey (std-28) for the done lens.
//
// A Spec still in build, read at the done level, shows the preview of its record:
// forward wording, unfinished tasks "not complete yet" (never "kicked to issue"), the
// Issues row naming its definition, and no Reopen. A done Spec shows its record and a
// reader with write access reopens it with a reason: the Spec goes back to verify and
// the page follows it to the verify lens.
const SPEC = "mindset-prod/memex-building-itself/specs/spec-578";
const T1 = "a build Spec previews its record at the done level, and a done Spec is reopened from its record";

installAcEmission(test, import.meta.url, { [T1]: [`${SPEC}/acs/ac-26`, `${SPEC}/acs/ac-45`] });

async function setSwitch(page: Page, on: boolean) {
  await page.goto(bareUrl("/settings/profile"));
  const toggle = page.getByRole("switch", { name: /new design/i });
  if ((await toggle.getAttribute("aria-checked")) !== String(on)) await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", String(on));
}

const row = (page: Page, label: string) =>
  page.getByTestId("done-summary").getByText(label, { exact: true }).locator("..");

test(T1, async ({ page, resources }) => {
  const tenant = await seedOrgTenant({ slug: resources.slug("j87a") });
  const specPath = (handle: string) => tenantPath(tenant.namespaceSlug, tenant.memexSlug, `/specs/${handle}`);

  // A Spec in build: one task done, one not; two open issues (the won't-fix wording is
  // pinned by DoneSummary's unit tests).
  const building = await seedSpec({ memexId: tenant.memexId, title: "Done preview journey" });
  await seedTask({ memexId: tenant.memexId, docId: building.docId, title: "Shipped", status: "complete" });
  await seedTask({ memexId: tenant.memexId, docId: building.docId, title: "Still going", status: "in_progress" });
  await seedIssue({ memexId: tenant.memexId, docId: building.docId, title: "First open one" });
  await seedIssue({ memexId: tenant.memexId, docId: building.docId, title: "Second open one" });
  await setDocStatus({ memexId: tenant.memexId, docId: building.docId, status: "build" });

  // A Spec that is done.
  const closed = await seedSpec({ memexId: tenant.memexId, title: "Done record journey" });
  await seedTask({ memexId: tenant.memexId, docId: closed.docId, title: "All of it", status: "complete" });
  await setDocStatus({ memexId: tenant.memexId, docId: closed.docId, status: "done" });

  await setSwitch(page, true);

  // The build Spec, read at the done level: the preview.
  await page.goto(specPath(building.handle));
  await expect(page.getByTestId("lens-build")).toBeVisible({ timeout: 15_000 });
  await page.getByRole("navigation", { name: /phase levels/i }).getByRole("button", { name: /done/i }).click();
  const preview = page.getByTestId("done-lens");
  await expect(preview).toContainText("This spec will be completed");
  await expect(row(page, "Tasks")).toContainText("1 completed · 1 not complete yet");
  await expect(row(page, "Tasks")).not.toContainText("kicked");
  await expect(row(page, "Issues")).toContainText("2 raised · 0 resolved or converted");
  await expect(page.getByTestId("done-reopen")).toHaveCount(0);
  // t-14: "Read the spec" opens the specify lens rather than unfolding the narrative here.
  await page.getByTestId("done-read-spec").click();
  await expect(page.getByTestId("lens-specify")).toBeVisible();
  await expect(page.getByTestId("done-read-spec-body")).toHaveCount(0);

  // The done Spec: its record, and Reopen with a reason sends it back to verify.
  await page.goto(specPath(closed.handle));
  const record = page.getByTestId("done-lens");
  await expect(record).toContainText(/This spec was completed on/, { timeout: 15_000 });
  await expect(row(page, "Tasks")).toContainText("1 completed · 0 kicked to issue");
  await page.getByTestId("done-reopen").click();
  await page.getByTestId("done-reopen-reason").fill("A gap the record shows");
  await page.getByTestId("done-reopen-yes").click();
  await expect(page.getByTestId("lens-verify")).toBeVisible({ timeout: 15_000 });

  await setSwitch(page, false);
});
