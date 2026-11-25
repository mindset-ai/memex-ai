// Journey 123 — spec-643: Getting Started B, the agent-first route, beside route A.
//
// A new person signs up cold and lands on today's Getting Started (route A). With the
// prototype switch on, `?route=b` shows route B: the ONE shared Mindset host, here the
// in-repo fake element (MEMEX_MINDSET_FAKE=1), which really calls the page tools Memex
// registered. The agent draws spec-642's install picker into the action panel; the person
// picks their coding agent and sees the same steps route A shows; a real coding agent then
// connects over MCP, and the page tells the agent by itself, which offers the goals.
// With the switch off, `?route=b` shows route A.

import type { APIRequestContext, Page } from "@playwright/test";
import {
  test,
  expect,
  bareUrl,
  installAcEmission,
  setGettingStartedB,
  setNewExperience,
  signupWithToken,
} from "./helpers/index.js";
import { agentToolCalls, queueAgentTurn, waitForAgent } from "./helpers/mindset-fake.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-643/acs/ac-${n}`;
const PASSWORD = "correct-horse-battery-staple-9";
const MCP_URL = `${process.env.E2E_API_URL ?? `http://localhost:${process.env.E2E_SERVER_PORT ?? 8090}`}/mcp`;

const T_B = "route B: pick a coding agent, see its install steps, connect, and the agent offers the goals";
const T_OFF = "switch off: ?route=b shows route A";

installAcEmission(test, import.meta.url, {
  [T_B]: [AC(1), AC(3), AC(4), AC(9), AC(10), AC(11), AC(12)],
  [T_OFF]: [AC(1), AC(2), AC(12)],
});

test.describe.configure({ timeout: 150_000 });
test.beforeEach(async () => {
  await setNewExperience(true);
});
test.afterEach(async () => {
  await setNewExperience(false);
  // Outside production the switch is on by default; leave it as the server found it.
  await setGettingStartedB(true);
});

type Resources = { email: (p: string, d?: string) => string; slug: (p: string) => string };

/** Sign up, verify and set up a workspace through the real screens; lands on route A. */
async function arriveOnHome(page: Page, resources: Resources, prefix: string) {
  const email = resources.email(prefix, "memex.ai");
  const { verificationToken } = await signupWithToken({ email, password: PASSWORD });
  await page.goto(bareUrl(`/verify-email?token=${encodeURIComponent(verificationToken)}`), { waitUntil: "commit" });
  await expect(page.getByRole("heading", { name: /You're all set!/ })).toBeVisible({ timeout: 15_000 });
  await page.getByRole("button", { name: /Continue to your Memex/ }).click();
  await expect(page).toHaveURL(/\/onboarding/, { timeout: 15_000 });
  await page.getByLabel("Your name").fill("Sam Example");
  await page.getByLabel("Organization name").fill(`Harbour ${resources.slug(prefix)}`);
  await page.getByRole("button", { name: "Create workspace" }).click();
  await expect(page).toHaveURL(/\/[a-z0-9-]+\/main\/home$/, { timeout: 20_000 });
  const [namespace, memex] = new URL(page.url()).pathname.split("/").filter(Boolean);
  await expect(routeA(page)).toBeVisible({ timeout: 15_000 });
  return { namespace: namespace!, memex: memex! };
}

const routeA = (page: Page) => page.getByRole("heading", { name: "What do you want to achieve?" });
const routeB = (page: Page) => page.getByTestId("getting-started-b");
const panel = (page: Page) => page.getByTestId("onboarding-action-panel");
const rail = (page: Page) => page.getByRole("navigation", { name: "Where you are" });
// spec-643: the page tells the agent silently, so its lines are hidden rows, never drawn.
const pageEvents = (page: Page) => page.getByTestId("mindset-fake-silent");

/** A coding agent signed in as this user, speaking real MCP: its first call connects it. */
async function connectAgent(page: Page, request: APIRequestContext) {
  const minted = await page.evaluate(async () => {
    const res = await fetch("/api/mcp/tokens", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${localStorage.getItem("memex-auth-token")}` },
      body: JSON.stringify({ label: "journey agent" }),
    });
    return { status: res.status, body: await res.json() };
  });
  expect(minted.status, JSON.stringify(minted.body)).toBeLessThan(300);
  const token = (minted.body.token ?? minted.body.rawToken) as string;
  const res = await request.post(MCP_URL, {
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
    data: {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "cursor", version: "1.0.0" } },
    },
  });
  expect(res.ok(), `MCP initialize: ${res.status()}`).toBeTruthy();
}

test(T_B, async ({ page, request, resources }) => {
  await setGettingStartedB(true);
  const { namespace, memex } = await arriveOnHome(page, resources, "gsb");

  // Route A's Cursor steps, read off today's page, to compare with route B's.
  await page.getByRole("button", { name: /Plan what I'm building next/ }).click();
  await expect(page.getByText("Waiting for connection")).toBeVisible({ timeout: 15_000 });
  await page.getByLabel("Your coding agent", { exact: true }).selectOption("cursor");
  const stepsOnA = (await page.getByTestId("agent-install-picker").innerText()).trim();

  // ?route=b: the agent-first route, on the one shared Mindset host.
  await page.goto(bareUrl(`/${namespace}/${memex}/getting-started?route=b`));
  await expect(routeB(page)).toBeVisible({ timeout: 15_000 });
  await expect(routeA(page)).toHaveCount(0);
  await expect(page.getByTestId("mindset-agent-host")).toHaveAttribute("data-agent", "memex-onboarding");
  await expect(rail(page).locator('[aria-current="step"]')).toHaveText("Connect your coding agent");
  await waitForAgent(page);

  // The page opened the conversation itself, silently.
  await expect(pageEvents(page).first()).toContainText("[Getting Started] Getting Started opened.", { timeout: 15_000 });

  // The agent reads where the person is and shows the install picker.
  await queueAgentTurn(page, [
    { say: "Which coding agent do you use? Pick it and I'll show you how to connect it." },
    { tool: "onboarding_state" },
    { tool: "render_install_picker" },
  ]);
  await page.getByTestId("mindset-fake-input").fill("Hi");
  await page.getByTestId("mindset-fake-send").click();
  await expect(panel(page).getByTestId("agent-install-picker")).toBeVisible();

  // The person picks Cursor: the same steps route A shows, and the agent is told once.
  await panel(page).getByLabel("Your coding agent", { exact: true }).selectOption("cursor");
  await expect.poll(async () => (await panel(page).getByTestId("agent-install-picker").innerText()).trim()).toBe(stepsOnA);
  await expect(pageEvents(page).filter({ hasText: "Cursor was chosen as the coding agent." })).toHaveCount(1);
  await expect(rail(page).locator('[aria-current="step"]')).toHaveText("Connect your coding agent");

  // Cursor connects for real. Nobody tells the agent: the page notices, sends one line, and
  // the agent offers the goals as Scaffold Prompt Buttons.
  await queueAgentTurn(page, [
    { say: "I can see Cursor. What do you want to do first?" },
    { tool: "onboarding_state" },
    { tool: "render_prompt_buttons", args: { buttonIds: ["home-goal-plan", "home-goal-standards", "home-goal-prove", "home-goal-idea"] } },
  ]);
  await connectAgent(page, request);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(pageEvents(page).filter({ hasText: "Cursor just connected to Memex." })).toHaveCount(1, { timeout: 30_000 });
  await expect(rail(page).locator('[aria-current="step"]')).toHaveText("Your first spec");
  for (const goal of [/Plan what I'm building next/, /Give every agent the same coding standards/, /Prove a change I just made/, /Turn an idea into a Spec/]) {
    await expect(panel(page).getByRole("button", { name: goal })).toBeVisible();
  }
  const calls = await agentToolCalls(page);
  expect(calls.filter((c) => c.name === "onboarding_state").at(-1)?.result).toContain("coding agent connected: yes");
  expect(calls.every((c) => !c.result.startsWith("Error:")), JSON.stringify(calls)).toBe(true);
  // Exactly the page events the answer's changes called for: opened, chose Cursor, connected.
  await expect(pageEvents(page)).toHaveCount(3);

  // The choice is remembered for the tab; ?route=a goes back to route A.
  await page.goto(bareUrl(`/${namespace}/${memex}/getting-started`));
  await expect(routeB(page)).toBeVisible({ timeout: 15_000 });
  await page.goto(bareUrl(`/${namespace}/${memex}/getting-started?route=a`));
  await expect(routeA(page)).toBeVisible({ timeout: 15_000 });
  await expect(routeB(page)).toHaveCount(0);
});

test(T_OFF, async ({ page, resources }) => {
  await setGettingStartedB(false);
  const { namespace, memex } = await arriveOnHome(page, resources, "gsb-off");
  for (const path of ["getting-started?route=b", "home?route=b"]) {
    await page.goto(bareUrl(`/${namespace}/${memex}/${path}`));
    await expect(routeA(page)).toBeVisible({ timeout: 15_000 });
    await expect(routeB(page)).toHaveCount(0);
  }
});
