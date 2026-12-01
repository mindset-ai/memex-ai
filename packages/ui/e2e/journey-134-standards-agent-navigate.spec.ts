import { test, expect, tenantPath, sendChat } from "./helpers/index.js";
import { seedOrgTenant, seedStandard, seedClauses } from "./helpers/retained.js";
import { agentSaid, queueAgentTurn, waitForAgent } from "./helpers/mindset-fake.js";

// journey-134 — the Standards agent's "show you where" moves the page.
//
// Found spot-testing int (2026-11-30): render_navigate with surface 'standard' answered
// "navigated" and the agent told the person "I've navigated you to std-13", but no
// Standards page listened, so the page stayed on the list. Now the list opens the
// Standard the agent names, and a clause ref scrolls to and highlights the clause.

test("from the Standards list, the agent opens the Standard it names and highlights the clause", async ({ page, resources }) => {
  const tenant = await seedOrgTenant({ slug: resources.slug("j134") });
  const standard = await seedStandard({ memexId: tenant.memexId, title: "Auth rule", body: "Use the auth service." });
  await seedClauses({
    memexId: tenant.memexId,
    sectionId: standard.sectionId,
    clauses: ["Tokens are single-use.", "Sessions expire after a day."],
  });

  await page.goto(tenantPath(tenant.namespaceSlug, tenant.memexSlug, "/standards"));
  await expect(page.getByText("Auth rule")).toBeVisible({ timeout: 15_000 });
  await waitForAgent(page);

  await queueAgentTurn(page, [
    { tool: "render_navigate", args: { surface: "standard", ref: `${standard.handle}/clauses/cl-2` } },
    { say: "Here it is." },
  ]);
  await sendChat(page, "which standard covers sessions?");
  await agentSaid(page, "Here it is.").toBeVisible({ timeout: 15_000 });

  await expect(page).toHaveURL(new RegExp(`/standards/${standard.handle}#cl-2$`), { timeout: 15_000 });
  const clause = page.getByTestId("clause-row-cl-2");
  await expect(clause).toBeVisible({ timeout: 15_000 });
  await expect(clause).toHaveClass(/ring-2/);

  // The agent stays beside the Standard it opened, so the conversation carries on.
  await expect(page.getByTestId("standards-assistant-panel")).toBeVisible();
  await expect(page.locator("mindset-agent")).toBeAttached();
});
