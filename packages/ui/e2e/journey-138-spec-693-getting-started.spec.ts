// Journey 138 — spec-693: Getting Started is one command to copy and four things to say.
//
// A new person signs up cold, verifies and sets up a workspace through the real screens, and
// walks the page: first view (the whole command, token masked, nothing to choose) → Copy (a
// setup token is minted only now, and the real command is copied and shown) → the other agents'
// install steps, each followed by the setup line → the agent connects (live, no reload) → the
// agent writes its first Spec → "Your first result is ready" and "What to say next", naming that
// Spec. The agent side is real: a token minted for this user, then `initialize` and `tools/call`
// against /mcp, as journey-121 does. No raw SQL (std-28).
//
// The setup-command route (spec-693 t-2) is the real one: the journey watches every mint the
// page makes and requires each to be a 200 carrying an `mxt_` token and the setup line, so a
// 404 or any other failure on that route fails the journey.

import type { APIRequestContext, Page } from "@playwright/test";
import { AGENT_PHRASES } from "@memex/shared";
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
const AC631 = (n: number) => `mindset-prod/memex-building-itself/specs/spec-631/acs/ac-${n}`;
const AC630 = (n: number) => `mindset-prod/memex-building-itself/specs/spec-630/acs/ac-${n}`;
const AC634 = (n: number) => `mindset-prod/memex-building-itself/specs/spec-634/acs/ac-${n}`;
const PASSWORD = "correct-horse-battery-staple-9";
const MCP_URL = `${process.env.E2E_API_URL ?? `http://localhost:${process.env.E2E_SERVER_PORT ?? 8090}`}/mcp`;
const LIVE_MS = 25_000;
const MASK = "mxt_••••••••";
const SPEC_TITLE = "Invoice export";

const T_PAGE = "new user: first view, copy the command, connect, and the first Spec on Getting Started";
const T_PHONE = "phone width: the command and the phrases fit the screen";

installAcEmission(test, import.meta.url, {
  [T_PAGE]: [
    AC(1), AC(5), AC(15),
    AC631(1), AC631(4), AC631(6), AC631(11), AC631(15), AC631(18), AC630(1), AC630(15),
    AC634(6), AC634(7), AC634(9), AC634(16), AC634(24),
  ],
  [T_PHONE]: [AC(1)],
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
 * command carries a fresh `mxt_` token and ends with the setup line; anything else is recorded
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

/** Every mint so far answered 200 with an `mxt_` command ending in the setup line. */
async function expectRealMints(calls: ReturnType<typeof watchSetupCommand>, count: number) {
  await expect.poll(() => calls.answers.filter((a) => a.settled).length).toBe(count);
  for (const answer of calls.answers) {
    expect(answer.status, JSON.stringify(answer)).toBe(200);
    expect(answer.token).toMatch(/^mxt_[A-Za-z0-9_-]+$/);
    expect(answer.command).toContain(answer.token!);
    expect(answer.command).toContain("mxt_");
    expect(answer.command).toContain("Set me up in Memex");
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
const otherAgents = (page: Page) => page.getByTestId("home-other-agents");
const phrases = (page: Page) => page.getByTestId("home-phrase");
const clipboard = (page: Page) => page.evaluate(() => navigator.clipboard.readText());

test(T_PAGE, async ({ page, context, request, resources }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const startedAt = new Date(Date.now() - 1000);
  const mints = watchSetupCommand(page);
  const { email, namespace, memex, ref } = await arriveOnGettingStarted(page, resources, "j138");

  // ── First view: the whole command, its token masked, nothing to choose ──────
  await expect(page.getByRole("heading", { level: 1, name: "Getting Started" })).toBeVisible();
  await expect(page.getByTestId("home-intro")).toHaveText(
    "Paste this into a terminal in your project folder. Claude Code connects to Memex and sets you up.",
  );
  for (const name of ["Getting Started", "Specs", "Standards"]) await expect(navItem(page, name)).toBeVisible();
  await expect(page.locator("video, iframe")).toHaveCount(0);
  await expect(commandText(page)).toHaveAttribute("data-state", "masked");
  await expect(commandText(page)).toContainText(/^claude mcp add --transport http memex https?:\/\/\S+\/mcp --header "Authorization: Bearer mxt_••••••••" && claude "Set me up in Memex"$/);
  await expect(page.getByRole("button", { name: /Copy command/ })).toBeVisible();
  // spec-693 dec-6: no goal cards, no Continue, no numbered steps, no prompt to paste.
  await expect(page.getByText("What should your agent do first?")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Continue" })).toHaveCount(0);
  await expect(page.locator("button[aria-pressed]")).toHaveCount(0);
  await expect(page.locator('[data-testid^="home-step-"]')).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Copy the prompt" })).toHaveCount(0);
  // The phrases wait for a connected agent; the status sits inside the command block.
  await expect(page.getByTestId("home-phrases")).toHaveCount(0);
  await expect(page.getByTestId("home-setup-command").getByTestId("home-connection-status")).toBeVisible();
  await expect(status(page)).toHaveText("Waiting for your agent to connect", { timeout: 15_000 });
  // Nothing is minted on page load.
  expect(mints.count).toBe(0);

  // ── Copy: the token is minted now, and the real command is copied and shown ──
  await page.getByRole("button", { name: /Copy command/ }).click();
  await expect(page.getByRole("button", { name: /Copied/ })).toBeVisible();
  // The token goes to the clipboard, never onto the screen.
  await expect(commandText(page)).toHaveAttribute("data-state", "masked");
  const copied = await clipboard(page);
  expect(copied).toMatch(/^claude mcp add --transport http memex https?:\/\/\S+\/mcp --header "Authorization: Bearer mxt_[A-Za-z0-9_-]+" && claude "Set me up in Memex"$/);
  expect(copied).not.toContain(MASK);
  await expect(commandText(page)).not.toContainText(mints.answers[0]!.token);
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

  // ── Other agents: their own install steps, each followed by the setup line ──
  await otherAgents(page).getByText("Using Cursor, VS Code, Codex or the Claude app?").click();
  const picker = otherAgents(page).getByLabel("Your coding agent", { exact: true });
  await picker.selectOption("vscode");
  await expect(otherAgents(page).getByText(/^Click Add to VS Code\. When VS Code asks, click Install/)).toBeVisible();
  await expect(otherAgents(page).getByRole("link", { name: "Add to VS Code" })).toHaveAttribute(
    "href",
    /^https:\/\/vscode\.dev\/redirect\?url=vscode%3Amcp%2Finstall/,
  );
  const shownUrl = (await page.getByTestId("home-install-block").textContent())!;
  expect(shownUrl).toMatch(/^https?:\/\/.+\/mcp$/);
  await otherAgents(page).getByRole("button", { name: "Copy the VS Code configuration" }).click();
  await expect.poll(async () => JSON.parse(await clipboard(page))).toEqual({
    servers: { memex: { type: "http", url: shownUrl } },
  });
  await expect(page.getByTestId("home-then-say")).toHaveText("Then say: Set me up in Memex");
  await picker.selectOption("cursor");
  await expect(otherAgents(page).getByRole("link", { name: "Add to Cursor" })).toHaveAttribute("href", /^cursor:\/\//);
  await otherAgents(page).getByRole("button", { name: "Copy the Cursor configuration" }).click();
  await expect.poll(async () => JSON.parse(await clipboard(page))).toEqual({ mcpServers: { memex: { url: shownUrl } } });
  await expect(page.getByTestId("home-then-say")).toHaveText("Then say: Set me up in Memex");
  await expect(otherAgents(page)).not.toContainText(/mxt_|Bearer|Authorization/);
  // This local, plain-HTTP server cannot be reached from the Claude app: back to the command.
  await picker.selectOption("claude-app");
  await expect(otherAgents(page).getByText(/Claude app can't connect to a Memex running on this computer/)).toBeVisible();
  await otherAgents(page).getByRole("button", { name: "Use Claude Code instead" }).click();
  await expect(otherAgents(page)).not.toHaveAttribute("open");
  await expect(page.getByRole("button", { name: /Copy command|Copied/ })).toBeFocused();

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

  // ── Connected: the four phrases appear, from the shared list, in order ─────
  await expect(page.getByRole("heading", { name: "What to say to your agent" })).toBeVisible();
  await expect(phrases(page)).toHaveText([...AGENT_PHRASES]);
  await page.getByRole("button", { name: `Copy "${AGENT_PHRASES[2]}"` }).click();
  await expect.poll(() => clipboard(page)).toBe(AGENT_PHRASES[2]);

  // ── The agent writes the first Spec ─────────────────────────────────────────
  await agent.createDoc({ memex: ref, title: SPEC_TITLE, purpose: "Finance needs a monthly export." });
  await expect(page.getByText("Your first result is ready")).toBeVisible({ timeout: LIVE_MS });
  await expect(page.getByTestId("home-setup-command")).toHaveCount(0);
  const link = page.getByTestId("home-first-result");
  await expect(link).toHaveText("Open your Spec");
  const handle = ((await link.getAttribute("href")) ?? "").match(/spec-\d+/)?.[0];
  expect(handle).toBeTruthy();
  await expect(page.getByRole("heading", { name: "What to say next" })).toBeVisible();
  await expect(phrases(page)).toHaveText(AGENT_PHRASES.map((phrase) => phrase.replace("spec-1", handle!)));

  await expect
    .poll(
      async () => {
        const { events, userId } = await readUsageEvents(email, startedAt);
        const names = events.filter((e) => e.actorUserId === userId).map((e) => e.name);
        return ["home.viewed", "connect.install_action", "getting_started.phrase_copied", "mcp.connected", "activation.first_agent_result"].filter(
          (name) => !names.includes(name),
        );
      },
      { timeout: 20_000 },
    )
    .toEqual([]);
  const { events, userId } = await readUsageEvents(email, startedAt);
  const mine = events.filter((e) => e.actorUserId === userId);
  expect(mine.map((e) => e.name)).not.toContain("home.goal_selected");
  expect(mine.filter((e) => e.name === "getting_started.phrase_copied").map((e) => e.props)).toEqual([{ index: 2 }]);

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

test(T_PHONE, async ({ page, request, resources }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await arriveOnGettingStarted(page, resources, "j138-phone");
  await expect(page.getByRole("button", { name: /Copy command/ })).toBeVisible();
  await expect(page.getByRole("button", { name: "Email me these steps" })).toBeVisible();
  // The phrases appear once an agent connects; measure the page with them on it.
  await connectAgent(page, request);
  await expect(phrases(page)).toHaveCount(AGENT_PHRASES.length, { timeout: LIVE_MS });
  const widths = await page.evaluate(() => ({
    page: document.documentElement.scrollWidth,
    home: document.querySelector('[data-testid="first-run-home"]')!.getBoundingClientRect().width,
  }));
  expect(widths.page).toBeLessThanOrEqual(390);
  expect(widths.home).toBe(390);
  // Every copy control is a 44px target.
  for (const button of await page.getByRole("button", { name: /^Copy / }).all()) {
    const box = (await button.boundingBox())!;
    expect(box.height).toBeGreaterThanOrEqual(44);
    expect(box.width).toBeGreaterThanOrEqual(44);
  }
});
