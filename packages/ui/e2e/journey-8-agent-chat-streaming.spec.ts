import { test, expect, tenantPath, sendChat } from "./helpers/index.js";
import { seedOrgTenant, seedSpec } from "./helpers/retained.js";
import { agentSaid, emitAnnotatedAcs, queueAgentTurn, waitForAgent } from "./helpers/mindset-fake.js";

// Journey 8: Agent chat turn + persistence (spec-585: on the Mindset agent)
//
// spec-585 REPLACED CLAIMS. This journey used to prove (1) that SSE text_delta events
// from /api/llm/chat streamed into Memex's own chat renderer and (2) that the completed
// turn persisted to Memex's conversations + messages tables. Neither exists on Mindset:
// the transcript is Mindset's own element (it streams and stores the messages), and
// Memex keeps only a per-user POINTER to the Mindset conversation (dec-5). The nearest
// Memex-owned claims, asserted here instead:
//   1. A message typed into the Spec page's agent reaches the agent and its reply
//      renders in the docked panel (the round trip through the host).
//   2. The completed turn's conversation id is persisted server-side as the user's
//      pointer for (memex-spec, this Spec) — the Mindset-world "the turn persisted".
//
// (RE-BASE NOTE, spec-172 t-5 / issue-2: reload re-hydration was retired long before
// spec-585; resume-on-reload is now journey-92's claim.)

const SPEC585 = "mindset-prod/memex-building-itself/specs/spec-585";

test.afterEach(async ({}, testInfo) => emitAnnotatedAcs(testInfo, "journey-8-agent-chat-streaming.spec.ts"));

test("agent chat answers a turn and persists the conversation pointer", async ({ page, resources }) => {
  test.info().annotations.push({ type: "ac", description: `${SPEC585}/acs/ac-18` });
  const slug = resources.slug("j8");
  const tenant = await seedOrgTenant({ slug });
  const { docId } = await seedSpec({
    memexId: tenant.memexId,
    title: "Streaming Spec",
    purpose: "Test that the agent can talk to us.",
  });

  await page.goto(tenantPath(tenant.namespaceSlug, tenant.memexSlug, `/docs/${docId}`));
  await expect(page.getByText(/Test that the agent can talk to us/)).toBeVisible({ timeout: 15_000 });
  await waitForAgent(page);
  await expect(page.getByTestId("chat-panel-mindset")).toBeVisible();

  await queueAgentTurn(page, [{ say: "The plan looks good." }]);
  await sendChat(page, "What do you think?");

  // The user's turn reached the agent, and the reply renders in the docked panel.
  await expect(page.getByTestId("mindset-fake-user").filter({ hasText: "What do you think?" })).toBeVisible({
    timeout: 10_000,
  });
  await agentSaid(page, /The plan looks good\./).toBeVisible({ timeout: 10_000 });

  // The conversation the element announced is stored as this user's pointer for this
  // Spec's agent — read back from the API, not from page state. Hit the API origin
  // directly via the browser context so the dev session cookie rides along.
  await expect(page.locator("mindset-agent")).toHaveAttribute("conversation-id", /^fake-conv-/);
  const conversationId = await page.locator("mindset-agent").getAttribute("conversation-id");
  const apiBase = process.env.E2E_API_URL ?? `http://localhost:${process.env.E2E_SERVER_PORT ?? 8090}`;
  const pointer = `${apiBase}/api/${tenant.namespaceSlug}/${tenant.memexSlug}/mindset/conversation?agent=memex-spec&subject=${docId}`;
  await expect
    .poll(
      async () => {
        const res = await page.request.get(pointer);
        if (!res.ok()) return null;
        return ((await res.json()) as { conversationId: string | null }).conversationId;
      },
      { timeout: 10_000 },
    )
    .toBe(conversationId);
});
