// spec-585 t-7 (ac-18): drive the in-repo fake `<mindset-agent>` from a journey.
//
// The e2e server runs with MEMEX_MINDSET_FAKE=1, so every agent surface mounts the
// fake element (packages/ui/src/mindset/fake-element.ts) instead of the real Mindset
// bundle. A journey QUEUES the agent's next turn — what it says and which page tools
// it calls, with what arguments — then sends a message. The fake REALLY invokes the
// page tools Memex registered, so the server gates, the confirm dialog and the rows
// written are all exercised. Assert on Memex-owned outcomes, never Mindset's markup.
import { expect, type Page } from "@playwright/test";

export type AgentStep = { say: string } | { tool: string; args?: Record<string, unknown>; onlyIfConfirmed?: boolean };

/** Wait for the fake element to be mounted and configured on the page. A Spec page
 *  opens with its assistant closed (spec-645 ac-4), so a closed column is opened first
 *  — through its Ask button, as a person would. */
export async function waitForAgent(page: Page): Promise<void> {
  const configured = () =>
    page.evaluate(() => !!(window as unknown as { __mindsetFake?: { configureCount: number } }).__mindsetFake?.configureCount);
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    if (await configured()) return;
    const ask = page.getByTestId("spec-ask");
    if ((await page.getByTestId("doc-chat-collapsed").isVisible().catch(() => false)) && (await ask.isVisible().catch(() => false))) {
      await ask.click();
    }
    await page.waitForTimeout(200);
  }
  await page.waitForFunction(() => (window as unknown as { __mindsetFake?: { configureCount: number } }).__mindsetFake?.configureCount, null, {
    timeout: 1_000,
  });
}

/** Queue the agent's NEXT turn. Each sent message consumes one queued turn. */
export async function queueAgentTurn(page: Page, steps: AgentStep[]): Promise<void> {
  await waitForAgent(page);
  await page.evaluate((s) => {
    (window as unknown as { __mindsetFake: { queue(steps: unknown): void } }).__mindsetFake.queue(s);
  }, steps);
}

/** The page tools the host registered with the agent. */
export async function agentPageTools(page: Page): Promise<string[]> {
  await waitForAgent(page);
  return page.evaluate(() => (window as unknown as { __mindsetFake: { pageToolNames: string[] } }).__mindsetFake.pageToolNames);
}

/** The situational awareness the host last set. */
export async function agentContext(page: Page): Promise<Record<string, string>> {
  await waitForAgent(page);
  return page.evaluate(() => (window as unknown as { __mindsetFake: { situationalAwareness: Record<string, string> } }).__mindsetFake.situationalAwareness);
}

/** Every page-tool call the fake made, with the result the page tool returned. */
export async function agentToolCalls(page: Page): Promise<{ name: string; args: Record<string, unknown>; result: string }[]> {
  return page.evaluate(() => (window as unknown as { __mindsetFake: { toolCalls: never[] } }).__mindsetFake.toolCalls);
}

/** The agent's text, as the fake renders it. */
export function agentSaid(page: Page, text: string | RegExp) {
  return expect(page.getByTestId("mindset-fake-assistant").filter({ hasText: text }).first());
}

/** Emit pass/fail for every `{ type: "ac" }` annotation a test pushed — use from a
 *  journey's `test.afterEach`, the repo's e2e emission idiom (helpers/emit-ac.ts). */
export async function emitAnnotatedAcs(
  testInfo: { annotations: { type: string; description?: string }[]; status?: string; title: string; duration: number },
  file: string,
): Promise<void> {
  if (testInfo.status === "skipped") return;
  const refs = testInfo.annotations.filter((a) => a.type === "ac" && a.description).map((a) => a.description as string);
  if (refs.length === 0) return;
  const { emitAcEvents } = await import("./emit-ac.js");
  await emitAcEvents(refs, testInfo.status === "passed" ? "pass" : "fail", `packages/ui/e2e/${file}::${testInfo.title}`, testInfo.duration ?? 0);
}
