import { test, expect, tenantPath, bareUrl, seedOpenDecision } from "./helpers/index.js";
import type { Page } from "@playwright/test";
import { seedOrgTenant, seedSpec, setDocStatus } from "./helpers/retained.js";
import { installAcEmission } from "./helpers/emit-ac.js";
import { openAgent } from "./helpers/mindset-fake.js";

// spec-588 t-3 — the PR-gate journey (std-28) for the left column's collapse.
// dec-1: collapsing or expanding the column never rebuilds the page, so a reader on a
// lens other than the Spec's phase stays on it, with the item still selected.
// dec-2: with the column collapsed, selecting an item (at desktop width) expands the
// column on its Detail tab, and the Assistant tab is one click away.
const SPEC = "mindset-prod/memex-building-itself/specs/spec-588";
const T1 = "collapsing and expanding the left column keeps the lens and the selection, and a collapsed selection opens the column on Detail";

const T3 = "the Spec page's collapsed strip wears the selected tab's accent, and the Standards rail has no strip at all";
const T2 = "a collapsed selection reopens the column at its standard width, and collapsing again shows no detail beside the map";

installAcEmission(test, import.meta.url, {
  [T1]: [`${SPEC}/acs/ac-5`, `${SPEC}/acs/ac-1`, `${SPEC}/acs/ac-2`, `${SPEC}/acs/ac-3`],
  [T2]: [`${SPEC}/acs/ac-3`, `${SPEC}/acs/ac-4`, `${SPEC}/acs/ac-9`, `${SPEC}/acs/ac-13`, `${SPEC}/acs/ac-14`],
  [T3]: [`${SPEC}/acs/ac-15`],
});

async function setSwitch(page: Page, on: boolean) {
  await page.goto(bareUrl("/settings/profile"));
  const toggle = page.getByRole("switch", { name: /new design/i });
  if ((await toggle.getAttribute("aria-checked")) !== String(on)) await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", String(on));
}

test(T1, async ({ page, resources }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const tenant = await seedOrgTenant({ slug: resources.slug("j97a") });
  const spec = await seedSpec({ memexId: tenant.memexId, title: "Collapse journey" });
  const decA = await seedOpenDecision({ memexId: tenant.memexId, docId: spec.docId, title: "Pick a store", options: [{ label: "A" }, { label: "B" }] });
  const decB = await seedOpenDecision({ memexId: tenant.memexId, docId: spec.docId, title: "Pick a queue", options: [{ label: "A" }, { label: "B" }] });
  // The Spec sits in specify; the reader reads its build lens, which is not its phase.
  await setDocStatus({ memexId: tenant.memexId, docId: spec.docId, status: "specify" });

  await setSwitch(page, true);
  await page.goto(tenantPath(tenant.namespaceSlug, tenant.memexSlug, `/specs/${spec.handle}`));
  await expect(page.getByTestId("specify-lens")).toBeVisible({ timeout: 15_000 });
  await page.getByRole("navigation", { name: "Phase levels" }).getByRole("button", { name: /build/i }).click();
  const lens = page.getByTestId("lens-build");
  await expect(lens).toBeVisible();

  const nodeA = page.locator(`[data-testid="map-node"][data-handle="dec-${decA.seq}"]`);
  const nodeB = page.locator(`[data-testid="map-node"][data-handle="dec-${decB.seq}"]`);
  await nodeA.click();
  await expect(nodeA).toHaveAttribute("aria-pressed", "true");

  // Mark the lens's DOM node: a rebuilt page would hand back a new node without it.
  await lens.evaluate((el) => {
    (el as HTMLElement).dataset.probe = "same-node";
  });

  // Collapse (from the Assistant tab, where the control lives), then expand.
  const tabs = page.getByRole("tablist", { name: "Left column" });
  await tabs.getByRole("tab", { name: "Spec assistant" }).click();
  await page.getByRole("button", { name: "Collapse agent panel" }).click();
  const strip = page.getByTestId("doc-chat-collapsed");
  await expect(strip).toBeVisible();
  await expect(lens).toHaveAttribute("data-probe", "same-node");
  await expect(nodeA).toHaveAttribute("aria-pressed", "true");

  await strip.click();
  await expect(strip).toHaveCount(0);
  await expect(lens).toHaveAttribute("data-probe", "same-node");
  await expect(nodeA).toHaveAttribute("aria-pressed", "true");
  // The column comes back on the tab it was collapsed on.
  await expect(tabs.getByRole("tab", { name: "Spec assistant" })).toHaveAttribute("aria-selected", "true");

  // Collapsed again, a selection expands the column on Detail with that item.
  await page.getByRole("button", { name: "Collapse agent panel" }).click();
  await expect(strip).toBeVisible();
  await nodeB.click();
  await expect(strip).toHaveCount(0);
  await expect(tabs.getByRole("tab", { name: "Detail" })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByTestId("left-detail").getByRole("region", { name: `dec-${decB.seq}` })).toBeVisible();
  await expect(lens).toHaveAttribute("data-probe", "same-node");

  // The Assistant tab is one click away.
  await tabs.getByRole("tab", { name: "Spec assistant" }).click();
  // spec-585: the Spec assistant is a Mindset agent; in e2e its composer is the fake
  // element's (mindset-fake-input), not Memex's old chat-input.
  await expect(page.getByTestId("mindset-fake-input")).toBeVisible({ timeout: 15_000 });

  await setSwitch(page, false);
});

// Found on int after #850: the column reopened by a selection came back narrower than
// its standard width, and collapsing it again left the selected item's detail beside
// the map.
test(T2, async ({ page, resources }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const tenant = await seedOrgTenant({ slug: resources.slug("j97b") });
  const spec = await seedSpec({ memexId: tenant.memexId, title: "Collapse width journey" });
  const dec = await seedOpenDecision({ memexId: tenant.memexId, docId: spec.docId, title: "Pick a store", options: [{ label: "A" }, { label: "B" }] });
  await setDocStatus({ memexId: tenant.memexId, docId: spec.docId, status: "build" });

  await setSwitch(page, true);
  await page.goto(tenantPath(tenant.namespaceSlug, tenant.memexSlug, `/specs/${spec.handle}`));
  await expect(page.getByTestId("lens-build")).toBeVisible({ timeout: 15_000 });
  // spec-648: the column arrives closed; open it to measure its standard width.
  await openAgent(page);
  const column = page.locator("#left-panel-assistant");
  await expect(column).toBeVisible();
  const standard = (await column.boundingBox())!.width;

  await page.getByRole("button", { name: "Collapse agent panel" }).click();
  await expect(page.getByTestId("doc-chat-collapsed")).toBeVisible();
  await page.locator(`[data-testid="map-node"][data-handle="dec-${dec.seq}"]`).click();
  await expect(page.getByTestId("doc-chat-collapsed")).toHaveCount(0);
  const detailPane = page.locator("#left-panel-detail");
  await expect(detailPane).toBeVisible();
  const reopened = (await detailPane.boundingBox())!.width;
  expect(Math.abs(reopened - standard)).toBeLessThanOrEqual(2);

  // Collapse again, straight from the Detail tab (dec-3: the control sits in the tab
  // bar, and is the only one): the selection stays, but its detail must not appear
  // beside the map.
  await expect(page.getByRole("tablist", { name: "Left column" }).getByRole("tab", { name: "Detail" })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("button", { name: "Collapse agent panel" })).toHaveCount(1);
  await page.getByRole("button", { name: "Collapse agent panel" }).click();
  await expect(page.getByTestId("doc-chat-collapsed")).toBeVisible();
  await expect(page.getByRole("region", { name: `dec-${dec.seq}` })).toHaveCount(0);

  await setSwitch(page, false);
});

// dec-4 (owner, 2026-10-16): the collapsed strip was too quiet. Under the new design the
// Spec page's strip takes the selected tab's accent; the other rails keep theirs.
test(T3, async ({ page, resources }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const tenant = await seedOrgTenant({ slug: resources.slug("j97c") });
  const spec = await seedSpec({ memexId: tenant.memexId, title: "Strip journey" });
  await seedOpenDecision({ memexId: tenant.memexId, docId: spec.docId, title: "Pick a store", options: [{ label: "A" }, { label: "B" }] });
  await setDocStatus({ memexId: tenant.memexId, docId: spec.docId, status: "build" });
  const bg = (el: Element) => getComputedStyle(el).backgroundColor;

  await setSwitch(page, true);
  await page.goto(tenantPath(tenant.namespaceSlug, tenant.memexSlug, `/specs/${spec.handle}`));
  await expect(page.getByTestId("lens-build")).toBeVisible({ timeout: 15_000 });
  // spec-648: the column arrives closed; open it to read the selected tab's accent.
  await openAgent(page);
  const selectedTab = page.getByRole("tablist", { name: "Left column" }).getByRole("tab", { selected: true });
  const accent = await selectedTab.evaluate(bg);
  await page.getByRole("button", { name: "Collapse agent panel" }).click();
  const strip = page.getByTestId("doc-chat-collapsed");
  await expect(strip).toBeVisible();
  expect(await strip.evaluate(bg)).toBe(accent);

  // spec-648: the Standards rail has no strip any more — closed, it is simply absent,
  // and the header's Ask button opens it.
  await page.goto(tenantPath(tenant.namespaceSlug, tenant.memexSlug, "/standards"));
  await expect(page.getByTestId("ask-agent-button")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId("standards-assistant-panel")).toHaveCount(0);
  await expect(page.getByTestId("standards-assistant-panel-collapsed")).toHaveCount(0);

  await setSwitch(page, false);
});
