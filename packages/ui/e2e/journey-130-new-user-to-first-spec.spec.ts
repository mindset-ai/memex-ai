// Journey 130 — a brand-new person, from the sign-up form to their first Spec open on the
// Spec page, as one unbroken flow.
//
// The pieces are covered one by one elsewhere (journey-120-spec-629 setup, journey-120-spec-632
// the sign-up form's events, journey-121-spec-631 each Getting Started branch, journey-10 the
// Specs landing for an existing Memex). This journey is the one place they run in order, as
// one person, the way a newcomer meets them after ms-9 "Simplify the web UI":
//
//   1. Sign up through the real login form, verify the email, give a name and "Create
//      workspace" (SetupWorkspace).
//   2. Land on the new Memex's Getting Started (/<ns>/main/home): no Personal Memex
//      (spec-654), the short flat sidebar (spec-646). Specs opens straight after landing and
//      stays open (the bounce PR #1005 fixed).
//   3. Getting Started (spec-695): two numbered steps, add Memex to the agent (Claude Code's
//      add command shown first) and start it on the setup line. The agent connects and the
//      page says so.
//   4. The agent writes the first Spec over real MCP (a token minted for this user, then
//      `initialize` and `tools/call create_doc` against /mcp). Getting Started gives way: the
//      bare Memex URL and /home both open Specs, the Spec is on the list, and it opens on the
//      Spec page.
//   5. Signing out and back in lands this returning person on their Specs.
//
// The verification email is the one step a browser cannot read, so its token comes from the
// env-gated test surface (issueVerificationToken), as in journey-120-spec-632. Everything else
// goes through the real screens and the real /mcp endpoint. No raw SQL (std-28).

import type { APIRequestContext, Page } from "@playwright/test";
import { test, expect, bareUrl, issueVerificationToken, tenantPath } from "./helpers/index.js";

const PASSWORD = "correct-horse-battery-staple-9";
const MCP_URL = `${process.env.E2E_API_URL ?? `http://localhost:${process.env.E2E_SERVER_PORT ?? 8090}`}/mcp`;
const LIVE_MS = 25_000;
const SPEC_TITLE = "Invoice export";

test.describe.configure({ timeout: 180_000 });

// The sign-up form is limited to 5 accounts an hour per address (AUTH_LIMITS.signup), and every
// journey's browser comes from localhost. Each newcomer here is a different person, so each gets
// an address of its own; otherwise a repeat run or the full suite trips "Too many signup attempts".
const newcomerAddress = () =>
  `10.${Array.from({ length: 3 }, () => Math.floor(Math.random() * 254) + 1).join(".")}`;

// The dev harness otherwise signs every token-less browser in as its dev user.
test.beforeEach(async ({ page, context }) => {
  await context.setExtraHTTPHeaders({ "x-forwarded-for": newcomerAddress() });
  await page.addInitScript(() => {
    try {
      window.sessionStorage.setItem("memex-dev-logout", "1");
    } catch {
      // Without storage the sign-in screen does not show and the first assertion says so.
    }
  });
});

const nav = (page: Page) => page.getByTestId("primary-nav");
const navItem = (page: Page, name: string) => nav(page).getByRole("link", { name, exact: true });
const setupCommand = (page: Page) => page.getByTestId("home-setup-command");
const agentStatus = (page: Page) => page.getByTestId("home-connection-status");
const clipboard = (page: Page) => page.evaluate(() => navigator.clipboard.readText());

async function signUpThroughTheForm(page: Page, email: string) {
  await page.goto(bareUrl("/login"));
  const input = page.getByPlaceholder("you@company.com");
  await expect(input).toBeVisible({ timeout: 15_000 });
  await input.fill(email);
  await page.getByRole("button", { name: /continue/i }).click();
  await expect(page.getByRole("heading", { name: /^sign up$/i })).toBeVisible({ timeout: 15_000 });
  await page.locator('input[type="password"]').fill(PASSWORD);
  await page.locator('button[type="submit"]').click();
  await expect(page.getByRole("heading", { name: "Confirm your email" })).toBeVisible({ timeout: 15_000 });
}

async function signIn(page: Page, email: string) {
  await page.goto(bareUrl("/"), { waitUntil: "commit" });
  const input = page.getByPlaceholder("you@company.com");
  await expect(input).toBeVisible({ timeout: 15_000 });
  await input.fill(email);
  await page.getByRole("button", { name: /continue/i }).click();
  const password = page.locator('input[type="password"]');
  await expect(password).toBeVisible({ timeout: 15_000 });
  await password.fill(PASSWORD);
  await page.locator('button[type="submit"]').click();
}

/** A coding agent signed in as this user, speaking real MCP (as journey-121-spec-631 does). */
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

const T_JOURNEY = "a new person signs up, follows Getting Started, and their agent's first Spec opens on the Spec page";
const T_LANDING = "landing: Create workspace goes straight to Getting Started, never through the bare origin";

test(T_JOURNEY, async ({
  page,
  context,
  request,
  resources,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const email = resources.email("j130-new", "memex.ai");

  // ── 1. Sign up, verify, set up the workspace ────────────────────────────────
  await signUpThroughTheForm(page, email);
  const verification = await issueVerificationToken(email);
  await page.goto(bareUrl(`/verify-email?token=${encodeURIComponent(verification)}`), { waitUntil: "commit" });
  await expect(page.getByRole("heading", { name: /You're all set!/ })).toBeVisible({ timeout: 15_000 });
  await page.getByRole("button", { name: /Continue to your Memex/ }).click();

  await expect(page).toHaveURL(/\/onboarding/, { timeout: 15_000 });
  await expect(page.getByRole("heading", { name: "Set up your workspace" })).toBeVisible({ timeout: 15_000 });
  await expect(page.getByLabel("Memex name")).toHaveValue("Main");
  await page.getByLabel("Your name").fill("Sam Example");
  await page.getByLabel("Organization name").fill(`Harbour ${resources.slug("j130")}`);
  await expect(page.getByTestId("workspace-address")).toContainText("/main");
  await page.getByRole("button", { name: "Create workspace" }).click();

  // ── 2. Landing: Getting Started in their own Memex ──────────────────────────
  await expect(page).toHaveURL(/\/[a-z0-9-]+\/main\/home$/, { timeout: 20_000 });
  await expect(page.getByRole("heading", { level: 1, name: "Getting Started" })).toBeVisible({ timeout: 15_000 });
  await expect(setupCommand(page)).toBeVisible();
  // Read the address once Home has drawn (setup passes through "/" first: see T_LANDING below).
  await expect(page).toHaveURL(/\/[a-z0-9-]+\/main\/home$/);
  const [namespace, memex] = new URL(page.url()).pathname.split("/").filter(Boolean) as [string, string];
  const ref = `${namespace}/${memex}`;

  // spec-646: one short flat list, no group headings.
  await expect(navItem(page, "Getting Started")).toBeVisible({ timeout: 15_000 });
  for (const name of ["Specs", "Inbox", "Standards"]) await expect(navItem(page, name)).toBeVisible();
  for (const heading of ["Natives", "In-boxes", "Operations"]) {
    await expect(nav(page).getByText(heading, { exact: true })).toHaveCount(0);
  }
  // spec-654: their organisation's Memex is the only one; there is no Personal Memex.
  await page.getByTitle("Switch Memex").first().click();
  const switcher = page.getByTestId("memex-switcher-menu");
  await expect(switcher).toContainText("Main");
  await expect(switcher).not.toContainText(/personal/i);
  await page.keyboard.press("Escape");
  await expect(switcher).toHaveCount(0);

  // Before the first result, the bare Memex URL still opens Getting Started.
  await page.goto(tenantPath(namespace, memex, "/"));
  await expect(page).toHaveURL(new RegExp(`/${ref}/home$`), { timeout: 15_000 });

  // Specs straight after landing opens and stays open (PR #1005).
  await navItem(page, "Specs").click();
  await expect(page.getByTestId("specs-first-run-empty")).toBeVisible({ timeout: 15_000 });
  await page.waitForTimeout(3_000);
  await expect(page).toHaveURL(new RegExp(`/${ref}/specs$`));
  await expect(page.getByTestId("specs-first-run-empty")).toBeVisible();
  await navItem(page, "Getting Started").click();
  await expect(page).toHaveURL(new RegExp(`/${ref}/home$`));

  // ── 3. Getting Started: add Memex, start the agent, then connect ───────────
  // The setup-command route is spec-693 t-2's; journey-138 walks the copy. Here the person
  // has their agent connected some other way, and the page notices.
  await expect(setupCommand(page)).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole("button", { name: /Copy command/ })).toBeVisible();
  await expect(page.getByTestId("home-step-2")).toContainText("Start Claude Code with Memex");
  await expect(page.getByTestId("home-start-line")).toHaveText('claude "Set me up in Memex"');
  await expect(agentStatus(page)).toHaveText("Waiting for your agent to connect", { timeout: 15_000 });
  const agents = page.getByRole("group", { name: "Your coding agent" });
  const other = agents.getByRole("radio", { name: "Other", exact: true });
  // The radio is visually hidden behind its pill; a person clicks the pill's text.
  await agents.getByText("Other", { exact: true }).click();
  await expect(other).toBeChecked();
  await page.getByRole("button", { name: /Copy the Other install URL/ }).click();
  await expect.poll(() => clipboard(page)).toMatch(/^https?:\/\/.+\/mcp$/);

  const agent = await connectAgent(page, request);
  await expect(agentStatus(page)).toHaveText("Connected. Your agent is setting you up.", { timeout: LIVE_MS });

  // ── 4. The agent writes the first Spec ──────────────────────────────────────
  await agent.createDoc({ memex: ref, title: SPEC_TITLE, purpose: "Finance needs a monthly export." });
  await expect(page.getByText("Your first result is ready")).toBeVisible({ timeout: LIVE_MS });
  await expect(page.getByTestId("home-first-result")).toHaveText("Open your Spec");
  // The command has done its job: the page is now the link and what to do next.
  await expect(setupCommand(page)).toHaveCount(0);
  await expect(page.getByTestId("home-what-next")).toBeVisible();

  // Getting Started gives way: the bare Memex URL and /home now open Specs.
  await page.goto(tenantPath(namespace, memex, "/"));
  await expect(page).toHaveURL(new RegExp(`/${ref}/specs$`), { timeout: 15_000 });
  await page.goto(tenantPath(namespace, memex, "/home"));
  await expect(page).toHaveURL(new RegExp(`/${ref}/specs$`), { timeout: 15_000 });
  await expect(page.getByTestId("specs-first-run-empty")).toHaveCount(0);
  const row = page.getByTestId("spec-row").filter({ hasText: SPEC_TITLE });
  await expect(row).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId("spec-row")).toHaveCount(1);

  await row.click();
  await expect(page).toHaveURL(new RegExp(`/${ref}/specs/spec-\\d+`), { timeout: 15_000 });
  await expect(page.getByTestId("spec-page")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole("heading", { level: 1, name: SPEC_TITLE })).toBeVisible();

  // ── 5. Coming back: a returning person lands on their Specs ─────────────────
  await page.evaluate(() => window.localStorage.clear());
  await context.clearCookies();
  await signIn(page, email);
  await expect(page).toHaveURL(new RegExp(`/${ref}/specs$`), { timeout: 15_000 });
  await expect(page.getByTestId("spec-row").filter({ hasText: SPEC_TITLE })).toBeVisible({ timeout: 15_000 });
});

// After "Create workspace" the address goes straight to Home, with no hop through "/": NameOnboarding
// (which renders for a moment once the session no longer needs setup) redirects to the landing,
// not to the bare origin.
test(T_LANDING, async ({ page, resources }) => {
  const email = resources.email("j130-landing", "memex.ai");
  await signUpThroughTheForm(page, email);
  await page.goto(bareUrl(`/verify-email?token=${encodeURIComponent(await issueVerificationToken(email))}`), {
    waitUntil: "commit",
  });
  await page.getByRole("button", { name: /Continue to your Memex/ }).click({ timeout: 15_000 });
  await expect(page.getByRole("heading", { name: "Set up your workspace" })).toBeVisible({ timeout: 15_000 });
  await page.getByLabel("Your name").fill("Sam Example");
  await page.getByLabel("Organization name").fill(`Harbour ${resources.slug("j130-land")}`);

  const after: string[] = [];
  page.on("framenavigated", (frame) => {
    if (frame === page.mainFrame()) after.push(new URL(frame.url()).pathname);
  });
  await page.getByRole("button", { name: "Create workspace" }).click();
  await expect(setupCommand(page)).toBeVisible({ timeout: 20_000 });
  await page.waitForTimeout(2_000);
  expect(after.length).toBeGreaterThan(0);
  expect(after.every((path) => /^\/[a-z0-9-]+\/main\/home$/.test(path)), after.join(" → ")).toBe(true);
});
