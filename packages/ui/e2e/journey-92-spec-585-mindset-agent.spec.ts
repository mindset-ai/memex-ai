import { test, expect, tenantPath, switchToEditing, sendChat } from "./helpers/index.js";
import { seedOrgTenant, seedSpec } from "./helpers/retained.js";
import { agentContext, agentPageTools, agentSaid, agentToolCalls, emitAnnotatedAcs, queueAgentTurn, waitForAgent } from "./helpers/mindset-fake.js";

// Journey 92 (spec-585): the Mindset agent host on the Spec page — the Memex-owned
// outcomes of the swap.
//   - The Spec agent mounts Mindset's element with exactly its server-served page tools
//     and server-derived situational awareness (memex, Spec ref, phase, role).
//   - Cancelling the confirm dialog writes NOTHING (ac-13): the guarded write never runs.
//   - A focus chip reaches the agent as situational awareness, not a message prefix.
//   - Resume (dec-5): after a turn, reloading the page reattaches the same conversation.

const SPEC = "mindset-prod/memex-building-itself/specs/spec-585";
const ac = (n: number) => ({ type: "ac", description: `${SPEC}/acs/ac-${n}` });

test.afterEach(async ({}, testInfo) => emitAnnotatedAcs(testInfo, "journey-92-spec-585-mindset-agent.spec.ts"));

test("the Spec agent runs on Mindset: page tools, context, cancel writes nothing, resume", async ({ page, resources }) => {
  test.info().annotations.push(ac(3), ac(13), ac(18), ac(26), ac(28));
  const tenant = await seedOrgTenant({ slug: resources.slug("j92") });
  const { docId, handle } = await seedSpec({ memexId: tenant.memexId, title: "Mindset host Spec", purpose: "Host purpose text" });
  const docRef = `${tenant.namespaceSlug}/${tenant.memexSlug}/specs/${handle}`;

  await page.goto(tenantPath(tenant.namespaceSlug, tenant.memexSlug, `/docs/${docId}`));
  await expect(page.getByText(/Host purpose text/)).toBeVisible({ timeout: 15_000 });
  await switchToEditing(page);
  await waitForAgent(page);

  // The element, not the legacy renderer.
  await expect(page.getByTestId("chat-panel-mindset")).toBeVisible();
  await expect(page.locator("mindset-agent")).toHaveAttribute("agent", "memex-spec");

  // Page tools are the server's surface for the Spec agent plus the three host tools.
  const tools = await agentPageTools(page);
  for (const t of ["get_doc", "section", "render_confirmation", "render_navigate", "render_handoff"]) expect(tools).toContain(t);
  expect(tools).not.toContain("render_quote");

  // Situational awareness is derived server-side for this user and Spec.
  const ctx = await agentContext(page);
  expect(ctx.specRef).toBe(docRef);
  expect(ctx.memex).toBe(`${tenant.namespaceSlug}/${tenant.memexSlug}`);
  expect(ctx.entry).toBe("return");

  // Cancel → nothing written.
  await queueAgentTurn(page, [
    { tool: "render_confirmation", args: { message: "Add a Risks section?" } },
    { tool: "section", onlyIfConfirmed: true, args: { verb: "add", ref: docRef, sectionType: "risks", title: "Risks", content: "Cancelled content must never land." } },
    { say: "Okay, I left it alone." },
  ]);
  await sendChat(page, "add a risks section");
  await expect(page.getByTestId("mindset-confirm-dialog")).toBeVisible({ timeout: 15_000 });
  await page.getByTestId("mindset-confirm-cancel").click();
  await agentSaid(page, /left it alone/).toBeVisible({ timeout: 15_000 });
  const calls = await agentToolCalls(page);
  expect(calls.map((c) => c.name)).toEqual(["render_confirmation"]);
  expect(calls[0].result).toBe("cancelled");
  // The persisted Spec has no such section (reload reads the API, not React state).
  await page.reload();
  await expect(page.getByText(/Host purpose text/)).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText("Cancelled content must never land.")).toHaveCount(0);

  // Resume: the first completed turn announced a conversation id, which Memex stored;
  // after the reload above the element mounts with it.
  await waitForAgent(page);
  await expect(page.locator("mindset-agent")).toHaveAttribute("conversation-id", /^fake-conv-/);
});
