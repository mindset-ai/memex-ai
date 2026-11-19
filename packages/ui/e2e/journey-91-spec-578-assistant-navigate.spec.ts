import { test, expect, tenantPath, bareUrl, seedOpenDecision, sendChat } from "./helpers/index.js";
import type { Page } from "@playwright/test";
import { seedOrgTenant, seedSpec, setDocStatus } from "./helpers/retained.js";
import { agentPageTools, agentToolCalls, queueAgentTurn, waitForAgent } from "./helpers/mindset-fake.js";
import { installAcEmission } from "./helpers/emit-ac.js";

// spec-578 t-10c — the PR-gate journey (std-28) for std-38's render_navigate on the new
// Spec page (dec-7, ac-30). The reader is on the specify lens and asks the assistant
// about a decision; the (faked) model answers with render_navigate to dec-N. The map
// comes forward with that node selected and its detail in the left column.
//
// spec-585: the Spec agent is a Mindset agent (the e2e server mounts the fake element);
// render_navigate is a Memex PAGE TOOL the fake really calls. REPLACED CLAIM: the legacy
// turn carried `specMapNavigation: true` on its /llm/chat request so the server added
// navigation guidance to the system prompt; there is no such request on Mindset (the
// agent's instructions live in its Mindset definition), so the journey asserts instead
// that render_navigate is among the page tools the host registered for the agent.
const SPEC = "mindset-prod/memex-building-itself/specs/spec-578";
const T1 = "the assistant navigates the new Spec page to a decision: the map comes forward with the node selected";

installAcEmission(test, import.meta.url, {
  [T1]: [`${SPEC}/acs/ac-30`, "mindset-prod/memex-building-itself/specs/spec-585/acs/ac-18"],
});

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

  await waitForAgent(page);
  expect(await agentPageTools(page)).toContain("render_navigate");

  await queueAgentTurn(page, [
    { tool: "render_navigate", args: { surface: "spec", ref: `dec-${dec.seq}` } },
    { say: "Here it is on the map." },
  ]);
  await sendChat(page, "Show me the cache decision");
  // The turn completes. (Attached, not visible: navigating to a map node brings the
  // left column's Detail tab forward over the assistant — that IS the outcome.)
  await expect(page.getByTestId("mindset-fake-assistant").filter({ hasText: /Here it is on the map\./ })).toBeAttached({
    timeout: 15_000,
  });
  const calls = await agentToolCalls(page);
  expect(calls.map((c) => [c.name, c.result])).toEqual([["render_navigate", "navigated"]]);

  // The map comes forward with the node selected and its detail in the left column.
  await expect(page.getByTestId("lens-build")).toBeVisible({ timeout: 15_000 });
  await expect(page.locator(`[data-testid="map-node"][data-handle="dec-${dec.seq}"]`)).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("left-detail").getByRole("region", { name: `dec-${dec.seq}` })).toBeVisible();

  await setSwitch(page, false);
});
