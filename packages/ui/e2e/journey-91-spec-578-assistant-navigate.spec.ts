import { test, expect, tenantPath, bareUrl, seedOpenDecision } from "./helpers/index.js";
import type { Page } from "@playwright/test";
import { seedOrgTenant, seedSpec, setDocStatus } from "./helpers/retained.js";
import { clearAnthropicQueue, queueAnthropicResponse } from "./helpers/anthropic-fake.js";
import { installAcEmission } from "./helpers/emit-ac.js";

// spec-578 t-10c — the PR-gate journey (std-28) for std-38's render_navigate on the new
// Spec page (dec-7, ac-30). The reader is on the specify lens and asks the assistant
// about a decision; the (faked) model answers with render_navigate to dec-N. The map
// comes forward with that node selected and its detail in the left column. The turn
// carries specMapNavigation, so the server gave the agent the navigation guidance.
const SPEC = "mindset-prod/memex-building-itself/specs/spec-578";
const T1 = "the assistant navigates the new Spec page to a decision: the map comes forward with the node selected";

installAcEmission(test, import.meta.url, { [T1]: [`${SPEC}/acs/ac-30`] });

async function setSwitch(page: Page, on: boolean) {
  await page.goto(bareUrl("/settings/profile"));
  const toggle = page.getByRole("switch", { name: /new design/i });
  if ((await toggle.getAttribute("aria-checked")) !== String(on)) await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", String(on));
}

test(T1, async ({ page, resources }) => {
  const tenant = await seedOrgTenant({ slug: resources.slug("j91a") });
  const spec = await seedSpec({ memexId: tenant.memexId, title: "Navigate journey" });
  await setDocStatus({ memexId: tenant.memexId, docId: spec.docId, status: "specify" });
  const dec = await seedOpenDecision({ memexId: tenant.memexId, docId: spec.docId, title: "Cache layer", options: [{ label: "A" }, { label: "B" }] });

  await setSwitch(page, true);
  await page.goto(tenantPath(tenant.namespaceSlug, tenant.memexSlug, `/specs/${spec.handle}`));
  await expect(page.getByTestId("specify-lens")).toBeVisible({ timeout: 15_000 });

  await clearAnthropicQueue();
  await queueAnthropicResponse({
    textDeltas: [],
    content: [{ type: "tool_use", id: "nav_1", name: "render_navigate", input: { surface: "spec", ref: `dec-${dec.seq}` } }],
    stopReason: "tool_use",
  });
  for (let i = 0; i < 2; i++) {
    await queueAnthropicResponse({
      textDeltas: ["Here it is on the map."],
      content: [{ type: "text", text: "Here it is on the map." }],
      stopReason: "end_turn",
    });
  }

  const chatTurn = page.waitForRequest((r) => r.method() === "POST" && r.url().includes("/llm/chat"));
  const input = page.getByTestId("chat-input");
  await input.fill("Show me the cache decision");
  await input.press("Enter");
  expect((await chatTurn).postDataJSON()).toMatchObject({ specMapNavigation: true });

  // The map comes forward with the node selected and its detail in the left column.
  await expect(page.getByTestId("lens-build")).toBeVisible({ timeout: 15_000 });
  await expect(page.locator(`[data-testid="map-node"][data-handle="dec-${dec.seq}"]`)).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("left-detail").getByRole("region", { name: `dec-${dec.seq}` })).toBeVisible();

  await setSwitch(page, false);
});
