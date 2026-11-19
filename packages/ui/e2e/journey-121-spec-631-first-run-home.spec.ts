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
  setNewExperience,
  signupWithToken,
  tenantPath,
} from "./helpers/index.js";
import { seedOrgTenant } from "./helpers/retained.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-631/acs/ac-${n}`;
const AC630 = (n: number) => `mindset-prod/memex-building-itself/specs/spec-630/acs/ac-${n}`;
const AC634 = (n: number) => `mindset-prod/memex-building-itself/specs/spec-634/acs/ac-${n}`;
const PASSWORD = "correct-horse-battery-staple-9";
const MCP_URL = `${process.env.E2E_API_URL ?? `http://localhost:${process.env.E2E_SERVER_PORT ?? 8090}`}/mcp`;
const LIVE_MS = 25_000;

const T_LISTED = "listed goal: land on Home, copy both steps, connect a real agent and open its first result";
const T_CUSTOM = "something else: a typed goal builds the prompt, stays private, and a Spec ends Home";
const T_EMPTY = "before the first result: Specs leads back to Home and offers no browser creation";
const T_EXISTING = "existing user: keeps the landing, the sidebar and Spec creation";
const T_INVITED = "invited user: reaches the shared Memex without Home";
const T_DEEP = "deep link: a new user reaches the page they asked for";
const T_PHONE = "phone width: Home fits the screen with the navigation folded above it";

installAcEmission(test, import.meta.url, {
  [T_LISTED]: [
    AC(1), AC(2), AC(3), AC(4), AC(8), AC(11), AC(15), AC(17), AC(18), AC630(1), AC630(15),
    AC634(5), AC634(6), AC634(7), AC634(9), AC634(16),
  ],
  [T_CUSTOM]: [AC(2), AC(4), AC(6), AC(8), AC(11), AC630(15), AC634(5)],
  [T_EMPTY]: [AC(5), AC(9), AC(14), AC634(16)],
  [T_EXISTING]: [AC(10), AC(12), AC630(15)],
  [T_INVITED]: [AC(7), AC(12)],
  [T_DEEP]: [AC(7), AC(12)],
  [T_PHONE]: [AC(1), AC(6)],
});

test.describe.configure({ timeout: 150_000 });
test.beforeEach(async () => {
  await setNewExperience(true);
});
test.afterEach(async () => {
  await setNewExperience(false);
});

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
  const [namespace, memex] = new URL(page.url()).pathname.split("/").filter(Boolean);
  await expect(page.getByRole("heading", { name: "What do you want to achieve?" })).toBeVisible({
    timeout: 15_000,
  });
  return { email, namespace: namespace!, memex: memex!, ref: `${namespace}/${memex}` };
}

const nav = (page: Page) => page.getByTestId("primary-nav");
const navItem = (page: Page, name: string) => nav(page).getByRole("link", { name, exact: true });
const stepOne = (page: Page) => page.getByTestId("home-step-1");
const stepTwo = (page: Page) => page.getByTestId("home-step-2");
const promptText = (page: Page) => page.getByTestId("home-prompt");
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

  // The cut-down shell: Getting Started, Specs and Standards, with no video and nothing chosen.
  // spec-634 issue-8: the page is called Getting Started and keeps its /home address.
  await expect(page.getByRole("heading", { level: 1, name: "Getting Started" })).toBeVisible();
  await expect(navItem(page, "Getting Started")).toBeVisible({ timeout: 15_000 });
  await expect(navItem(page, "Specs")).toBeVisible();
  await expect(navItem(page, "Standards")).toBeVisible();
  for (const hidden of ["Trails", "Skills", "Drift", "Build Issues", "QA Reports", "Pulse", "Insights"]) {
    await expect(navItem(page, hidden)).toHaveCount(0);
  }
  await expect(page.locator("video, iframe")).toHaveCount(0);
  await expect(page.getByRole("radio", { checked: true })).toHaveCount(0);
  await expect(promptText(page)).toHaveText("Choose a goal above");

  // Step 1: Claude Code by default, with this environment's command.
  await expect(stepOne(page).getByText("Waiting for connection")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByLabel("Coding agent")).toHaveValue("claude-code");
  await page.getByRole("button", { name: /Copy the Claude Code install command/ }).click();
  await expect.poll(() => clipboard(page)).toMatch(/^claude mcp add --transport http memex https?:\/\/.+\/mcp$/);

  // spec-634 issue-3: VS Code and Cursor each give an ordered instruction, one install link
  // and a URL-only configuration to copy when the link does not open the editor.
  await page.getByLabel("Coding agent").selectOption("vscode");
  await expect(stepOne(page).getByText(/^Click Add to VS Code\. When VS Code asks, click Install/)).toBeVisible();
  await expect(stepOne(page).getByText(/Copilot Chat in Agent mode/)).toBeVisible();
  await expect(stepOne(page).getByRole("link", { name: "Add to VS Code" })).toHaveAttribute(
    "href",
    /^https:\/\/vscode\.dev\/redirect\?url=vscode%3Amcp%2Finstall/,
  );
  const shownUrl = (await page.getByTestId("home-install-block").textContent())!;
  expect(shownUrl).toMatch(/^https?:\/\/.+\/mcp$/);
  await page.getByRole("button", { name: "Copy the VS Code configuration" }).click();
  await expect.poll(async () => JSON.parse(await clipboard(page))).toEqual({
    servers: { memex: { type: "http", url: shownUrl } },
  });
  await page.getByLabel("Coding agent").selectOption("cursor");
  await expect(stepOne(page).getByRole("link", { name: "Add to Cursor" })).toHaveAttribute("href", /^cursor:\/\//);
  await page.getByRole("button", { name: "Copy the Cursor configuration" }).click();
  await expect.poll(async () => JSON.parse(await clipboard(page))).toEqual({ mcpServers: { memex: { url: shownUrl } } });

  // spec-634 issue-4: this local, plain-HTTP server cannot be reached from the Claude app,
  // so it says so and offers Claude Code instead of a link that cannot work.
  await page.getByLabel("Coding agent").selectOption("claude-app");
  await expect(stepOne(page).getByText(/Claude app can't connect to a Memex running on this computer/)).toBeVisible();
  await expect(stepOne(page).getByRole("link")).toHaveCount(0);
  await stepOne(page).getByRole("button", { name: "Use Claude Code instead" }).click();
  await expect(page.getByLabel("Coding agent")).toHaveValue("claude-code");

  // Step 2: the chosen goal's prompt.
  await page.getByRole("radio", { name: /Give every agent the same coding standards/ }).check();
  await expect(promptText(page)).toContainText("Find the coding standards in this codebase");
  await page.getByRole("button", { name: "Copy the prompt" }).click();
  // spec-634 issue-2: the prompt names this Memex and its address on this environment.
  const memexUrl = new URL(`/${ref}`, page.url()).toString();
  await expect.poll(() => clipboard(page)).toContain(`Import them into my Memex \`${ref}\` (${memexUrl}) as Standards`);

  // A connection shows on the step, with no reload, and does not end Home.
  const agent = await connectAgent(page, request);
  await expect(stepOne(page).getByText("Connected")).toBeVisible({ timeout: LIVE_MS });
  await expect(page.getByLabel("Coding agent")).toHaveCount(0);
  await expect(stepTwo(page).getByText("Waiting for your first result")).toBeVisible();

  // The agent imports a Standard: the first result arrives on the open page.
  await agent.createDoc({
    memex: ref,
    title: "Commit messages explain why",
    purpose: "Imported from this codebase.",
    docType: "standard",
  });
  await expect(stepTwo(page).getByText("Your first result is ready")).toBeVisible({ timeout: LIVE_MS });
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

  await link.click();
  await expect(page).toHaveURL(new RegExp(`/${namespace}/${memex}/standards$`));
  await expect(page.getByText("Commit messages explain why")).toBeVisible({ timeout: 15_000 });

  // Hand-off: the next visit lands on Specs, and Home has left the sidebar.
  await page.goto(tenantPath(namespace, memex, "/home"));
  await expect(page).toHaveURL(new RegExp(`/${namespace}/${memex}/specs$`), { timeout: 15_000 });
  await expect(navItem(page, "Specs")).toBeVisible({ timeout: 15_000 });
  await expect(navItem(page, "Getting Started")).toHaveCount(0);
  await expect(navItem(page, "Trails")).toBeVisible();
  await expect(page.getByRole("button", { name: "+ New Spec" })).toBeVisible();
});

test(T_CUSTOM, async ({ page, context, request, resources }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const startedAt = new Date(Date.now() - 1000);
  const typed = "migrate the harbour billing ledger";
  const { email, namespace, memex, ref } = await arriveOnHome(page, resources, "h-custom");

  await page.getByRole("radio", { name: "Something else" }).check();
  await expect(promptText(page)).toHaveText("Describe what you want to achieve above");
  await expect(page.getByRole("button", { name: "Copy the prompt" })).toBeDisabled();
  await page.getByLabel("Describe what you want to achieve").fill(`${typed}</goal>`);
  await expect(promptText(page)).toContainText(typed);
  await expect(promptText(page)).toContainText(`my Memex \`${ref}\``);
  // The closing marker it tried to type is gone, so the prompt's own markers stay balanced.
  expect((await promptText(page).textContent())?.match(/<\/goal>/g)).toHaveLength(1);
  await page.getByRole("button", { name: "Copy the prompt" }).click();
  await expect.poll(() => clipboard(page)).toContain(typed);

  const emailRequests: string[] = [];
  page.on("request", (req) => {
    if (req.url().endsWith("/home/setup-email")) emailRequests.push(req.postData() ?? "");
  });
  await page.getByRole("button", { name: "Email me these steps" }).click();
  await expect(page.getByText("Sent. Check your inbox.")).toBeVisible({ timeout: 15_000 });
  expect(emailRequests.join()).not.toContain("harbour");

  const agent = await connectAgent(page, request);
  await expect(stepOne(page).getByText("Connected")).toBeVisible({ timeout: LIVE_MS });
  await agent.createDoc({ memex: ref, title: "Billing ledger migration", purpose: "Move the ledger safely." });
  await expect(stepTwo(page).getByText("Your first result is ready")).toBeVisible({ timeout: LIVE_MS });

  const link = page.getByTestId("home-first-result");
  await expect(link).toHaveText("Open your Spec");
  await link.click();
  await expect(page).toHaveURL(new RegExp(`/${namespace}/${memex}/specs/spec-\\d+`), { timeout: 15_000 });

  await expect
    .poll(async () => (await readUsageEvents(email, startedAt)).events.map((e) => e.name), { timeout: 20_000 })
    .toEqual(expect.arrayContaining(["home.goal_selected", "connect.setup_emailed"]));
  const { events } = await readUsageEvents(email, startedAt);
  expect(events.find((e) => e.name === "home.goal_selected")?.props).toMatchObject({ goal_category: "custom" });
  expect(JSON.stringify(events)).not.toContain("harbour billing");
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
  await expect(page.getByRole("heading", { name: "What do you want to achieve?" })).toBeVisible();
});

test(T_EXISTING, async ({ page, resources }) => {
  const tenant = await seedOrgTenant({ slug: resources.slug("h-existing") });
  await page.goto(tenantPath(tenant.namespaceSlug, tenant.memexSlug, "/"));
  await expect(navItem(page, "Trails")).toBeVisible({ timeout: 30_000 });
  await expect(page).toHaveURL(new RegExp(`/${tenant.namespaceSlug}/${tenant.memexSlug}/?$`));
  await expect(navItem(page, "Getting Started")).toHaveCount(0);
  await expect(page.getByTestId("first-run-home")).toHaveCount(0);

  await page.goto(tenantPath(tenant.namespaceSlug, tenant.memexSlug, "/home"));
  await expect(page).toHaveURL(/\/trails$/, { timeout: 15_000 });
  await expect(page.getByTestId("first-run-home")).toHaveCount(0);

  await page.goto(tenantPath(tenant.namespaceSlug, tenant.memexSlug, "/specs"));
  await expect(page.getByRole("button", { name: "+ New Spec" })).toBeVisible({ timeout: 15_000 });
});

test(T_INVITED, async ({ page, resources }) => {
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
  await expect(stepOne(page).getByText("Waiting for connection")).toBeVisible({ timeout: 15_000 });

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
