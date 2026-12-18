// Journey 121 — spec-631: Home in the new experience.
//
// spec-693 replaced the goal step, the accordion and the prompt step; spec-695 made the page two
// numbered steps: add Memex to the agent, then start it on the setup line. The walk through that
// page (copy, connect, first result, hide) is journey-138; this
// file keeps the routing around Getting Started: the empty Specs page, slow setup, existing,
// invited and deep-linked people, and the phone layout.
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
  seedOrg,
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

const T_EMPTY = "before the first result: Specs leads back to Home and offers no browser creation";
const T_SLOW_SETUP = "slow setup: a Specs click made while setup is still finishing is not undone";
const T_EXISTING = "existing user: keeps the landing, the sidebar and Spec creation";
const T_INVITED = "invited user: keeps their landing and gets connect-first Getting Started until they hide it";
const T_DEEP = "deep link: a new user reaches the page they asked for";
const T_PHONE = "phone width: Home fits the screen with the navigation folded above it";

installAcEmission(test, import.meta.url, {
  [T_EMPTY]: [AC(5), AC(9), AC(14), AC634(16)],
  [T_EXISTING]: [AC(10), AC(12), AC630(15)],
  [T_INVITED]: [AC(7), AC(12), AC634(25)],
  [T_DEEP]: [AC(7), AC(12)],
  [T_PHONE]: [AC(1), AC(6)],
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
  await expect(page.getByTestId("home-setup-command")).toBeVisible({ timeout: 15_000 });
  // Read the address once Home has drawn: setup passes through "/" on its way here (journey-130
  // "landing" records it), so the URL right after the first match can be the bare origin.
  await expect(page).toHaveURL(/\/[a-z0-9-]+\/main\/home$/);
  const [namespace, memex] = new URL(page.url()).pathname.split("/").filter(Boolean);
  return { email, namespace: namespace!, memex: memex!, ref: `${namespace}/${memex}` };
}

const nav = (page: Page) => page.getByTestId("primary-nav");
const navItem = (page: Page, name: string) => nav(page).getByRole("link", { name, exact: true });
const agentStatus = (page: Page) => page.getByTestId("home-connection-status");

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
  await expect(page.getByTestId("home-setup-command")).toBeVisible();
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

test(T_INVITED, async ({ page, request, resources }) => {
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

  // spec-634 issue-13: no agent yet, so Getting Started is in the sidebar. spec-695: the same
  // two steps as everyone, with a line naming the team's Memex.
  const landedAt = page.url();
  await expect(navItem(page, "Getting Started")).toBeVisible({ timeout: 15_000 });
  await navItem(page, "Getting Started").click();
  await expect(page).toHaveURL(/\/getting-started$/);
  const ref = `${org.namespaceSlug}/${org.memexSlug}`;
  await expect(page.getByText("What should your agent do first?")).toHaveCount(0);
  await expect(page.getByTestId("home-setup-command")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId("home-team-memex")).toContainText(ref);
  await expect(page.getByRole("button", { name: "Email me these steps" })).toHaveCount(0);
  // Step 2 says what starting the agent leads to, in the invited words.
  await expect(page.getByTestId("home-step-2").getByTestId("home-start-outcome")).toContainText("names your team's Memex");

  await connectAgent(page, request);
  await expect(agentStatus(page)).toHaveText("Connected. Your agent is setting you up.", { timeout: LIVE_MS });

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
  await expect(agentStatus(page)).toHaveText("Waiting for your agent to connect", { timeout: 15_000 });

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
