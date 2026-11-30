import { test, expect, tenantPath, seedOpenDecision } from "./helpers/index.js";
import type { Locator } from "@playwright/test";
import { seedComment, seedOrgTenant, seedSection, seedSpec, setDocStatus } from "./helpers/retained.js";
import { installAcEmission } from "./helpers/emit-ac.js";

// spec-578 t-7 — the PR-gate journey (std-28) for reading a Spec in specify.
//
// Since the spec-page redesign the Spec reads as one document: no map, every section in
// reading order, each comment BESIDE its own section in the right margin (at desktop
// width). Hovering an anchored comment's card highlights its passage. Those are layout
// and rendering claims, so they are measured in a real browser. A decision's comment
// sits in the margin beside that decision. (The old open-decisions callout that opened
// the map went with the map; the job panel names open decisions now.)
const SPEC = "mindset-prod/memex-building-itself/specs/spec-578";
const T1 = "a Spec in specify reads the narrative with each comment beside its own section, and a decision's comment beside the decision";

installAcEmission(test, import.meta.url, { [T1]: [`${SPEC}/acs/ac-24`] });


const box = async (l: Locator) => {
  const b = await l.boundingBox();
  if (!b) throw new Error("element has no box");
  return b;
};

// A long second section, so an anchored comment's passage sits well below the section top.
const FILLER = Array.from({ length: 6 }, (_, i) => `Paragraph ${i + 1} of the design, long enough to take a line or two of its own.`).join("\n\n");
const PASSAGE = "the retention window is ninety days";
const DESIGN = `${FILLER}\n\nAt the end, ${PASSAGE}, and nothing older is kept.`;

test(T1, async ({ page, resources }) => {
  await page.setViewportSize({ width: 1600, height: 1000 });
  const tenant = await seedOrgTenant({ slug: resources.slug("j85a") });
  const spec = await seedSpec({ memexId: tenant.memexId, title: "Specify lens journey", purpose: "Why we build it." });
  await setDocStatus({ memexId: tenant.memexId, docId: spec.docId, status: "specify" });
  const design = await seedSection({ memexId: tenant.memexId, docId: spec.docId, title: "Design", content: DESIGN, sectionType: "design-ux" });
  const atStart = DESIGN.indexOf(PASSAGE);
  await seedComment({
    memexId: tenant.memexId, target: "section", targetId: design.sectionId,
    content: "Is ninety days enough?", anchorStartOffset: atStart, anchorEndOffset: atStart + PASSAGE.length,
  });
  await seedComment({
    memexId: tenant.memexId, target: "section", targetId: spec.sectionId, content: "The overview reads well.",
  });
  // A third section after Design, so Design is not the last one.
  const OPS = "The on-call rota covers exports.";
  const ops = await seedSection({ memexId: tenant.memexId, docId: spec.docId, title: "Operations", content: `First. ${OPS} Last.`, sectionType: "operations" });
  const opsAt = `First. ${OPS} Last.`.indexOf(OPS);
  await seedComment({
    memexId: tenant.memexId, target: "section", targetId: ops.sectionId,
    content: "Who is on call?", anchorStartOffset: opsAt, anchorEndOffset: opsAt + OPS.length,
  });
  const dec = await seedOpenDecision({
    memexId: tenant.memexId, docId: spec.docId, title: "Retention window", options: [{ label: "30 days" }, { label: "90 days" }],
  });
  await seedComment({ memexId: tenant.memexId, target: "decision", targetId: dec.decisionId, content: "Legal wants ninety." });

  await page.addInitScript(() => window.localStorage.setItem("memex:spec-page:job-collapsed", "1"));
  await page.goto(tenantPath(tenant.namespaceSlug, tenant.memexSlug, `/specs/${spec.handle}`));
  const sheet = page.getByTestId("spec-page");
  await expect(sheet).toBeVisible({ timeout: 15_000 });
  await expect(page.locator('[data-testid="map-node"]')).toHaveCount(0);

  // Every section, in reading order.
  const titles = await sheet.getByRole("article", { name: "Spec" }).getByRole("heading", { level: 2 }).allTextContents();
  const at = (t: string) => titles.findIndex((x) => x.trim() === t);
  expect(at("Overview")).toBeGreaterThanOrEqual(0);
  expect(at("Overview")).toBeLessThan(at("Design"));
  expect(at("Design")).toBeLessThan(at("Operations"));

  // Each comment sits in its own section's margin, at the right of that section's prose.
  const designSection = sheet.locator(`#s-${design.seq}`);
  const designRail = sheet.getByRole("complementary", { name: "Comments on Design" });
  const overviewRail = sheet.getByRole("complementary", { name: "Comments on Overview" });
  await expect(designRail.getByTestId("margin-comment")).toHaveText(/Is ninety days enough\?/);
  await expect(overviewRail.getByTestId("margin-comment")).toHaveText(/The overview reads well\./);
  const bodyBox = await box(designSection.locator(".spec-prose"));
  const railBox = await box(designRail);
  expect(railBox.x).toBeGreaterThanOrEqual(bodyBox.x + bodyBox.width);
  const sectionBox = await box(designSection);
  expect(railBox.y).toBeGreaterThanOrEqual(sectionBox.y - 40);
  expect(railBox.y).toBeLessThan(sectionBox.y + sectionBox.height);

  // Hovering the anchored comment's card highlights its passage in the prose; another
  // section's card hands the highlight over.
  const painted = () =>
    page.evaluate(() => {
      const h = (CSS as unknown as { highlights?: Map<string, { forEach: (f: (r: Range) => void) => void }> }).highlights?.get("geo-anchor");
      let text = "";
      h?.forEach((r) => { text += r.toString(); });
      return text;
    });
  await designRail.getByTestId("margin-comment").hover();
  await expect.poll(painted).toContain(PASSAGE);
  await sheet.getByRole("complementary", { name: "Comments on Operations" }).getByTestId("margin-comment").hover();
  await expect.poll(painted).toContain(OPS);

  // The decision's comment sits beside the decision.
  await expect(sheet.getByRole("complementary", { name: `Comments on dec-${dec.seq}` }).getByTestId("margin-comment")).toContainText("Legal wants ninety.");
});
