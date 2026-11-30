// Journey 132 — Getting Started from start to finish, for the two people who get it.
//
//   1. A new user signs up cold and sets up a workspace. They land on Getting Started. Once
//      their agent has written its first result (a real MCP create_doc), the bare Memex URL
//      opens Specs, but Getting Started stays in the sidebar at /getting-started. It goes only
//      when they choose "Hide Getting Started"; /getting-started then sends them to Specs.
//   2. An invited user joins an org through an invite link. They land on the org's Specs and
//      Getting Started is in the sidebar: connect, then a prompt. Once their agent has done
//      something (a real MCP tool call, not just the connect handshake), it is gone on the next
//      load, and /getting-started and /home send them to their normal landing.
//
// The agent side is real: a token minted for that user, then `initialize` and `tools/call`
// against /mcp. Seeding is the env-gated test surface only (std-28).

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

const AC634 = (n: number) => `mindset-prod/memex-building-itself/specs/spec-634/acs/ac-${n}`;
const PASSWORD = "correct-horse-battery-staple-9";
const MCP_URL = `${process.env.E2E_API_URL ?? `http://localhost:${process.env.E2E_SERVER_PORT ?? 8090}`}/mcp`;
const LIVE_MS = 25_000;

const T_NEW = "new user: Getting Started is the landing until the first result, then stays in the sidebar until hidden";
const T_INVITED = "invited user: Getting Started is in the sidebar until their agent does something, then it is gone";

installAcEmission(test, import.meta.url, {
  [T_NEW]: [AC634(24), AC634(26)],
  [T_INVITED]: [AC634(25), AC634(26)],
});

test.describe.configure({ timeout: 150_000 });

const nav = (page: Page) => page.getByTestId("primary-nav");
const navItem = (page: Page, name: string) => nav(page).getByRole("link", { name, exact: true });
const stepOne = (page: Page) => page.getByTestId("home-step-1");
const stepTwo = (page: Page) => page.getByTestId("home-step-2");

async function verify(page: Page, token: string, next?: string) {
  const query = `token=${encodeURIComponent(token)}${next ? `&next=${encodeURIComponent(next)}` : ""}`;
  await page.goto(bareUrl(`/verify-email?${query}`), { waitUntil: "commit" });
  await expect(page.getByRole("heading", { name: /You're all set!/ })).toBeVisible({ timeout: 15_000 });
  await page.getByRole("button", { name: /Continue to your Memex/ }).click();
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
    call: async (name: string, args: Record<string, unknown>) => {
      const reply = await rpc("tools/call", { name, arguments: args });
      expect(reply?.result?.isError, JSON.stringify(reply?.result)).toBeFalsy();
    },
  };
}

test(T_NEW, async ({ page, request, resources }) => {
  const email = resources.email("j132-new", "memex.ai");
  const { verificationToken } = await signupWithToken({ email, password: PASSWORD });
  await verify(page, verificationToken);
  await expect(page).toHaveURL(/\/onboarding/, { timeout: 15_000 });
  await page.getByLabel("Your name").fill("Sam Example");
  await page.getByLabel("Organization name").fill(`Harbour ${resources.slug("j132")}`);
  await page.getByRole("button", { name: "Create workspace" }).click();

  // ── Before the first result: Getting Started is the landing ─────────────────
  await expect(page.getByRole("heading", { name: "What should your agent do first?" })).toBeVisible({
    timeout: 20_000,
  });
  await expect(page).toHaveURL(/\/[a-z0-9-]+\/main\/home$/);
  const [namespace, memex] = new URL(page.url()).pathname.split("/").filter(Boolean) as [string, string];
  const ref = `${namespace}/${memex}`;
  await expect(navItem(page, "Getting Started")).toBeVisible({ timeout: 15_000 });
  await page.goto(tenantPath(namespace, memex, "/"));
  await expect(page).toHaveURL(new RegExp(`/${ref}/home$`), { timeout: 15_000 });

  // ── The agent's first result ────────────────────────────────────────────────
  const agent = await connectAgent(page, request);
  await agent.call("create_doc", { memex: ref, title: "Invoice export", purpose: "Finance needs a monthly export." });
  await expect(page.getByText("Your first result is ready")).toBeVisible({ timeout: LIVE_MS });

  // The bare URL now lands on Specs; Getting Started stays in the sidebar at its own address.
  await page.goto(tenantPath(namespace, memex, "/"));
  await expect(page).toHaveURL(new RegExp(`/${ref}/specs$`), { timeout: 15_000 });
  await expect(navItem(page, "Getting Started")).toBeVisible({ timeout: 15_000 });
  await page.reload();
  await expect(navItem(page, "Specs")).toBeVisible({ timeout: 15_000 });
  await expect(navItem(page, "Getting Started")).toBeVisible();
  await navItem(page, "Getting Started").click();
  await expect(page).toHaveURL(new RegExp(`/${ref}/getting-started$`));
  await expect(page.getByText("Your first result is ready")).toBeVisible({ timeout: 15_000 });

  // ── Hide Getting Started is what removes it ─────────────────────────────────
  await page.getByRole("button", { name: "Hide Getting Started" }).click();
  await expect(page).toHaveURL(new RegExp(`/${ref}/specs$`), { timeout: 15_000 });
  await expect(navItem(page, "Getting Started")).toHaveCount(0);
  await page.reload();
  await expect(navItem(page, "Specs")).toBeVisible({ timeout: 15_000 });
  await expect(navItem(page, "Getting Started")).toHaveCount(0);
  await page.goto(tenantPath(namespace, memex, "/getting-started"));
  await expect(page).toHaveURL(new RegExp(`/${ref}/specs$`), { timeout: 15_000 });
  await expect(navItem(page, "Getting Started")).toHaveCount(0);
});

test(T_INVITED, async ({ page, request, resources }) => {
  const ownerEmail = resources.email("j132-inviter");
  await ensureUser(ownerEmail);
  const org = await seedOrg({ ownerEmail, slug: resources.slug("j132-team"), name: "Team Org", memexName: "Team Memex" });
  const ns = org.namespaceSlug;
  const mx = org.memexSlug;
  const ref = `${ns}/${mx}`;
  const { token } = await createInvite(org.orgId);
  const destination = `/invite/${token}`;
  const email = resources.email("j132-invited", "memex.ai");
  const { verificationToken } = await signupWithToken({ email, password: PASSWORD, destination });
  await verify(page, verificationToken, destination);
  await page.getByLabel("Your name").fill("Riley Example");
  await page.getByRole("button", { name: "Accept invite" }).click();

  // ── Before any MCP traffic: lands on Specs, Getting Started in the sidebar ──
  await expect(page).toHaveURL(new RegExp(`/${ref}/specs$`), { timeout: 15_000 });
  await expect(navItem(page, "Getting Started")).toBeVisible({ timeout: 15_000 });
  await page.goto(tenantPath(ns, mx, "/"));
  await expect(page).toHaveURL(new RegExp(`/${ref}/specs$`), { timeout: 15_000 });
  await navItem(page, "Getting Started").click();
  await expect(page).toHaveURL(new RegExp(`/${ref}/getting-started$`));
  await expect(stepOne(page).getByRole("heading", { name: "Connect your coding agent" })).toBeVisible({
    timeout: 15_000,
  });
  await expect(stepTwo(page).getByRole("heading", { name: "Paste this prompt into your agent" })).toBeVisible();
  await expect(page.getByText("What should your agent do first?")).toHaveCount(0);

  // A bare connect handshake is not "done something": it stays.
  const agent = await connectAgent(page, request);
  await expect(stepTwo(page)).toHaveAttribute("data-state", "open", { timeout: LIVE_MS });
  await page.reload();
  await expect(page).toHaveURL(new RegExp(`/${ref}/getting-started$`));
  await expect(navItem(page, "Getting Started")).toBeVisible({ timeout: 15_000 });

  // ── Their agent does something: Getting Started is gone on the next load ────
  await agent.call("list_docs", { memex: ref });
  await expect(async () => {
    await page.goto(tenantPath(ns, mx, "/specs"));
    await expect(navItem(page, "Specs")).toBeVisible({ timeout: 10_000 });
    await expect(navItem(page, "Getting Started")).toHaveCount(0, { timeout: 5_000 });
  }).toPass({ timeout: 30_000 });
  // And it stays gone after a reload.
  await page.reload();
  await expect(navItem(page, "Specs")).toBeVisible({ timeout: 15_000 });
  await expect(navItem(page, "Getting Started")).toHaveCount(0);

  for (const path of ["/getting-started", "/home", "/"]) {
    await page.goto(tenantPath(ns, mx, path));
    await expect(page).toHaveURL(new RegExp(`/${ref}/specs$`), { timeout: 15_000 });
    await expect(page.getByTestId("first-run-home")).toHaveCount(0);
  }
  await expect(navItem(page, "Getting Started")).toHaveCount(0);
});
