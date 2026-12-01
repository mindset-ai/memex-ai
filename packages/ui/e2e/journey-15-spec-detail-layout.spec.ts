import { test, expect, tenantPath, chooseSpecAction } from "./helpers/index.js";
import { seedOrgTenant, seedSpec, seedSection } from "./helpers/retained.js";

// Journey 15: Spec detail page layout (spec-page redesign: the Spec reads as one
// document). The header is the handle, owner and created date over the title; the
// narrative reads section by section, then Decisions, Acceptance criteria, Tasks and
// Activity, with a Contents nav on the left and a sticky control bar on top. No tabs.
//
// The Share and Download MD tests below still drive the old ⋯ menu: the new page has
// no such menu, no share-token dialog and no Markdown download, so they fail until
// those actions have a home again (reported as a regression, not rewritten).

test.describe("Spec detail layout", () => {
  test("renders the layout: title, byline, Contents, the narrative then the record", async ({ page, resources }) => {
    const slug = resources.slug("j15");
    const tenant = await seedOrgTenant({ slug });
    const { docId } = await seedSpec({
      memexId: tenant.memexId,
      title: "Layout Spec",
      purpose: "Spec for layout regression testing.",
    });
    await seedSection({ memexId: tenant.memexId, docId, title: "Design Approach", content: "Design body.", sectionType: "design" });
    await seedSection({ memexId: tenant.memexId, docId, title: "Rollout Plan", content: "Rollout body.", sectionType: "rollout" });

    await page.goto(tenantPath(tenant.namespaceSlug, tenant.memexSlug, `/docs/${docId}`));
    await expect(page.getByRole("heading", { name: "Layout Spec", level: 1 })).toBeVisible({ timeout: 15_000 });
    // A Spec opened via /docs/:id canonicalises to /specs/:handle.
    await expect(page).toHaveURL(/\/specs\//);

    const sheet = page.getByTestId("spec-page");
    await expect(page.getByTestId("spec-control-bar")).toBeVisible();
    await expect(page.getByTestId("spec-control-bar").getByRole("list", { name: "Phase" })).toBeVisible();
    // No tabbed sub-tabs.
    await expect(page.getByRole("button", { name: /^Narrative\b/ })).toHaveCount(0);
    await expect(page.getByRole("tab")).toHaveCount(0);

    // The narrative reads in order, then the working record.
    const spec = sheet.getByRole("article", { name: "Spec" });
    const headings = await spec.getByRole("heading", { level: 2 }).allTextContents();
    const order = ["Design Approach", "Rollout Plan", "Decisions", "Acceptance criteria", "Tasks", "Activity"].map((h) =>
      headings.findIndex((t) => t.trim() === h),
    );
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    await expect(spec).toContainText("Design body.");
    await expect(spec).toContainText("Rollout body.");

    // The Contents nav lists the same sections, each an anchor on the page.
    const contents = page.getByRole("navigation", { name: "Contents" });
    await expect(contents.getByRole("link", { name: /Design Approach/ })).toBeVisible();
    await expect(contents.getByRole("link", { name: /Acceptance criteria/ })).toHaveAttribute("href", "#criteria");
  });

  test("Share in the ⋯ menu opens the share dialog", async ({ page, resources }) => {
    const slug = resources.slug("j15s");
    const tenant = await seedOrgTenant({ slug });
    const { docId } = await seedSpec({ memexId: tenant.memexId, title: "Share Test Spec" });

    await page.goto(tenantPath(tenant.namespaceSlug, tenant.memexSlug, `/docs/${docId}`));
    await expect(page.getByRole("heading", { name: "Share Test Spec", level: 1 })).toBeVisible({
      timeout: 15_000,
    });

    await chooseSpecAction(page, "Share");
    await expect(page.getByRole("heading", { name: "Share this document" })).toBeVisible();
  });

  test("Download MD in the ⋯ menu opens the markdown download dialog", async ({ page, resources }) => {
    const slug = resources.slug("j15d");
    const tenant = await seedOrgTenant({ slug });
    const { docId } = await seedSpec({ memexId: tenant.memexId, title: "Download Test Spec" });

    await page.goto(tenantPath(tenant.namespaceSlug, tenant.memexSlug, `/docs/${docId}`));
    await expect(page.getByRole("heading", { name: "Download Test Spec", level: 1 })).toBeVisible({
      timeout: 15_000,
    });

    await chooseSpecAction(page, "Download MD");

    await expect(page.getByRole("heading", { name: "Download as Markdown" })).toBeVisible();
  });
});
