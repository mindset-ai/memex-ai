import { test, expect, tenantPath, bareUrl, emitAcEvents, sendChat } from "./helpers/index.js";
import type { Page } from "@playwright/test";
import { seedOrgTenant, seedStandard } from "./helpers/retained.js";
import { agentSaid, agentToolCalls, openAgent, queueAgentTurn, waitForAgent } from "./helpers/mindset-fake.js";

// Journey 96 — spec-511 t-14 (std-28): a scoped in-app agent decides per (tool, verb).
//
// After spec-511 folded add/retitle/delete_section into one `section` tool, the
// standards agent's allow-list (MODE_TOOLS, std-38) names `section:retitle` but not
// `section:delete`. A name-keyed gate would let delete through the moment retitle is
// allowed. This journey drives the real path no unit test reaches: Standards-page
// agent → page tool → POST …/agent-tools/execute with mode=standards →
// isOperationAllowedInMode → the real section handler.
//
//   1. section(verb: "retitle") on the seeded rule section: the server runs it (200)
//      and the new title is persisted.
//   2. section(verb: "delete") on the SAME section, same tool: the server refuses it
//      (403) naming the verb, nothing is deleted, and the agent hands off through
//      render_handoff, whose dialog copies the prompt.
//
// spec-585: the standards agent is a Mindset agent; the e2e server mounts the fake
// element, which plays a SCRIPTED turn and really calls the page tools, so this pins the
// gate and the handoff surface, not the model's choice to hand off. What drives that
// choice is the handoff instruction in every scoped agent's Mindset prompt;
// operation-gates.spec-511.test.ts pins it per mode, with the per-mode, per-verb
// refusal table, both also tagged to ac-16.

const AC_16 = "mindset-prod/memex-building-itself/specs/spec-511/acs/ac-16";
const AC_MINDSET = "mindset-prod/memex-building-itself/specs/spec-585/acs/ac-18";

test.afterEach(async ({}, testInfo) => {
  if (testInfo.status === "skipped") return;
  await emitAcEvents(
    [AC_16, AC_MINDSET],
    testInfo.status === "passed" ? "pass" : "fail",
    `packages/ui/e2e/journey-96-spec-511-mode-verb-gate.spec.ts::${testInfo.title}`,
    testInfo.duration,
  );
});

function toolExecResponse(page: Page, verb: string) {
  return page.waitForResponse(
    (res) =>
      res.url().includes("/agent-tools/execute") &&
      res.request().method() === "POST" &&
      (res.request().postDataJSON() as { input?: { verb?: string } })?.input?.verb === verb,
    { timeout: 15_000 },
  );
}

test("the standards agent retitles a section but is refused deleting it, with a copyable handoff (ac-16)", async ({
  page,
  context,
  resources,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);

  const tenant = await seedOrgTenant({
    slug: resources.slug("j96"),
    ownerEmail: "dev@memex.ai",
    memexSlug: "standards",
  });
  const RULE = "Every outbound HTTP call sets an explicit timeout.";
  const { docId, handle } = await seedStandard({
    memexId: tenant.memexId,
    title: "Outbound calls time out",
    body: RULE,
  });
  // seed-doc gives a standard exactly one section, its rule, so it is s-1.
  const sectionRef = `${tenant.namespaceSlug}/${tenant.memexSlug}/standards/${handle}/sections/s-1`;
  const NEW_TITLE = "Timeout rule";
  const HANDOFF_PROMPT = `Delete section ${sectionRef} with section(verb: "delete").`;

  await page.goto(bareUrl("/"), { waitUntil: "commit" });
  await page.goto(tenantPath(tenant.namespaceSlug, tenant.memexSlug, "/standards"));
  // spec-648: the agent arrives closed; Ask opens it.
  await openAgent(page);
  await expect(page.getByTestId("standards-assistant-panel")).toBeVisible({ timeout: 15_000 });
  await waitForAgent(page);

  // ── 1. the allowed verb runs ───────────────────────────────────────────────
  await queueAgentTurn(page, [
    { tool: "section", args: { verb: "retitle", ref: sectionRef, title: NEW_TITLE } },
    { say: "Retitled." },
  ]);
  const retitled = toolExecResponse(page, "retitle");
  await sendChat(page, "Rename the rule section to Timeout rule");
  const retitleRes = await retitled;
  expect(retitleRes.status()).toBe(200);
  expect((retitleRes.request().postDataJSON() as { mode?: string }).mode).toBe("standards");
  await agentSaid(page, /Retitled\./).toBeVisible({ timeout: 15_000 });

  // ── 2. another verb on the same tool is refused ────────────────────────────
  await queueAgentTurn(page, [
    { tool: "section", args: { verb: "delete", ref: sectionRef } },
    {
      tool: "render_handoff",
      args: {
        target: "coding agent",
        reason: "The standards agent can't delete a section.",
        prompt: HANDOFF_PROMPT,
      },
    },
    { say: "Handed off." },
  ]);
  const deleted = toolExecResponse(page, "delete");
  await sendChat(page, "Now delete that section");
  const deleteRes = await deleted;
  expect(deleteRes.status()).toBe(403);
  expect(((await deleteRes.json()) as { error: string }).error).toContain(
    'Tool "section" (verb: "delete") is not available in standards mode',
  );

  // The refusal surfaces to the user as a copyable handoff — never as a silent failure.
  const dialog = page.getByRole("dialog", { name: /Hand off to the coding agent/ });
  await expect(dialog).toBeVisible({ timeout: 15_000 });
  await expect(dialog).toContainText(HANDOFF_PROMPT);
  await dialog.getByRole("button", { name: "Copy prompt" }).click();
  await expect(dialog.getByTestId("copy-confirmation")).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(HANDOFF_PROMPT);
  await agentSaid(page, /Handed off\./).toBeVisible({ timeout: 15_000 });

  const calls = await agentToolCalls(page);
  expect(calls.map((c) => c.name)).toEqual(["section", "section", "render_handoff"]);
  expect(calls[0].result).not.toMatch(/^Error:/);
  expect(calls[1].result).toMatch(/not available in standards mode/);

  // The persisted state: retitled, not deleted. Read on the Standard's own page, a
  // fresh load from the API rather than chat state.
  await page.goto(tenantPath(tenant.namespaceSlug, tenant.memexSlug, `/docs/${docId}`));
  await expect(page.getByText(RULE)).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole("heading", { name: NEW_TITLE })).toBeVisible();
});
