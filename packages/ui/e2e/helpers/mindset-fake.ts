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

/**
 * spec-648: every in-app agent panel arrives CLOSED and opens from the page header's
 * Ask button. Open the page's agent if it is not open already. The Spec page's
 * assistant also opens from its collapsed strip, used when the page has no Ask button.
 * A panel already open (an Ask pressed earlier for the same agent) is left alone.
 */
export async function openAgent(page: Page): Promise<void> {
  const ask = page.getByTestId("ask-agent-button");
  const strip = page.getByTestId("doc-chat-collapsed");
  const agent = page.locator("mindset-agent");
  await expect(ask.or(strip).or(agent).first()).toBeVisible({ timeout: 15_000 });
  // Press until the agent mounts rather than trusting the first press. On a slow runner
  // (CI, PR #1003) a press in the first moments after load was undone: journey-31 failed
  // 3/3 in CI with the strip clicked and the column still collapsed, while it passed
  // 20/20 locally. Suspected cause: the shell's panel reporting its first measured size
  // (still the strip's) after the press and collapsing the column again.
  await expect(async () => {
    if ((await agent.count()) > 0) return;
    if (await ask.first().isVisible()) {
      if ((await ask.first().getAttribute("aria-pressed")) !== "true") await ask.first().click();
    } else if (await strip.isVisible()) {
      await strip.click();
    }
    await expect(agent.first()).toBeAttached({ timeout: 3_000 });
  }).toPass({ timeout: 25_000 });
}

/** Wait for the fake element to be mounted and configured on the page, opening the
 *  page's agent panel first if it is closed (spec-648). */
export async function waitForAgent(page: Page): Promise<void> {
  if ((await page.locator("mindset-agent").count()) === 0) await openAgent(page);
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
