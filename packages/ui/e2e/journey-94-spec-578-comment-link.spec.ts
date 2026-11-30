import { test, expect, tenantPath, seedOpenDecision } from "./helpers/index.js";
import { seedComment, seedOrgTenant, seedSpec, setDocStatus } from "./helpers/retained.js";

// spec-578 t-12 (issue-4) — the PR-gate journey (std-28) for comment links on the new
// Spec page. spec-325: a ?comment=c-N link opens the comment where it lives, never on a
// divorced list: its card in the margin beside the section or decision it is on.
// No spec-578 AC states this behaviour (it is spec-325's, on the new page), so the journey
// carries no tag: a pass here must not verify an AC it does not test (#764 review M1).
const T1 = "a comment link opens the comment where it lives on the new Spec page";


test(T1, async ({ page, resources }) => {
  const tenant = await seedOrgTenant({ slug: resources.slug("j94a") });
  const spec = await seedSpec({ memexId: tenant.memexId, title: "Comment link journey", purpose: "Why we build it." });
  const dec = await seedOpenDecision({ memexId: tenant.memexId, docId: spec.docId, title: "Pick a store", options: [{ label: "A" }, { label: "B" }] });
  const onSection = await seedComment({ memexId: tenant.memexId, target: "section", targetId: spec.sectionId, content: "Read the overview first." });
  const onDecision = await seedComment({ memexId: tenant.memexId, target: "decision", targetId: dec.decisionId, content: "Legal wants option B." });
  await setDocStatus({ memexId: tenant.memexId, docId: spec.docId, status: "build" });
  const specUrl = tenantPath(tenant.namespaceSlug, tenant.memexSlug, `/specs/${spec.handle}`);


  // A section's comment: its card in the margin beside that section is the linked one.
  await page.goto(`${specUrl}?comment=c-${onSection.seq}`);
  await expect(page.getByTestId("spec-page")).toBeVisible({ timeout: 15_000 });
  const card = page.getByRole("complementary", { name: "Comments on Overview" }).getByTestId("margin-comment");
  await expect(card).toContainText("Read the overview first.");
  await expect(card).toHaveAttribute("aria-current", "true");

  // A decision's comment: its card in the margin beside the decision is the linked one.
  await page.goto(`${specUrl}?comment=c-${onDecision.seq}`);
  const onDec = page.getByRole("complementary", { name: `Comments on dec-${dec.seq}` }).getByTestId("margin-comment");
  await expect(onDec).toContainText("Legal wants option B.", { timeout: 15_000 });
  await expect(onDec).toHaveAttribute("aria-current", "true");
});
