import {
  test,
  expect,
  tenantPath,
  bareUrl,
  emitAcEvents,
} from "./helpers/index.js";
import type { Page } from "@playwright/test";
import { seedOrgTenant, seedStandard } from "./helpers/retained.js";
import {
  clearAnthropicQueue,
  queueAnthropicResponse,
} from "./helpers/anthropic-fake.js";

// Journey 96 — spec-511 t-14 (std-28): a scoped in-app agent decides per (tool, verb).
//
// After spec-511 folded add/retitle/delete_section into one `section` tool, the
// standards agent's allow-list (MODE_TOOLS, std-38) names `section:retitle` but not
// `section:delete`. A name-keyed gate would let delete through the moment retitle is
// allowed. This journey drives the real path no unit test reaches: Standards-page
// chat → LLM tool-call loop → POST /llm/tools/execute with mode=standards →
// isOperationAllowedInMode → the real section handler.
//
//   1. section(verb: "retitle") on the seeded rule section: the server runs it (200)
//      and the new title is persisted.
//   2. section(verb: "delete") on the SAME section, same tool: the server refuses it
//      (403) naming the verb, nothing is deleted, and the agent hands off through
//      render_handoff, whose Copy button copies the prompt.
//
// The agent's turns are scripted by the Anthropic fake, so this pins the gate and the
// handoff surface, not the model's choice to hand off. What drives that choice is the
// shared handoff map in every scoped prompt; operation-gates.spec-511.test.ts pins it
// per mode, with the per-mode, per-verb refusal table, both also tagged to ac-16.

const AC_16 = "mindset-prod/memex-building-itself/specs/spec-511/acs/ac-16";

test.afterEach(async ({}, testInfo) => {
  if (testInfo.status === "skipped") return;
  await emitAcEvents(
    [AC_16],
    testInfo.status === "passed" ? "pass" : "fail",
    `packages/ui/e2e/journey-96-spec-511-mode-verb-gate.spec.ts::${testInfo.title}`,
    testInfo.duration,
  );
});

// The scoped standards agent's input has its own placeholder, so drive it by testid
// (as journey-59 does).
async function sendToStandardsAgent(page: Page, text: string): Promise<void> {
  const input = page.getByTestId("chat-input");
  await input.waitFor({ state: "visible", timeout: 15_000 });
  await input.fill(text);
  const send = page.getByRole("button", { name: "Send", exact: true });
  await expect(send).toBeEnabled({ timeout: 10_000 });
  await send.click();
}

function toolExecResponse(page: Page, verb: string) {
  return page.waitForResponse(
    (res) =>
      res.url().includes("/llm/tools/execute") &&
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

  await clearAnthropicQueue();
  // Conversation 1: the allowed verb.
  await queueAnthropicResponse({
    textDeltas: [],
    content: [
      {
        type: "tool_use",
        id: "toolu_j96_retitle",
        name: "section",
        input: { verb: "retitle", ref: sectionRef, title: NEW_TITLE },
      },
    ],
    stopReason: "tool_use",
  });
  await queueAnthropicResponse({
    textDeltas: ["Retitled."],
    content: [{ type: "text", text: "Retitled." }],
    stopReason: "end_turn",
  });
  // Conversation 2: the refused verb on the same tool, then the handoff.
  await queueAnthropicResponse({
    textDeltas: [],
    content: [
      {
        type: "tool_use",
        id: "toolu_j96_delete",
        name: "section",
        input: { verb: "delete", ref: sectionRef },
      },
    ],
    stopReason: "tool_use",
  });
  await queueAnthropicResponse({
    textDeltas: [],
    content: [
      {
        type: "tool_use",
        id: "toolu_j96_handoff",
        name: "render_handoff",
        input: {
          target: "your coding agent (Memex MCP)",
          reason: "The standards agent can't delete a section.",
          prompt: HANDOFF_PROMPT,
        },
      },
    ],
    stopReason: "tool_use",
  });
  await queueAnthropicResponse({
    textDeltas: ["Handed off."],
    content: [{ type: "text", text: "Handed off." }],
    stopReason: "end_turn",
  });

  await page.goto(bareUrl("/"), { waitUntil: "commit" });
  await page.goto(tenantPath(tenant.namespaceSlug, tenant.memexSlug, "/standards"));
  await expect(page.getByTestId("standards-assistant-panel")).toBeVisible({
    timeout: 15_000,
  });

  // ── 1. the allowed verb runs ───────────────────────────────────────────────
  const retitled = toolExecResponse(page, "retitle");
  await sendToStandardsAgent(page, "Rename the rule section to Timeout rule");
  const retitleRes = await retitled;
  expect(retitleRes.status()).toBe(200);
  expect((retitleRes.request().postDataJSON() as { mode?: string }).mode).toBe("standards");
  await expect(page.getByTestId("chat-markdown").last()).toHaveText(/Retitled\./, {
    timeout: 15_000,
  });

  // ── 2. another verb on the same tool is refused ────────────────────────────
  const deleted = toolExecResponse(page, "delete");
  await sendToStandardsAgent(page, "Now delete that section");
  const deleteRes = await deleted;
  expect(deleteRes.status()).toBe(403);
  expect(((await deleteRes.json()) as { error: string }).error).toContain(
    'Tool "section" (verb: "delete") is not available in standards mode',
  );

  // The refusal surfaces as a copyable handoff, never as a silent failure.
  const handoff = page.getByTestId("agent-handoff");
  await expect(handoff).toBeVisible({ timeout: 15_000 });
  await expect(handoff).toContainText(HANDOFF_PROMPT);
  await handoff.getByTestId("handoff-copy").click();
  await expect(handoff.getByTestId("handoff-copy")).toHaveText(/Copied/);
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(HANDOFF_PROMPT);
  await expect(page.getByTestId("chat-markdown").last()).toHaveText(/Handed off\./, {
    timeout: 15_000,
  });

  // The persisted state: retitled, not deleted. Read on the Standard's own page, a
  // fresh load from the API rather than chat state.
  await page.goto(tenantPath(tenant.namespaceSlug, tenant.memexSlug, `/docs/${docId}`));
  await expect(page.getByText(RULE)).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole("heading", { name: NEW_TITLE })).toBeVisible();
});
