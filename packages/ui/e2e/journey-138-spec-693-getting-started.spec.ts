// Journey 138 — Getting Started from first view to first result (spec-693, reshaped by spec-695).
//
// A new person signs up cold, verifies and sets up a workspace through the real screens, and
// walks the page: first view (two numbered steps, add Memex then start the agent; Claude Code
// already chosen, its add command shown with the token masked) → Copy (a setup token is minted
// only now, and the real command is copied, not shown) → step 2's start line copied → the agent
// connects (live, no reload) → the agent writes its first Spec → "Your first result is ready".
// Step 2 has one line to copy and nothing to type. The agent side is real: a
// token minted for this user, then `initialize` and `tools/call` against /mcp, as journey-121
// does. No raw SQL (std-28). The other agents and the Settings switch are journey-139.
//
// The setup-command route is the real one: the journey watches every mint the page makes and
// requires each to be a 200 carrying an `mxt_` token in the add command, so a 404 or any other
// failure on that route fails the journey.

import type { APIRequestContext, Page } from "@playwright/test";
import {
  test,
  expect,
  bareUrl,
  installAcEmission,
  readUsageEvents,
  signupWithToken,
  tenantPath,
} from "./helpers/index.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-693/acs/ac-${n}`;
const AC695 = (n: number) => `mindset-prod/memex-building-itself/specs/spec-695/acs/ac-${n}`;
const AC631 = (n: number) => `mindset-prod/memex-building-itself/specs/spec-631/acs/ac-${n}`;
const AC630 = (n: number) => `mindset-prod/memex-building-itself/specs/spec-630/acs/ac-${n}`;
const AC634 = (n: number) => `mindset-prod/memex-building-itself/specs/spec-634/acs/ac-${n}`;
const PASSWORD = "correct-horse-battery-staple-9";
const MCP_URL = `${process.env.E2E_API_URL ?? `http://localhost:${process.env.E2E_SERVER_PORT ?? 8090}`}/mcp`;
const LIVE_MS = 25_000;
const MASK = "mxt_••••••••";
const SPEC_TITLE = "Invoice export";

const T_PAGE = "new user: first view, copy the command, connect, and the first Spec on Getting Started";
const T_PHONE = "phone width: the two steps fit the screen";

installAcEmission(test, import.meta.url, {
  [T_PAGE]: [
    AC(1), AC(15), AC695(5), AC695(11),
    AC631(1), AC631(4), AC631(6), AC631(11), AC631(15), AC631(18), AC630(1), AC630(15),
    AC634(6), AC634(7), AC634(9), AC634(16), AC634(24),
  ],
  [T_PHONE]: [AC(1), AC695(5)],
});

test.describe.configure({ timeout: 150_000 });

type Resources = { email: (p: string, d?: string) => string; slug: (p: string) => string };

async function arriveOnGettingStarted(page: Page, resources: Resources, prefix: string) {
  const email = resources.email(prefix, "memex.ai");
  const { verificationToken } = await signupWithToken({ email, password: PASSWORD });
  await page.goto(bareUrl(`/verify-email?token=${encodeURIComponent(verificationToken)}`), { waitUntil: "commit" });
  await expect(page.getByRole("heading", { name: /You're all set!/ })).toBeVisible({ timeout: 15_000 });
  await page.getByRole("button", { name: /Continue to your Memex/ }).click();
  await expect(page).toHaveURL(/\/onboarding/, { timeout: 15_000 });
  await page.getByLabel("Your name").fill("Sam Example");
  await page.getByLabel("Organization name").fill(`Harbour ${resources.slug(prefix)}`);
  await page.getByRole("button", { name: "Create workspace" }).click();
  await expect(page.getByTestId("home-setup-command")).toBeVisible({ timeout: 20_000 });
  await expect(page).toHaveURL(/\/[a-z0-9-]+\/main\/home$/);
  const [namespace, memex] = new URL(page.url()).pathname.split("/").filter(Boolean) as [string, string];
  return { email, namespace, memex, ref: `${namespace}/${memex}` };
}

/**
 * Watches the page's calls to the real setup-command route. Every answer must be a 200 whose
 * command is the add command carrying a fresh `mxt_` token; anything else is recorded
 * as a failure. Returns how many mint calls the page made and what each answered.
 */
function watchSetupCommand(page: Page) {
  type Answer = { status: number; settled: boolean; token?: string; command?: string };
  const calls = { count: 0, answers: [] as Answer[] };
  page.on("response", async (response) => {
    if (!response.url().endsWith("/api/getting-started/setup-command")) return;
    if (response.request().method() !== "POST") return;
    calls.count += 1;
    const answer: Answer = { status: response.status(), settled: false };
    calls.answers.push(answer);
    try {
      const body = (await response.json()) as { token?: string; command?: string };
      answer.token = body.token;
      answer.command = body.command;
    } catch {
      // A non-JSON body leaves token/command unset, which the assertions report.
    }
    answer.settled = true;
  });
  return calls;
}

/** Every mint so far answered 200 with the add command carrying its `mxt_` token. */
async function expectRealMints(calls: ReturnType<typeof watchSetupCommand>, count: number) {
  await expect.poll(() => calls.answers.filter((a) => a.settled).length).toBe(count);
  for (const answer of calls.answers) {
    expect(answer.status, JSON.stringify(answer)).toBe(200);
    expect(answer.token).toMatch(/^mxt_[A-Za-z0-9_-]+$/);
    expect(answer.command).toContain(answer.token!);
    expect(answer.command).toContain("mxt_");
    // spec-695: the add only. Starting the agent is step 2's own line, so the mint never carries it.
    expect(answer.command).toMatch(SETUP_SHAPE(answer.token!));
    expect(answer.command).not.toContain("Set me up in Memex");
  }
}

/** A coding agent signed in as this user, speaking real MCP. */
async function connectAgent(page: Page, request: APIRequestContext) {
  const minted = await page.evaluate(async () => {
    const res = await fetch("/api/mcp/tokens", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${localStorage.getItem("memex-auth-token")}`,
      },
      body: JSON.stringify({ label: "journey agent" }),
    });
    return { status: res.status, body: await res.json() };
  });
  expect(minted.status, JSON.stringify(minted.body)).toBeLessThan(300);
  const token = (minted.body.token ?? minted.body.rawToken) as string;
  expect(token).toMatch(/^mxt_/);
  const rpc = async (method: string, params: Record<string, unknown>) => {
    const res = await request.post(MCP_URL, {
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      data: { jsonrpc: "2.0", id: 1, method, params },
    });
    expect(res.ok(), `MCP ${method}: ${res.status()}`).toBeTruthy();
    const line = (await res.text()).split("\n").find((l) => l.startsWith("data: "));
    return line ? JSON.parse(line.slice(6)) : null;
  };
  await rpc("initialize", {
    protocolVersion: "2025-03-26",
    capabilities: {},
    clientInfo: { name: "claude-code", version: "1.0.0" },
  });
  return {
    createDoc: async (args: Record<string, unknown>) => {
      const reply = await rpc("tools/call", { name: "create_doc", arguments: args });
      expect(reply?.result?.isError, JSON.stringify(reply?.result)).toBeFalsy();
    },
  };
}

const nav = (page: Page) => page.getByTestId("primary-nav");
const navItem = (page: Page, name: string) => nav(page).getByRole("link", { name, exact: true });
const commandText = (page: Page) => page.getByTestId("home-setup-command-text");
const status = (page: Page) => page.getByTestId("home-connection-status");
// spec-695: step 1 is the add alone, for every project. No remove prefix (that is in the
// collapsed help) and no start: starting Claude Code is step 2's own line.
const SETUP_SHAPE = (token: string) =>
  new RegExp(
    `^claude mcp add --scope user --transport http memex https?://\\S+/mcp --header "Authorization: Bearer ${token}"$`,
  );
const START_LINE = 'claude "Set me up in Memex"';
const clipboard = (page: Page) => page.evaluate(() => navigator.clipboard.readText());

test(T_PAGE, async ({ page, context, request, resources }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const startedAt = new Date(Date.now() - 1000);
  const mints = watchSetupCommand(page);
  const { email, namespace, memex, ref } = await arriveOnGettingStarted(page, resources, "j138");

  // ── First view: two steps, Claude Code chosen, its whole command with the token masked ─
  await expect(page.getByRole("heading", { level: 1, name: "Getting Started" })).toBeVisible();
  await expect(page.getByTestId("home-intro")).toHaveText(
    "Memex works through your coding agent. Two steps: add Memex to your agent, then start it.",
  );
  for (const name of ["Getting Started", "Specs", "Standards"]) await expect(navItem(page, name)).toBeVisible();
  await expect(page.locator("video, iframe")).toHaveCount(0);
  // spec-695: exactly two numbered steps, add then start, each an h2.
  await expect(page.locator('[data-testid^="home-step-"]')).toHaveCount(2);
  const step1 = page.getByTestId("home-step-1");
  const step2 = page.getByTestId("home-step-2");
  // The step number is drawn in a badge for the eye and named "Step N:" for a screen reader.
  await expect(step1.getByRole("heading", { level: 2, name: "Step 1: Add Memex to Claude Code", exact: true })).toBeVisible();
  await expect(step2.getByRole("heading", { level: 2, name: "Step 2: Start Claude Code with Memex", exact: true })).toBeVisible();
  const agents = page.getByRole("group", { name: "Your coding agent" });
  await expect(agents.getByRole("radio", { name: "Claude Code", exact: true })).toBeChecked();
  await expect(step1).toContainText(
    "Paste this into a terminal. It adds Memex for every project on this computer, already signed in.",
  );
  await expect(commandText(page)).toHaveAttribute("data-state", "masked");
  await expect(commandText(page)).toHaveText(SETUP_SHAPE("mxt_••••••••"));
  await expect(page.getByRole("button", { name: /Copy command/ })).toBeVisible();
  // No shell toggle: the one line serves every shell. Removing an older entry and the Windows
  // note are kept out of the main path, in the collapsed help under step 1.
  await expect(page.getByRole("button", { name: /macOS \/ Linux|Windows/ })).toHaveCount(0);
  const help = step1.getByTestId("home-install-help");
  await expect(help).toContainText("Added Memex to Claude Code before, or using Windows?");
  await expect(help).toContainText("claude mcp remove --scope local memex");
  await expect(help).toContainText("claude mcp remove --scope user memex");
  expect(await help.getAttribute("open")).toBeNull();
  // spec-695 ac-5: step 2 is one line to copy, with no box to type in and no example exchange.
  await expect(step2.getByTestId("home-start-line")).toHaveText(START_LINE);
  await expect(step2.getByRole("button", { name: "Copy the Claude Code start command" })).toBeVisible();
  await expect(step2.getByTestId("home-start-outcome")).toContainText("offers to plan that with you as your first Spec");
  await expect(step2.getByTestId("home-connection-status")).toBeVisible();
  await expect(page.getByTestId("home-example")).toHaveCount(0);
  await expect(page.getByTestId("home-then-say")).toHaveCount(0);
  await expect(page.getByTestId("home-phrases")).toHaveCount(0);
  await expect(page.getByTestId("home-phrase")).toHaveCount(0);
  await expect(page.getByTestId("first-run-home").locator("textarea, input[type=text]")).toHaveCount(0);
  await expect(page.getByTestId("first-run-home")).not.toContainText(/link (this|your) repo|CLAUDE\.md/i);
  // spec-693 dec-6: no goal cards, no Continue, no prompt to paste.
  await expect(page.getByText("What should your agent do first?")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Continue" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Copy the prompt" })).toHaveCount(0);
  await expect(status(page)).toHaveText("Waiting for your agent to connect", { timeout: 15_000 });
  // Nothing is minted on page load.
  expect(mints.count).toBe(0);

  // ── Copy: the token is minted now, and the real command is copied and shown ──
  await page.getByRole("button", { name: /Copy command/ }).click();
  await expect(page.getByRole("button", { name: /Copied/ })).toBeVisible();
  // The token goes to the clipboard, never onto the screen.
  await expect(commandText(page)).toHaveAttribute("data-state", "masked");
  const copied = await clipboard(page);
  expect(copied).toMatch(SETUP_SHAPE("mxt_[A-Za-z0-9_-]+"));
  expect(copied).not.toContain(MASK);
  await expect(commandText(page)).not.toContainText(mints.answers[0]!.token!);
  expect(mints.count).toBe(1);
  await expectRealMints(mints, 1);
  expect(copied).toBe(mints.answers[0]!.command);
  // Copying again asks for a fresh token.
  await page.getByRole("button", { name: /Copied|Copy command/ }).click();
  await expect.poll(() => mints.count).toBe(2);
  await expect.poll(() => clipboard(page)).not.toBe(copied);
  await expectRealMints(mints, 2);
  expect(mints.answers[1]!.token).not.toBe(mints.answers[0]!.token);
  expect(await clipboard(page)).toBe(mints.answers[1]!.command);

  // ── Step 2: the start line is copied as is, and mints nothing ───────────────
  await page.getByRole("button", { name: "Copy the Claude Code start command" }).click();
  await expect(page.getByRole("button", { name: "Copy the Claude Code start command" })).toHaveText("Copied");
  await expect.poll(() => clipboard(page)).toBe(START_LINE);
  expect(mints.count).toBe(2);

  // ── Not at the dev machine: the steps by email, with no goal in the request ─
  const emailBodies: string[] = [];
  page.on("request", (req) => {
    if (req.url().endsWith("/home/setup-email")) emailBodies.push(req.postData() ?? "");
  });
  await page.getByRole("button", { name: "Email me these steps" }).click();
  await expect(page.getByText("Sent. Check your inbox.")).toBeVisible({ timeout: 15_000 });
  expect(emailBodies.map((body) => JSON.parse(body))).toEqual([{}]);

  // ── The agent connects: seen with no reload ─────────────────────────────────
  const agent = await connectAgent(page, request);
  await expect(status(page)).toHaveText("Connected. Your agent is setting you up.", { timeout: LIVE_MS });
  await expect(page).toHaveURL(/\/home$/);

  // ── The agent writes the first Spec ─────────────────────────────────────────
  await agent.createDoc({ memex: ref, title: SPEC_TITLE, purpose: "Finance needs a monthly export." });
  await expect(page.getByText("Your first result is ready")).toBeVisible({ timeout: LIVE_MS });
  await expect(page.getByTestId("home-setup-command")).toHaveCount(0);
  const link = page.getByTestId("home-first-result");
  await expect(link).toHaveText("Open your Spec");
  const handle = ((await link.getAttribute("href")) ?? "").match(/spec-\d+/)?.[0];
  expect(handle).toBeTruthy();
  await expect(page.getByTestId("home-what-next")).toBeVisible();
  await expect(page.getByTestId("home-phrase")).toHaveCount(0);

  await expect
    .poll(
      async () => {
        const { events, userId } = await readUsageEvents(email, startedAt);
        const names = events.filter((e) => e.actorUserId === userId).map((e) => e.name);
        return ["home.viewed", "connect.install_action", "mcp.connected", "activation.first_agent_result"].filter(
          (name) => !names.includes(name),
        );
      },
      { timeout: 20_000 },
    )
    .toEqual([]);
  const { events, userId } = await readUsageEvents(email, startedAt);
  const mine = events.filter((e) => e.actorUserId === userId);
  expect(mine.map((e) => e.name)).not.toContain("home.goal_selected");
  expect(mine.map((e) => e.name)).not.toContain("getting_started.phrase_copied");

  await link.click();
  await expect(page).toHaveURL(new RegExp(`/${namespace}/${memex}/specs/${handle}$`), { timeout: 15_000 });

  // The next visit lands on Specs; Getting Started stays in the sidebar until it is hidden.
  await page.goto(tenantPath(namespace, memex, "/home"));
  await expect(page).toHaveURL(new RegExp(`/${namespace}/${memex}/specs$`), { timeout: 15_000 });
  await navItem(page, "Getting Started").click();
  await expect(page).toHaveURL(new RegExp(`/${namespace}/${memex}/getting-started$`));
  await expect(page.getByText("Your first result is ready")).toBeVisible({ timeout: 15_000 });
  await page.getByRole("button", { name: "Hide Getting Started" }).click();
  await expect(page).toHaveURL(new RegExp(`/${namespace}/${memex}/specs$`), { timeout: 15_000 });
  await expect(navItem(page, "Getting Started")).toHaveCount(0);
});

test(T_PHONE, async ({ page, resources }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await arriveOnGettingStarted(page, resources, "j138-phone");
  await expect(page.getByRole("button", { name: /Copy command/ })).toBeVisible();
  await expect(page.getByTestId("home-step-2")).toBeVisible();
  await expect(page.getByRole("button", { name: "Email me these steps" })).toBeVisible();
  const widths = await page.evaluate(() => ({
    page: document.documentElement.scrollWidth,
    home: document.querySelector('[data-testid="first-run-home"]')!.getBoundingClientRect().width,
  }));
  expect(widths.page).toBeLessThanOrEqual(390);
  expect(widths.home).toBe(390);
  // Every copy control (step 1's command, step 2's start line) is a 44px tall target.
  const copyButtons = await page.getByRole("button", { name: /^Copy / }).all();
  expect(copyButtons.length).toBeGreaterThanOrEqual(2);
  for (const button of copyButtons) {
    const box = (await button.boundingBox())!;
    expect(box.height).toBeGreaterThanOrEqual(44);
  }
});
