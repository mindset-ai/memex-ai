import { test, expect, tenantPath, bareUrl, seedOpenDecision } from "./helpers/index.js";
import type { Page } from "@playwright/test";
import { seedOrgTenant, seedSpec, setDocStatus } from "./helpers/retained.js";
import { installAcEmission } from "./helpers/emit-ac.js";
import { openAgent } from "./helpers/mindset-fake.js";

// spec-578 t-10b — the PR-gate journey (std-28) for the left column's Assistant | Detail
// tabs (dec-7). In the build lens a node's detail opens in the left column's Detail tab,
// so the map keeps its width, and the Assistant tab brings the conversation back. A
// reading lens shows the column as before, with no tabs. ("Focus chat" bringing the
// Assistant forward is pinned by BuildMap.leftColumn.test.)
//
// spec-585: the assistant is a Mindset agent (the e2e server mounts the fake element);
// "the conversation" is its composer (mindset-fake-input), not Memex's old chat-input.
const SPEC = "mindset-prod/memex-building-itself/specs/spec-578";
const T1 = "the build lens shares the left column as Assistant | Detail tabs, and a reading lens keeps the column as before";

installAcEmission(test, import.meta.url, { [T1]: [`${SPEC}/acs/ac-28`, "mindset-prod/memex-building-itself/specs/spec-585/acs/ac-18"] });

async function setSwitch(page: Page, on: boolean) {
  await page.goto(bareUrl("/settings/profile"));
  const toggle = page.getByRole("switch", { name: /new design/i });
  if ((await toggle.getAttribute("aria-checked")) !== String(on)) await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", String(on));
}

test(T1, async ({ page, resources }) => {
  const tenant = await seedOrgTenant({ slug: resources.slug("j90a") });
  const spec = await seedSpec({ memexId: tenant.memexId, title: "Left column journey" });
  const dec = await seedOpenDecision({ memexId: tenant.memexId, docId: spec.docId, title: "Pick a store", options: [{ label: "A" }, { label: "B" }] });
  await setDocStatus({ memexId: tenant.memexId, docId: spec.docId, status: "build" });

  await setSwitch(page, true);
  await page.goto(tenantPath(tenant.namespaceSlug, tenant.memexSlug, `/specs/${spec.handle}`));
  await expect(page.getByTestId("lens-build")).toBeVisible({ timeout: 15_000 });
  // spec-648: the column arrives closed; open it.
  await openAgent(page);
  const tabs = page.getByRole("tablist", { name: "Left column" });
  await expect(tabs.getByRole("tab")).toHaveText(["Spec assistant", "Detail"]);

  // A node's detail opens in the Detail tab, and the map keeps the main column.
  await page.locator(`[data-testid="map-node"][data-handle="dec-${dec.seq}"]`).click();
  await expect(tabs.getByRole("tab", { name: "Detail" })).toHaveAttribute("aria-selected", "true");
  const detail = page.getByTestId("left-detail").getByRole("region", { name: `dec-${dec.seq}` });
  await expect(detail).toBeVisible();
  await expect(page.getByTestId("mindset-fake-input")).toBeHidden();

  // The Assistant tab brings the conversation back; the Detail tab the item.
  await tabs.getByRole("tab", { name: "Spec assistant" }).click();
  await expect(page.getByTestId("mindset-fake-input")).toBeVisible();
  await tabs.getByRole("tab", { name: "Detail" }).click();
  await expect(detail).toBeVisible();

  // A reading lens: the column as before, no tabs.
  await page.getByRole("navigation", { name: /phase levels/i }).getByRole("button", { name: /specify/i }).click();
  await expect(page.getByTestId("specify-lens")).toBeVisible();
  await expect(page.getByRole("tablist", { name: "Left column" })).toHaveCount(0);
  await expect(page.getByTestId("mindset-fake-input")).toBeVisible({ timeout: 15_000 });

  await setSwitch(page, false);
});
