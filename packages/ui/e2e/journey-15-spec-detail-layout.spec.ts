import { test, expect, tenantPath, chooseSpecAction } from "./helpers/index.js";
import { seedOrgTenant, seedSpec, seedSection } from "./helpers/retained.js";

// Journey 15: Spec detail page layout (spec-645: the one Spec page). The header is the
// title and a byline whose right end holds Ask and the one ⋯ menu; every Spec action
// (Share, Download MD, …) is in that menu; the narrative reads section by section.
// The tabbed page's sub-tabs, floating outline and header Share/Download buttons are
// gone with it.

test.describe("Spec detail layout", () => {
  test("renders the layout: title, byline with Ask and ⋯, the narrative", async ({ page, resources }) => {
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

    const byline = page.getByTestId("spec-byline");
    await expect(byline.getByTestId("ask-agent-button")).toBeVisible();
    await expect(byline.getByRole("button", { name: /Actions for Layout Spec/ })).toBeVisible();
    // No tabbed sub-tabs, no header Share / Download buttons.
    await expect(page.getByRole("button", { name: /^Narrative\b/ })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Share", exact: true })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Download Spec" })).toHaveCount(0);

    // The narrative reads in order.
    await expect(page.getByTestId("section-card")).toHaveCount(3);
    await expect(page.getByTestId("specify-lens")).toContainText("Design body.");
    await expect(page.getByTestId("specify-lens")).toContainText("Rollout body.");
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
