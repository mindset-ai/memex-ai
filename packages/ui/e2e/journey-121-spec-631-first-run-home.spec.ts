// Journey 121 — spec-631: Home in the new experience.
//
// Each person signs up cold, verifies and sets up a workspace through the real screens. The
// agent's side is real too: a token minted for that user, then `initialize` and `tools/call`
// against /mcp, so the connection and the first result reach the page the way they do in use.
// The release switch is read live, so these journeys turn it on and always restore it.

import type { APIRequestContext, Page } from "@playwright/test";
import {
  test,
  expect,
  bareUrl,
  createInvite,
  ensureUser,
  installAcEmission,
  readUsageEvents,
  seedOrg,
  signupWithToken,
  tenantPath,
} from "./helpers/index.js";
import { seedOrgTenant } from "./helpers/retained.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-631/acs/ac-${n}`;
const AC630 = (n: number) => `mindset-prod/memex-building-itself/specs/spec-630/acs/ac-${n}`;
const AC634 = (n: number) => `mindset-prod/memex-building-itself/specs/spec-634/acs/ac-${n}`;
const AC652 = (n: number) => `mindset-prod/memex-building-itself/specs/spec-652/acs/ac-${n}`;
const PASSWORD = "correct-horse-battery-staple-9";
const MCP_URL = `${process.env.E2E_API_URL ?? `http://localhost:${process.env.E2E_SERVER_PORT ?? 8090}`}/mcp`;
const LIVE_MS = 25_000;

const T_LISTED = "listed goal: land on Home, copy both steps, connect a real agent and open its first result";
const T_PLAN = "plan a feature: the prompt by hand, the email, and a Spec ends Home, then Build a Spec names it";
const T_EMPTY = "before the first result: Specs leads back to Home and offers no browser creation";
const T_SLOW_SETUP = "slow setup: a Specs click made while setup is still finishing is not undone";
const T_EXISTING = "existing user: keeps the landing, the sidebar and Spec creation";
const T_INVITED = "invited user: keeps their landing and gets connect-first Getting Started until they hide it";
const T_DEEP = "deep link: a new user reaches the page they asked for";
const T_PHONE = "phone width: Home fits the screen with the navigation folded above it";

installAcEmission(test, import.meta.url, {
  [T_LISTED]: [
    AC(1), AC(2), AC(3), AC(4), AC(8), AC(11), AC(15), AC(17), AC(18), AC630(1), AC630(15),
    AC634(5), AC634(6), AC634(7), AC634(9), AC634(16),
    AC634(18), AC634(19), AC634(20), AC634(21), AC634(22), AC634(23), AC634(24),
    AC652(1), AC652(2), AC652(3), AC652(4), AC652(5),
  ],
  [T_PLAN]: [
    AC(2), AC(4), AC(6), AC(8), AC(11), AC630(15), AC634(5), AC634(18), AC634(20), AC634(22), AC634(23),
    AC652(3), AC652(7),
  ],
  [T_EMPTY]: [AC(5), AC(9), AC(14), AC634(16)],
  [T_EXISTING]: [AC(10), AC(12), AC630(15)],
  [T_INVITED]: [AC(7), AC(12), AC634(25), AC634(27)],
  [T_DEEP]: [AC(7), AC(12)],
  [T_PHONE]: [AC(1), AC(6), AC634(18), AC652(2)],
});

test.describe.configure({ timeout: 150_000 });

type Resources = { email: (p: string, d?: string) => string; slug: (p: string) => string };

async function verify(page: Page, token: string) {
  await page.goto(bareUrl(`/verify-email?token=${encodeURIComponent(token)}`), { waitUntil: "commit" });
  await expect(page.getByRole("heading", { name: /You're all set!/ })).toBeVisible({ timeout: 15_000 });
  await page.getByRole("button", { name: /Continue to your Memex/ }).click();
}

/** Sign up and finish setup. Returns the user's email and their Memex's address. */
async function arriveOnHome(page: Page, resources: Resources, prefix: string) {
  const email = resources.email(prefix, "memex.ai");
  const { verificationToken } = await signupWithToken({ email, password: PASSWORD });
  await verify(page, verificationToken);
  await expect(page).toHaveURL(/\/onboarding/, { timeout: 15_000 });
  await page.getByLabel("Your name").fill("Sam Example");
  await page.getByLabel("Organization name").fill(`Harbour ${resources.slug(prefix)}`);
  await page.getByRole("button", { name: "Create workspace" }).click();
  await expect(page).toHaveURL(/\/[a-z0-9-]+\/main\/home$/, { timeout: 20_000 });
  await expect(page.getByRole("heading", { name: "What should your agent do first?" })).toBeVisible({
    timeout: 15_000,
  });
  // Read the address once Home has drawn: setup passes through "/" on its way here (journey-130
  // "landing" records it), so the URL right after the first match can be the bare origin.
  await expect(page).toHaveURL(/\/[a-z0-9-]+\/main\/home$/);
  const [namespace, memex] = new URL(page.url()).pathname.split("/").filter(Boolean);
  return { email, namespace: namespace!, memex: memex!, ref: `${namespace}/${memex}` };
}

const nav = (page: Page) => page.getByTestId("primary-nav");
const navItem = (page: Page, name: string) => nav(page).getByRole("link", { name, exact: true });
// spec-634 issue-11: a guided checklist, 1 goal, 2 connect, 3 prompt, one step open at a time.
const stepOne = (page: Page) => page.getByTestId("home-step-1");
const stepTwo = (page: Page) => page.getByTestId("home-step-2");
const stepThree = (page: Page) => page.getByTestId("home-step-3");
const agentPicker = (page: Page) => page.getByLabel("Your coding agent", { exact: true });
const openSteps = (page: Page) => page.locator('[data-testid^="home-step-"][data-state="open"]');
const promptText = (page: Page) => page.getByTestId("home-prompt");
// spec-652: choosing a goal shows what it asks; Continue moves on.
const goalCard = (page: Page, name: RegExp) => stepOne(page).getByRole("button", { name });
const continueOn = (page: Page) => stepOne(page).getByRole("button", { name: "Continue" }).click();
const clipboard = (page: Page) => page.evaluate(() => navigator.clipboard.readText());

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

test(T_LISTED, async ({ page, context, request, resources }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const startedAt = new Date(Date.now() - 1000);
  const { email, namespace, memex, ref } = await arriveOnHome(page, resources, "h-listed");

  // The cut-down shell: Getting Started, Specs, Inbox (spec-646) and Standards, with no video
  // and nothing chosen.
  // spec-634 issue-8: the page is called Getting Started and keeps its /home address.
  await expect(page.getByRole("heading", { level: 1, name: "Getting Started" })).toBeVisible();
  await expect(navItem(page, "Getting Started")).toBeVisible({ timeout: 15_000 });
  await expect(navItem(page, "Specs")).toBeVisible();
  await expect(navItem(page, "Inbox")).toBeVisible();
  await expect(navItem(page, "Standards")).toBeVisible();
  for (const hidden of ["Drift map", "Skills", "QA Reports", "Pulse", "Insights"]) {
    await expect(navItem(page, hidden)).toHaveCount(0);
  }
  await expect(page.locator("video, iframe")).toHaveCount(0);
  // spec-634 issue-11: only step 1 is open, nothing is chosen, and the later steps show
  // only their titles.
  await expect(openSteps(page)).toHaveCount(1);
  await expect(stepOne(page)).toHaveAttribute("data-state", "open");
  await expect(stepOne(page).getByRole("button", { pressed: true })).toHaveCount(0);
  await expect(stepTwo(page)).toHaveAttribute("data-state", "todo");
  await expect(stepThree(page)).toHaveAttribute("data-state", "todo");
  await expect(promptText(page)).toHaveCount(0);

  // spec-652: four goals, each saying what it does. A new Memex has no Spec, so Build a Spec
  // says to plan one first.
  for (const name of [/^Plan a new feature/, /^Build a Spec/, /^Run a drift report/, /^Teach me about Memex/]) {
    await expect(goalCard(page, name)).toBeVisible();
  }
  await expect(stepOne(page).locator("button[aria-pressed]")).toHaveCount(4);
  await expect(page.getByTestId("home-goal-build-description")).toHaveText(
    "Plan a feature first, then build it here with sub-agents",
  );
  await goalCard(page, /^Build a Spec/).click();
  await expect(page.getByTestId("home-goal-say")).toHaveText("Build one of my Specs");

  // Choosing the drift report shows the sentence and what you get. The full prompt is only in
  // step 3, and step 1 has no field to type a goal into.
  await goalCard(page, /^Run a drift report/).click();
  await expect(stepOne(page)).toHaveAttribute("data-state", "open");
  await expect(page.getByTestId("home-goal-say")).toHaveText("Import our coding standards into Memex and run a drift report");
  await expect(page.getByTestId("home-goal-gets")).toHaveText(
    "Your conventions saved as Standards, and every place the code doesn't follow them, in the Inbox",
  );
  await expect(page.getByTestId("home-goal-full-prompt")).toHaveCount(0);
  await expect(stepOne(page).getByRole("textbox")).toHaveCount(0);
  await expect(promptText(page)).toHaveCount(0);

  // Continue folds step 1 to a summary and opens step 2.
  await continueOn(page);
  await expect(stepOne(page)).toHaveAttribute("data-state", "done");
  await expect(stepOne(page).getByTestId("home-step-summary")).toHaveText("Run a drift report");
  await expect(stepTwo(page)).toHaveAttribute("data-state", "open");
  await expect(stepTwo(page).getByRole("heading", { name: "Connect your coding agent" })).toBeFocused();

  // Change reopens step 1 with the goal kept; choosing it again and Continue moves back on.
  await stepOne(page).getByRole("button", { name: "Change your goal" }).click();
  await expect(openSteps(page)).toHaveCount(1);
  await expect(goalCard(page, /^Run a drift report/)).toHaveAttribute("aria-pressed", "true");
  await goalCard(page, /^Run a drift report/).click();
  await continueOn(page);
  await expect(stepTwo(page)).toHaveAttribute("data-state", "open");

  // Step 2: Claude Code by default, with this environment's command.
  await expect(stepTwo(page).getByText("Waiting for connection")).toBeVisible({ timeout: 15_000 });
  await expect(agentPicker(page)).toHaveValue("claude-code");
  await page.getByRole("button", { name: /Copy the Claude Code install command/ }).click();
  await expect.poll(() => clipboard(page)).toMatch(/^claude mcp add --transport http memex https?:\/\/.+\/mcp$/);

  // spec-634 issue-3: VS Code and Cursor each give an ordered instruction, one install link
  // and a URL-only configuration to copy when the link does not open the editor.
  await agentPicker(page).selectOption("vscode");
  await expect(stepTwo(page).getByText(/^Click Add to VS Code\. When VS Code asks, click Install/)).toBeVisible();
  await expect(stepTwo(page).getByText(/Copilot Chat in Agent mode/)).toBeVisible();
  await expect(stepTwo(page).getByRole("link", { name: "Add to VS Code" })).toHaveAttribute(
    "href",
    /^https:\/\/vscode\.dev\/redirect\?url=vscode%3Amcp%2Finstall/,
  );
  const shownUrl = (await page.getByTestId("home-install-block").textContent())!;
  expect(shownUrl).toMatch(/^https?:\/\/.+\/mcp$/);
  await page.getByRole("button", { name: "Copy the VS Code configuration" }).click();
  await expect.poll(async () => JSON.parse(await clipboard(page))).toEqual({
    servers: { memex: { type: "http", url: shownUrl } },
  });
  await agentPicker(page).selectOption("cursor");
  await expect(stepTwo(page).getByRole("link", { name: "Add to Cursor" })).toHaveAttribute("href", /^cursor:\/\//);
  await page.getByRole("button", { name: "Copy the Cursor configuration" }).click();
  await expect.poll(async () => JSON.parse(await clipboard(page))).toEqual({ mcpServers: { memex: { url: shownUrl } } });

  // spec-634 issue-4: this local, plain-HTTP server cannot be reached from the Claude app,
  // so it says so and offers Claude Code instead of a link that cannot work.
  await agentPicker(page).selectOption("claude-app");
  await expect(stepTwo(page).getByText(/Claude app can't connect to a Memex running on this computer/)).toBeVisible();
  await expect(stepTwo(page).getByRole("link")).toHaveCount(0);
  await stepTwo(page).getByRole("button", { name: "Use Claude Code instead" }).click();
  await expect(agentPicker(page)).toHaveValue("claude-code");

  // A connection is seen with no reload: step 2 folds to "<agent> connected" and the
  // prompt step opens by itself. It does not end Getting Started.
  const agent = await connectAgent(page, request);
  await expect(stepTwo(page).getByTestId("home-step-summary")).toHaveText("Claude Code connected", { timeout: LIVE_MS });
  await expect(stepThree(page)).toHaveAttribute("data-state", "open");
  await expect(openSteps(page)).toHaveCount(1);
  await expect(agentPicker(page)).toHaveCount(0);
  await expect(stepThree(page).getByText("Waiting for your first result")).toBeVisible();

  // Step 3: the chosen goal's prompt.
  await expect(promptText(page)).toContainText("Find the coding standards in this codebase");
  await expect(promptText(page)).toContainText("at most the five most important per Standard");
  await page.getByRole("button", { name: "Copy the prompt" }).click();
  // spec-634 issue-2: the prompt names this Memex and its address on this environment.
  const memexUrl = new URL(`/${ref}`, page.url()).toString();
  await expect.poll(() => clipboard(page)).toContain(`Import them into my Memex \`${ref}\` (${memexUrl}) as Standards`);

  // The agent imports a Standard: the first result arrives on the open page.
  await agent.createDoc({
    memex: ref,
    title: "Commit messages explain why",
    purpose: "Imported from this codebase.",
    docType: "standard",
  });
  await expect(stepThree(page).getByText("Your first result is ready")).toBeVisible({ timeout: LIVE_MS });
  await expect(stepThree(page)).toHaveAttribute("data-state", "open");
  await expect(page).toHaveURL(/\/home$/);
  const link = page.getByTestId("home-first-result");
  await expect(link).toHaveText("Open your Standards");

  await expect
    .poll(
      async () => {
        const { events, userId } = await readUsageEvents(email, startedAt);
        const names = events.filter((e) => e.actorUserId === userId).map((e) => e.name);
        return [
          "home.viewed",
          "home.goal_selected",
          "connect.install_action",
          "connect.prompt_copied",
          "mcp.connected",
          "activation.first_agent_result",
        ].filter((name) => !names.includes(name));
      },
      { timeout: 20_000 },
    )
    .toEqual([]);
  // Each new goal id is reported once; choosing the same one again is not counted twice
  // (spec-632, spec-652).
  const { events: listed, userId } = await readUsageEvents(email, startedAt);
  expect(
    listed
      .filter((e) => e.actorUserId === userId && e.name === "home.goal_selected")
      .map((e) => (e.props as { goal_category?: string }).goal_category)
      .sort(),
  ).toEqual(["build", "drift"]);

  await link.click();
  await expect(page).toHaveURL(new RegExp(`/${namespace}/${memex}/standards$`));
  // spec-669: Standards are grouped by discipline, so the Standard is found under one
  // of the tiles rather than in one long list.
  const tiles = page.getByTestId("discipline-tile");
  await expect(tiles.first()).toBeVisible({ timeout: 15_000 });
  const wanted = page.getByTestId("standard-card-name").filter({ hasText: "Commit messages explain why" });
  for (let i = 0, n = await tiles.count(); i < n; i += 1) {
    await tiles.nth(i).getByRole("link").click();
    await expect(page.getByTestId("standard-card").first()).toBeVisible();
    if ((await wanted.count()) > 0) break;
    await page.getByTestId("standards-discipline-back").click();
    await expect(tiles.first()).toBeVisible();
  }
  await expect(wanted).toBeVisible();

  // Hand-off: the next visit lands on Specs. spec-634 issue-12: Getting Started stays in the
  // sidebar, showing completed progress, until the person hides it.
  await page.goto(tenantPath(namespace, memex, "/home"));
  await expect(page).toHaveURL(new RegExp(`/${namespace}/${memex}/specs$`), { timeout: 15_000 });
  await expect(navItem(page, "Specs")).toBeVisible({ timeout: 15_000 });
  await expect(navItem(page, "Drift map")).toBeVisible();
  await expect(page.getByRole("button", { name: "+ New Spec" })).toBeVisible();
  await navItem(page, "Getting Started").click();
  await expect(page).toHaveURL(new RegExp(`/${namespace}/${memex}/getting-started$`));
  await expect(stepThree(page).getByText("Your first result is ready")).toBeVisible({ timeout: 15_000 });
  for (const step of [stepOne(page), stepTwo(page), stepThree(page)]) await expect(step.getByText("Done")).toBeAttached();

  await page.getByRole("button", { name: "Hide Getting Started" }).click();
  await expect(page).toHaveURL(new RegExp(`/${namespace}/${memex}/specs$`), { timeout: 15_000 });
  await expect(navItem(page, "Getting Started")).toHaveCount(0);
  // Stored on the server: a reload and a fresh sign-in elsewhere both stay without it.
  await page.reload();
  await expect(navItem(page, "Specs")).toBeVisible({ timeout: 15_000 });
  await expect(navItem(page, "Getting Started")).toHaveCount(0);
  await page.evaluate(() => localStorage.removeItem("memex-session"));
  await page.goto(tenantPath(namespace, memex, "/getting-started"));
  await expect(page).toHaveURL(new RegExp(`/${namespace}/${memex}/specs$`), { timeout: 15_000 });
  await expect(navItem(page, "Getting Started")).toHaveCount(0);
  await expect
    .poll(async () => (await readUsageEvents(email, startedAt)).events.map((e) => e.name), { timeout: 20_000 })
    .toContain("home.hidden");
});

test(T_PLAN, async ({ page, context, request, resources }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const startedAt = new Date(Date.now() - 1000);
  const { email, namespace, memex, ref } = await arriveOnHome(page, resources, "h-plan");

  // spec-652: step 1 is the four goals, with no typed field; Continue moves on.
  await expect(stepOne(page).getByRole("textbox")).toHaveCount(0);
  await goalCard(page, /^Plan a new feature/).click();
  await continueOn(page);
  await expect(stepOne(page).getByTestId("home-step-summary")).toHaveText("Plan a new feature");
  // Detection can be slow, so the person can open the prompt step themselves.
  await expect(stepTwo(page).getByText("Waiting for connection")).toBeVisible({ timeout: 15_000 });
  await stepTwo(page).getByRole("button", { name: "I've connected, show the prompt" }).click();
  await expect(stepThree(page)).toHaveAttribute("data-state", "open");
  await expect(promptText(page)).toContainText("to plan a new feature with me as a Spec.");
  await expect(promptText(page)).toContainText("Start by asking me what I want to build next.");
  await expect(promptText(page)).not.toContainText("[");
  await expect(promptText(page)).toContainText(`my Memex \`${ref}\``);
  await page.getByRole("button", { name: "Copy the prompt" }).click();
  await expect.poll(() => clipboard(page)).toContain("to plan a new feature with me as a Spec");

  const emailRequests: string[] = [];
  page.on("request", (req) => {
    if (req.url().endsWith("/home/setup-email")) emailRequests.push(req.postData() ?? "");
  });
  await page.getByRole("button", { name: "Email me these steps" }).click();
  await expect(page.getByText("Sent. Check your inbox.")).toBeVisible({ timeout: 15_000 });
  expect(emailRequests.map((body) => JSON.parse(body))).toEqual([{ goal: "plan" }]);

  const agent = await connectAgent(page, request);
  await expect(stepTwo(page).getByTestId("home-step-summary")).toHaveText("Claude Code connected", { timeout: LIVE_MS });
  await expect(stepThree(page)).toHaveAttribute("data-state", "open");
  await agent.createDoc({ memex: ref, title: "Billing ledger migration", purpose: "Move the ledger safely." });
  await expect(stepThree(page).getByText("Your first result is ready")).toBeVisible({ timeout: LIVE_MS });

  const link = page.getByTestId("home-first-result");
  await expect(link).toHaveText("Open your Spec");
  await link.click();
  await expect(page).toHaveURL(new RegExp(`/${namespace}/${memex}/specs/spec-\\d+`), { timeout: 15_000 });

  // spec-652 dec-2: Build a Spec now names that Spec, the newest open one in the Memex.
  const handle = new URL(page.url()).pathname.match(/spec-\d+/)![0];
  await navItem(page, "Getting Started").click();
  await stepOne(page).getByRole("button", { name: "Show the goals" }).click();
  await expect(page.getByTestId("home-goal-build-description")).toHaveText(
    `Build ${handle} "Billing ledger migration" with sub-agents`,
    { timeout: 15_000 },
  );
  await goalCard(page, /^Build a Spec/).click();
  await expect(page.getByTestId("home-goal-say")).toHaveText(`Build ${handle}`);
  await continueOn(page);
  await expect(stepThree(page).getByText("Your first result is ready")).toBeVisible();
  await expect(promptText(page)).toContainText(`to build Spec ${handle} ("Billing ledger migration").`);

  await expect
    .poll(async () => (await readUsageEvents(email, startedAt)).events.map((e) => e.name), { timeout: 20_000 })
    .toEqual(expect.arrayContaining(["home.goal_selected", "connect.setup_emailed"]));
  const { events } = await readUsageEvents(email, startedAt);
  expect(
    events
      .filter((e) => e.name === "home.goal_selected")
      .map((e) => (e.props as { goal_category?: string }).goal_category)
      .sort(),
  ).toEqual(["build", "plan"]);
});

test(T_EMPTY, async ({ page, resources }) => {
  const { namespace, memex } = await arriveOnHome(page, resources, "h-empty");

  await navItem(page, "Specs").click();
  const empty = page.getByTestId("specs-first-run-empty");
  await expect(empty).toContainText("Your coding agent will write your first Spec here.", { timeout: 15_000 });
  await expect(page.getByRole("button", { name: "+ New Spec" })).toHaveCount(0);
  await expect(page.getByText("Add spec", { exact: true })).toHaveCount(0);

  await page.goto(tenantPath(namespace, memex, "/specs?new=1"));
  await expect(empty).toBeVisible({ timeout: 15_000 });
  await expect(page).not.toHaveURL(/new=1/);
  await expect(page.getByRole("dialog")).toHaveCount(0);

  await navItem(page, "Standards").click();
  await expect(page.getByTestId("standards-first-run-note")).toContainText("Your coding agent follows these Standards");

  await navItem(page, "Specs").click();
  await empty.getByRole("link", { name: "Go to Getting Started" }).click();
  await expect(page).toHaveURL(new RegExp(`/${namespace}/${memex}/home$`));
  await expect(page.getByRole("heading", { name: "What should your agent do first?" })).toBeVisible();
});

// The Memex exists before setup finishes its default content, so the page reaches Home while
// the request that created it is still running. A Specs click in that window has to hold.
test(T_SLOW_SETUP, async ({ page, resources }) => {
  await page.route("**/api/me/workspace", async (route) => {
    const response = await route.fetch();
    await new Promise((resolve) => setTimeout(resolve, 3_000));
    await route.fulfill({ response });
  });
  const { namespace, memex } = await arriveOnHome(page, resources, "h-slow");

  await page.waitForTimeout(500); // a person reading the page before they click
  await navItem(page, "Specs").click();
  await expect(page.getByTestId("specs-first-run-empty")).toBeVisible({ timeout: 15_000 });
  await page.waitForTimeout(4_000); // past the moment the held response lands
  await expect(page).toHaveURL(new RegExp(`/${namespace}/${memex}/specs$`));
  await expect(page.getByTestId("specs-first-run-empty")).toBeVisible();
});

test(T_EXISTING, async ({ page, resources }) => {
  const tenant = await seedOrgTenant({ slug: resources.slug("h-existing") });
  await page.goto(tenantPath(tenant.namespaceSlug, tenant.memexSlug, "/"));
  await expect(navItem(page, "Drift map")).toBeVisible({ timeout: 30_000 });
  // spec-646: the bare Memex URL opens on Specs, never Trails.
  await expect(page).toHaveURL(new RegExp(`/${tenant.namespaceSlug}/${tenant.memexSlug}/specs$`), { timeout: 15_000 });
  await expect(navItem(page, "Getting Started")).toHaveCount(0);
  await expect(page.getByTestId("first-run-home")).toHaveCount(0);

  await page.goto(tenantPath(tenant.namespaceSlug, tenant.memexSlug, "/home"));
  await expect(page).toHaveURL(/\/specs$/, { timeout: 15_000 });
  await expect(page.getByTestId("first-run-home")).toHaveCount(0);

  await page.goto(tenantPath(tenant.namespaceSlug, tenant.memexSlug, "/specs"));
  await expect(page.getByRole("button", { name: "+ New Spec" })).toBeVisible({ timeout: 15_000 });
});

test(T_INVITED, async ({ page, context, request, resources }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const ownerEmail = resources.email("h-inviter");
  await ensureUser(ownerEmail);
  const org = await seedOrg({
    ownerEmail,
    slug: resources.slug("h-team"),
    name: "Team Org",
    memexName: "Team Memex",
  });
  const { token } = await createInvite(org.orgId);
  const destination = `/invite/${token}`;
  const email = resources.email("h-invited", "memex.ai");
  const { verificationToken } = await signupWithToken({ email, password: PASSWORD, destination });
  await page.goto(
    bareUrl(`/verify-email?token=${encodeURIComponent(verificationToken)}&next=${encodeURIComponent(destination)}`),
    { waitUntil: "commit" },
  );
  await expect(page.getByRole("heading", { name: /You're all set!/ })).toBeVisible({ timeout: 15_000 });
  await page.getByRole("button", { name: /Continue to your Memex/ }).click();
  await page.getByLabel("Your name").fill("Riley Example");
  await page.getByRole("button", { name: "Accept invite" }).click();

  await expect(page).toHaveURL(new RegExp(`/${org.namespaceSlug}/`), { timeout: 15_000 });
  await expect(navItem(page, "Specs")).toBeVisible({ timeout: 15_000 });
  await expect(page).not.toHaveURL(/\/home$/);
  await expect(page.getByTestId("first-run-home")).toHaveCount(0);

  // spec-634 issue-13: no agent yet, so Getting Started is in the sidebar, starting at connect.
  const landedAt = page.url();
  await expect(navItem(page, "Getting Started")).toBeVisible({ timeout: 15_000 });
  await navItem(page, "Getting Started").click();
  await expect(page).toHaveURL(/\/getting-started$/);
  await expect(page.getByText("What should your agent do first?")).toHaveCount(0);
  await expect(stepOne(page).getByRole("heading", { name: "Connect your coding agent" })).toBeVisible();
  await expect(stepTwo(page).getByRole("heading", { name: "Paste this prompt into your agent" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Email me these steps" })).toHaveCount(0);

  await connectAgent(page, request);
  await expect(stepTwo(page)).toHaveAttribute("data-state", "open", { timeout: LIVE_MS });
  const ref = `${org.namespaceSlug}/${org.memexSlug}`;
  await expect(promptText(page)).toContainText(`\`${ref}\``);
  await page.getByRole("button", { name: "Copy the prompt" }).click();
  await expect.poll(() => clipboard(page)).toContain(`Memex \`${ref}\``);

  // Connecting an agent does not remove it, and the landing is what it was.
  await page.goto(landedAt);
  await expect(navItem(page, "Specs")).toBeVisible({ timeout: 15_000 });
  await expect(navItem(page, "Getting Started")).toBeVisible();

  // Hiding it is what removes it, and it stays gone after a reload.
  await navItem(page, "Getting Started").click();
  await page.getByTestId("hide-getting-started").click();
  await expect(page).toHaveURL(/\/specs$/, { timeout: 15_000 });
  await page.reload();
  await expect(navItem(page, "Specs")).toBeVisible({ timeout: 15_000 });
  await expect(navItem(page, "Getting Started")).toHaveCount(0);
});

test(T_DEEP, async ({ page, resources }) => {
  const { namespace, memex } = await arriveOnHome(page, resources, "h-deep");
  await page.goto(tenantPath(namespace, memex, "/standards"));
  await expect(page.getByTestId("standards-first-run-note")).toBeVisible({ timeout: 15_000 });
  await expect(page).toHaveURL(new RegExp(`/${namespace}/${memex}/standards$`));
  await expect(page.getByTestId("first-run-home")).toHaveCount(0);
});

test(T_PHONE, async ({ page, resources }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await arriveOnHome(page, resources, "h-phone");
  await goalCard(page, /^Plan a new feature/).click();
  // spec-652: the goal's detail fits a phone too.
  await expect(page.getByTestId("home-goal-say")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await continueOn(page);
  await expect(stepTwo(page).getByText("Waiting for connection")).toBeVisible({ timeout: 15_000 });
  await expect(stepOne(page).getByRole("button", { name: "Change your goal" })).toBeVisible();

  const widths = await page.evaluate(() => ({
    page: document.documentElement.scrollWidth,
    nav: document.querySelector('[data-testid="primary-nav"]')!.getBoundingClientRect().width,
    home: document.querySelector('[data-testid="first-run-home"]')!.getBoundingClientRect().width,
  }));
  expect(widths.page).toBeLessThanOrEqual(390);
  expect(widths.nav).toBe(390);
  expect(widths.home).toBe(390);
  await expect(navItem(page, "Getting Started")).toBeVisible();
  await expect(page.getByRole("button", { name: "Email me these steps" })).toBeVisible();
});
