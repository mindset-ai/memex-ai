import { test, expect, tenantPath, bareUrl, seedOpenDecision } from "./helpers/index.js";
import type { Locator, Page } from "@playwright/test";
import { seedComment, seedOrgTenant, seedSection, seedSpec, setDocStatus } from "./helpers/retained.js";
import { installAcEmission } from "./helpers/emit-ac.js";

// spec-578 t-7 — the PR-gate journey (std-28) for the specify lens.
//
// A Spec in specify opens, with the switch on, on its narrative: no map, every section
// in reading order, each comment BESIDE its own section — in that section's rail, at the
// right of its prose (t-14: the rail replaced the per-passage icon and pop-up). Hovering
// an anchored comment's card highlights its passage. Those are layout and rendering
// claims, so they are measured here in a real browser, not in jsdom. While a decision is open
// a callout names it, and it opens on the map with the decision selected — where the
// decision's own comment is read.
const SPEC = "mindset-prod/memex-building-itself/specs/spec-578";
const T1 = "the specify lens reads the narrative with each comment beside its own section, and the open-decisions callout opens the map";

installAcEmission(test, import.meta.url, { [T1]: [`${SPEC}/acs/ac-24`] });

async function setSwitch(page: Page, on: boolean) {
  await page.goto(bareUrl("/settings/profile"));
  const toggle = page.getByRole("switch", { name: /new design/i });
  if ((await toggle.getAttribute("aria-checked")) !== String(on)) await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", String(on));
}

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
  const tenant = await seedOrgTenant({ slug: resources.slug("j85a") });
  const spec = await seedSpec({ memexId: tenant.memexId, title: "Specify lens journey", purpose: "Why we build it." });
  await setDocStatus({ memexId: tenant.memexId, docId: spec.docId, status: "specify" });
  const design = await seedSection({ memexId: tenant.memexId, docId: spec.docId, title: "Design", content: DESIGN, sectionType: "design-ux" });
  const atStart = DESIGN.indexOf(PASSAGE);
  const anchored = await seedComment({
    memexId: tenant.memexId, target: "section", targetId: design.sectionId,
    content: "Is ninety days enough?", anchorStartOffset: atStart, anchorEndOffset: atStart + PASSAGE.length,
  });
  await seedComment({
    memexId: tenant.memexId, target: "section", targetId: spec.sectionId, content: "The overview reads well.",
  });
  // #766 review M1: a third section after Design, so Design is not the last one — the
  // case where another section used to wipe the linked passage's highlight.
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

  await setSwitch(page, true);
  await page.goto(tenantPath(tenant.namespaceSlug, tenant.memexSlug, `/specs/${spec.handle}`));
  const lens = page.getByTestId("specify-lens");
  await expect(lens).toBeVisible({ timeout: 15_000 });
  await expect(page.locator('[data-testid="map-node"]')).toHaveCount(0);

  const cards = lens.getByTestId("section-card");
  await expect(cards).toHaveCount(3);
  const designCard = cards.nth(1);

  // Each comment sits in its own section's rail, at the right of that section's prose;
  // no icon is drawn in the passage.
  const designRail = lens.getByRole("complementary", { name: "Comments on Design" });
  const overviewRail = lens.getByRole("complementary", { name: "Comments on Overview" });
  await expect(designRail.getByTestId("rail-comment")).toHaveText(/Is ninety days enough\?/);
  await expect(overviewRail.getByTestId("rail-comment")).toHaveText(/The overview reads well\./);
  await expect(lens.locator("[data-indicator-seq]")).toHaveCount(0);
  const bodyBox = await box(designCard.getByTestId("section-body"));
  const railBox = await box(designRail);
  expect(railBox.x).toBeGreaterThanOrEqual(bodyBox.x + bodyBox.width);
  const designBox = await box(designCard);
  expect(railBox.y).toBeGreaterThanOrEqual(designBox.y - 40);
  expect(railBox.y).toBeLessThan(designBox.y + designBox.height);

  // Hovering the anchored comment's card highlights its passage in the prose.
  await designRail.getByTestId("rail-comment").hover();
  await expect(designCard).toHaveAttribute("data-highlight-seq", String(anchored.seq));
  const painted = () =>
    page.evaluate(() => {
      const h = (CSS as unknown as { highlights?: Map<string, { forEach: (f: (r: Range) => void) => void }> }).highlights?.get("geo-anchor");
      let text = "";
      h?.forEach((r) => { text += r.toString(); });
      return text;
    });
  expect(await painted()).toContain(PASSAGE);

  // #766 review M1: a comment link into Design (not the last section) keeps its passage
  // painted, and hovering then leaving a card in another section hands it back.
  await page.goto(`${tenantPath(tenant.namespaceSlug, tenant.memexSlug, `/specs/${spec.handle}`)}?comment=c-${anchored.seq}`);
  await expect(designRail.getByTestId("rail-comment")).toHaveAttribute("aria-current", "true", { timeout: 15_000 });
  await expect.poll(painted).toContain(PASSAGE);
  const opsCard = lens.getByRole("complementary", { name: "Comments on Operations" }).getByTestId("rail-comment");
  await opsCard.hover();
  await expect.poll(painted).toContain(OPS);
  await page.mouse.move(0, 0);
  await expect.poll(painted).toContain(PASSAGE);

  // The open decision is named, and opens on the map with it selected.
  const callout = page.getByTestId("open-decisions-callout");
  await expect(callout).toContainText(/1 decision to settle — resolving it is what closes this phase\./);
  await callout.getByRole("button", { name: new RegExp(`dec-${dec.seq}`) }).click();
  await expect(page.getByTestId("lens-build")).toBeVisible();
  const detail = page.getByRole("region", { name: `dec-${dec.seq}` });
  await expect(detail).toBeVisible();
  // The decision's comment is read in its detail, where the specify lens pointed to it.
  await expect(detail.getByTestId("item-comments")).toContainText("Legal wants ninety.");

  await setSwitch(page, false);
});
