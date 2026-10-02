import { test, expect, tenantPath, bareUrl, seedOpenDecision } from "./helpers/index.js";
import type { Locator, Page } from "@playwright/test";
import { seedComment, seedOrgTenant, seedSection, seedSpec, setDocStatus } from "./helpers/retained.js";
import { installAcEmission } from "./helpers/emit-ac.js";

// spec-578 t-7 — the PR-gate journey (std-28) for the specify lens.
//
// A Spec in specify opens, with the switch on, on its narrative: no map, every section
// in reading order, each comment drawn BESIDE its own section — an anchored one level
// with its passage, a section-level one at the section's top. Those are layout claims,
// so they are measured here in a real browser, not in jsdom. While a decision is open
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
  const sectionLevel = await seedComment({
    memexId: tenant.memexId, target: "section", targetId: spec.sectionId, content: "The overview reads well.",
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
  await expect(cards).toHaveCount(2);
  const [overview, designCard] = [cards.nth(0), cards.nth(1)];

  // Each comment's indicator is inside its own section, at the right of the prose.
  const anchoredDot = designCard.locator(`[data-indicator-seq="${anchored.seq}"]`);
  const sectionDot = overview.locator(`[data-indicator-seq="${sectionLevel.seq}"]`);
  await expect(anchoredDot).toBeVisible();
  await expect(sectionDot).toBeVisible();
  const designBox = await box(designCard);
  const dotBox = await box(anchoredDot);
  expect(dotBox.y).toBeGreaterThanOrEqual(designBox.y);
  expect(dotBox.y + dotBox.height).toBeLessThanOrEqual(designBox.y + designBox.height);
  const bodyBox = await box(designCard.getByTestId("section-body"));
  expect(dotBox.x).toBeGreaterThan(bodyBox.x + bodyBox.width / 2);

  // The anchored one sits level with its passage, well below the section's top; the
  // section-level one sits at its section's top.
  const passage = designCard.getByText(PASSAGE, { exact: false });
  const passageBox = await box(passage);
  expect(Math.abs(dotBox.y + dotBox.height / 2 - (passageBox.y + passageBox.height / 2))).toBeLessThan(40);
  expect(dotBox.y - designBox.y).toBeGreaterThan(100);
  const overviewBox = await box(overview);
  const sectionDotBox = await box(sectionDot);
  expect(sectionDotBox.y - overviewBox.y).toBeLessThan(120);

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
