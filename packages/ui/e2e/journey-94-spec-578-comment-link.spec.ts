import { test, expect, tenantPath, bareUrl, seedOpenDecision } from "./helpers/index.js";
import type { Page } from "@playwright/test";
import { seedComment, seedOrgTenant, seedSpec, setDocStatus } from "./helpers/retained.js";
import { installAcEmission } from "./helpers/emit-ac.js";

// spec-578 t-12 (issue-4) — the PR-gate journey (std-28) for comment links on the new
// Spec page. spec-325: a ?comment=c-N link opens the comment where it lives, never on a
// divorced list. A section's comment opens the specify lens with it pinned in its
// section; a decision's comment opens the map on the decision, whose detail reads it.
const SPEC = "mindset-prod/memex-building-itself/specs/spec-578";
const T1 = "a comment link opens the comment where it lives on the new Spec page";

installAcEmission(test, import.meta.url, { [T1]: [`${SPEC}/acs/ac-36`] });

async function setSwitch(page: Page, on: boolean) {
  await page.goto(bareUrl("/settings/profile"));
  const toggle = page.getByRole("switch", { name: /new design/i });
  if ((await toggle.getAttribute("aria-checked")) !== String(on)) await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", String(on));
}

test(T1, async ({ page, resources }) => {
  const tenant = await seedOrgTenant({ slug: resources.slug("j94a") });
  const spec = await seedSpec({ memexId: tenant.memexId, title: "Comment link journey", purpose: "Why we build it." });
  const dec = await seedOpenDecision({ memexId: tenant.memexId, docId: spec.docId, title: "Pick a store", options: [{ label: "A" }, { label: "B" }] });
  const onSection = await seedComment({ memexId: tenant.memexId, target: "section", targetId: spec.sectionId, content: "Read the overview first." });
  const onDecision = await seedComment({ memexId: tenant.memexId, target: "decision", targetId: dec.decisionId, content: "Legal wants option B." });
  await setDocStatus({ memexId: tenant.memexId, docId: spec.docId, status: "build" });
  const specUrl = tenantPath(tenant.namespaceSlug, tenant.memexSlug, `/specs/${spec.handle}`);

  await setSwitch(page, true);

  // A section's comment: the specify lens, the comment pinned in its section.
  await page.goto(`${specUrl}?comment=c-${onSection.seq}`);
  await expect(page.getByTestId("specify-lens")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId("comment-popover")).toContainText("Read the overview first.");

  // A decision's comment: the map, on the decision, reading its comments.
  await page.goto(`${specUrl}?comment=c-${onDecision.seq}`);
  await expect(page.getByTestId("lens-build")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole("region", { name: `dec-${dec.seq}` }).getByTestId("item-comments")).toContainText("Legal wants option B.");

  await setSwitch(page, false);
});
