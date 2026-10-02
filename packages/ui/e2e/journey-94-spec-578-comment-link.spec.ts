import { test, expect, tenantPath, bareUrl, seedOpenDecision } from "./helpers/index.js";
import type { Page } from "@playwright/test";
import { seedComment, seedOrgTenant, seedSpec, setDocStatus } from "./helpers/retained.js";

// spec-578 t-12 (issue-4) — the PR-gate journey (std-28) for comment links on the new
// Spec page. spec-325: a ?comment=c-N link opens the comment where it lives, never on a
// divorced list. A section's comment opens the specify lens on its card in that
// section's rail; a decision's comment opens the map on the decision, whose detail reads it.
// No spec-578 AC states this behaviour (it is spec-325's, on the new page), so the journey
// carries no tag: a pass here must not verify an AC it does not test (#764 review M1).
const T1 = "a comment link opens the comment where it lives on the new Spec page";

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

  // A section's comment: the specify lens, on that comment's card in its section's rail
  // (t-14: the rail replaced the per-passage pop-up).
  await page.goto(`${specUrl}?comment=c-${onSection.seq}`);
  await expect(page.getByTestId("specify-lens")).toBeVisible({ timeout: 15_000 });
  const card = page.getByRole("complementary", { name: "Comments on Overview" }).getByTestId("rail-comment");
  await expect(card).toContainText("Read the overview first.");
  await expect(card).toHaveAttribute("aria-current", "true");

  // A decision's comment: the map, on the decision, reading its comments.
  await page.goto(`${specUrl}?comment=c-${onDecision.seq}`);
  await expect(page.getByTestId("lens-build")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole("region", { name: `dec-${dec.seq}` }).getByTestId("item-comments")).toContainText("Legal wants option B.");

  await setSwitch(page, false);
});
