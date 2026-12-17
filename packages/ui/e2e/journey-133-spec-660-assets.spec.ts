import { test, expect, tenantPath, seedAsset } from "./helpers/index.js";
import { seedOrgTenant, seedSpec } from "./helpers/retained.js";
import { installAcEmission } from "./helpers/emit-ac.js";

// spec-660 t-5 — the PR-gate journey (std-28) for assets on the Spec page. Through the
// real router, server and assets service (seeded via the test surface, which calls the
// same attach the MCP verb does; an image's bytes land where the signed upload puts them):
//   * the Assets list sits INSIDE the sheet, beneath the title and before the first
//     section, with a Contents entry that scrolls to it;
//   * a link opens in a new tab; a ready image shows a thumbnail and opens full size;
//   * the list offers no upload control, and (spec-697) no "Attach to spec-N" copy prompt:
//     the agent attaches what it publishes for the Spec unasked, per Memex's instructions;
//   * a Spec with no assets shows no Assets list and no Contents entry.

const SPEC660 = "mindset-prod/memex-building-itself/specs/spec-660";
const AC = (n: number) => `${SPEC660}/acs/ac-${n}`;

const T1 = "assets attached to a Spec show beneath its title, before the first section, with a Contents entry";
const T2 = "a Spec with no assets shows no Assets list";

installAcEmission(test, import.meta.url, {
  [T1]: [AC(4), AC(15)],
  [T2]: [AC(4), AC(15)],
});

// A real 1×1 PNG.
const PNG_BASE64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

test(T1, async ({ page, resources }) => {
  const tenant = await seedOrgTenant({ slug: resources.slug("j133a") });
  const spec = await seedSpec({ memexId: tenant.memexId, title: "Saved filters", purpose: "People keep re-building the same filters." });
  const link = await seedAsset({
    memexId: tenant.memexId,
    docId: spec.docId,
    title: "Filter bar layout",
    purpose: "the layout to match",
    url: "https://www.figma.com/file/abc/Filters",
  });
  const image = await seedAsset({
    memexId: tenant.memexId,
    docId: spec.docId,
    title: "Current filter bug",
    purpose: "what people see today",
    contentType: "image/png",
    imageBase64: PNG_BASE64,
  });

  await page.goto(tenantPath(tenant.namespaceSlug, tenant.memexSlug, `/specs/${spec.handle}`));
  await expect(page.getByTestId("spec-page")).toBeVisible({ timeout: 15_000 });
  const sheet = page.getByRole("article", { name: "Spec" });
  const assets = sheet.getByRole("region", { name: "Assets" });
  await expect(assets).toBeVisible({ timeout: 10_000 });

  // Beneath the title, before the first section: the first section[id] in the sheet.
  const ids = await sheet.locator("section[id]").evaluateAll((els) => els.map((e) => e.id));
  expect(ids[0]).toBe("assets");
  expect(ids[1]).toMatch(/^s-\d+$/);
  const titleBox = await sheet.getByRole("heading", { level: 1, name: "Saved filters" }).boundingBox();
  const assetsBox = await assets.boundingBox();
  expect(assetsBox!.y).toBeGreaterThan(titleBox!.y);

  // Both rows, under their handles.
  const linkRow = assets.locator(`#asset-${link.seq}`);
  await expect(linkRow).toContainText("Filter bar layout");
  await expect(linkRow).toContainText("Figma");
  await expect(linkRow).toContainText("the layout to match");
  await expect(linkRow.getByRole("link", { name: /Filter bar layout/ })).toHaveAttribute("target", "_blank");
  const imageRow = assets.locator(`#asset-${image.seq}`);
  await expect(imageRow).toContainText("Current filter bug");
  await expect(imageRow.locator("img")).toHaveJSProperty("complete", true);
  await expect.poll(async () => imageRow.locator("img").evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(1);

  // The image opens full size, with the original one click away.
  await imageRow.getByRole("button", { name: "Open Current filter bug" }).click();
  const viewer = page.getByTestId("asset-viewer");
  await expect(viewer).toBeVisible();
  await expect(viewer.getByRole("link", { name: "Open original" })).toBeVisible();
  await viewer.getByRole("button", { name: "Close" }).click();
  await expect(viewer).toBeHidden();

  // Adding one is the agent's job, unasked (spec-697): no copy prompt, no upload control.
  await expect(assets.getByRole("button", { name: new RegExp(`Attach to ${spec.handle}`) })).toHaveCount(0);
  await expect(assets.getByTestId("copy-prompt")).toHaveCount(0);
  await expect(page.locator('input[type="file"]')).toHaveCount(0);

  // Contents names the list, with its count, and scrolls to it.
  const contents = page.getByRole("navigation", { name: "Contents" });
  const entry = contents.getByRole("link", { name: /Assets/ });
  await expect(entry).toContainText("2");
  await entry.click();
  await expect(assets).toBeInViewport();
});

test(T2, async ({ page, resources }) => {
  const tenant = await seedOrgTenant({ slug: resources.slug("j133b") });
  const spec = await seedSpec({ memexId: tenant.memexId, title: "Nothing attached", purpose: "A Spec with prose only." });
  await page.goto(tenantPath(tenant.namespaceSlug, tenant.memexSlug, `/specs/${spec.handle}`));
  await expect(page.getByTestId("spec-page")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole("heading", { level: 1, name: "Nothing attached" })).toBeVisible();
  await expect(page.getByRole("region", { name: "Assets" })).toHaveCount(0);
  await expect(page.getByRole("navigation", { name: "Contents" }).getByRole("link", { name: /Assets/ })).toHaveCount(0);
});
