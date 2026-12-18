// Journey 139 — spec-695: the agent offers a Spec, and the install steps that get it there.
//
//   1. Getting Started's picker, radio pills: Claude Code first, then Codex, GitHub Copilot,
//      Cursor, the Claude app and other. Every agent is two numbered steps: 1 adds Memex, 2 starts
//      the agent on the setup line, one Copy each. Claude Code's add line is one line for every
//      shell (no Windows form, no remove prefix, no start chained on); removing an older entry
//      and the Windows note sit in collapsed help. Codex and Claude Code start from a terminal
//      (`codex|claude "Set me up in Memex"`); Copilot is told the words in its chat.
//   2. Settings → Integrations, for someone with no Getting Started (the dev user, whose account
//      predates the new experience): step 1 only, the same Claude Code add line, minted on Copy.
//   3. The "Offer to plan features as Specs" switch: on by default for a new person, saved on the
//      server across a reload, and read by their agent on its next MCP initialize, whose
//      instructions begin with the Spec-offer sentence only while it is on (dec-2, dec-4).
//
// Everything goes through the real screens and the real /mcp endpoint; seeding is the env-gated
// test surface only (std-28).

import type { APIRequestContext, Locator, Page } from "@playwright/test";
import { specOfferLine } from "@memex/shared";
import {
  test,
  expect,
  bareUrl,
  DEV_EMAIL,
  installAcEmission,
  markEmailVerified,
  signupWithToken,
} from "./helpers/index.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-695/acs/ac-${n}`;
const PASSWORD = "correct-horse-battery-staple-9";
const MCP_URL = `${process.env.E2E_API_URL ?? `http://localhost:${process.env.E2E_SERVER_PORT ?? 8090}`}/mcp`;
const SETUP_ROUTE = "/api/getting-started/setup-command";

const T_PICKER = "Getting Started's picker: agent order, the one add line, the start line, Codex and Copilot";
const T_SETTINGS = "Settings: someone without Getting Started copies the same Claude Code line";
const T_SWITCH = "the Spec offer switch is saved and decides what the agent's next session is told";

installAcEmission(test, import.meta.url, {
  [T_PICKER]: [AC(11), AC(5)],
  [T_SETTINGS]: [AC(12)],
  [T_SWITCH]: [AC(13), AC(8)],
});

test.describe.configure({ timeout: 150_000 });

const clipboard = (page: Page) => page.evaluate(() => navigator.clipboard.readText());
const commandText = (page: Page) => page.getByTestId("home-setup-command-text");
// spec-695: Claude Code's step 1, the add alone, for every project.
const ADD_SHAPE = /^claude mcp add --scope user --transport http memex \S+\/mcp --header "Authorization: Bearer mxt_[A-Za-z0-9_-]+"$/;
const agentPills = (scope: Page | Locator) => scope.getByRole("group", { name: "Your coding agent" });
const agentRadio = (scope: Page | Locator, name: string) =>
  agentPills(scope).getByRole("radio", { name, exact: true });
/** The radio is visually hidden behind its pill; a person clicks the pill (its label). */
const chooseAgent = (scope: Page | Locator, name: string) =>
  agentPills(scope).getByText(name, { exact: true }).click();

async function arriveOnGettingStarted(page: Page, resources: { email: (p: string, d?: string) => string; slug: (p: string) => string }, prefix: string) {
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
  return email;
}

/** The answers of the real setup-command route, as the page receives them. */
function watchMints(page: Page) {
  const answers: Array<{ status: number; token?: string; command?: string; expiresAt?: string }> = [];
  page.on("response", async (response) => {
    if (!response.url().endsWith(SETUP_ROUTE) || response.request().method() !== "POST") return;
    const answer: (typeof answers)[number] = { status: response.status() };
    try {
      Object.assign(answer, await response.json());
    } catch {
      // A non-JSON body leaves the commands unset, which the assertions report.
    }
    answers.push(answer);
  });
  return answers;
}

/** The instructions a fresh MCP session is given, for the person signed in on this page. */
async function initializeInstructions(page: Page, request: APIRequestContext): Promise<string> {
  const minted = await page.evaluate(async () => {
    const token = localStorage.getItem("memex-auth-token");
    const res = await fetch("/api/mcp/tokens", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify({ label: "journey-139 agent" }),
    });
    return { status: res.status, body: await res.json() };
  });
  expect(minted.status, JSON.stringify(minted.body)).toBeLessThan(300);
  const token = (minted.body.token ?? minted.body.rawToken) as string;
  const res = await request.post(MCP_URL, {
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    },
    data: {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "claude-code", version: "1.0.0" } },
    },
  });
  expect(res.ok(), `initialize: ${res.status()}`).toBeTruthy();
  const line = (await res.text()).split("\n").find((l) => l.startsWith("data: "));
  return (JSON.parse(line!.slice(6)) as { result: { instructions?: string } }).result.instructions ?? "";
}

test(T_PICKER, async ({ page, context, resources }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const mints = watchMints(page);
  await arriveOnGettingStarted(page, resources, "j139-pick");

  const agents = agentPills(page);
  await expect(agentRadio(page, "Claude Code")).toBeChecked();
  await expect(agents.getByRole("radio")).toHaveCount(6);
  await expect(agents.locator("label")).toHaveText([
    "Claude Code",
    "Codex",
    "GitHub Copilot (VS Code)",
    "Cursor",
    "Claude app",
    "Other",
  ]);
  const step1 = page.getByTestId("home-step-1");
  const step2 = page.getByTestId("home-step-2");
  const startLine = page.getByTestId("home-start-line");

  // ── Claude Code: one add line for every shell, minted on Copy ─────────────
  await expect(page.locator('[data-testid^="home-step-"]')).toHaveCount(2);
  await expect(page.getByRole("button", { name: /macOS \/ Linux|Windows/ })).toHaveCount(0);
  await expect(commandText(page)).toHaveText(
    /^claude mcp add --scope user --transport http memex \S+\/mcp --header "Authorization: Bearer mxt_••••••••"$/,
  );
  for (const chained of ["$", ";", "&&", "claude mcp remove"]) {
    await expect(commandText(page)).not.toContainText(chained);
  }
  await page.getByRole("button", { name: /Copy command/ }).click();
  await expect(page.getByRole("button", { name: /Copied/ })).toBeVisible();
  await expect.poll(() => mints.length).toBe(1);
  expect(mints[0]!.status).toBe(200);
  expect(Object.keys(mints[0]!).sort()).toEqual(["command", "expiresAt", "status", "token"]);
  await expect.poll(() => clipboard(page)).toBe(mints[0]!.command);
  expect(mints[0]!.command).toMatch(ADD_SHAPE);
  // Someone who added Memex before, or is on Windows, finds the help folded under step 1.
  const claudeHelp = step1.getByTestId("home-install-help");
  await expect(claudeHelp).toContainText("Added Memex to Claude Code before, or using Windows?");
  await expect(claudeHelp).toContainText("claude mcp remove --scope local memex\nclaude mcp remove --scope user memex");
  await expect(claudeHelp).toContainText("paste the same line into Command Prompt instead");

  // Step 2 starts Claude Code on the setup line, copied as is and minting nothing.
  await expect(step2.getByRole("heading", { name: "Step 2: Start Claude Code with Memex", exact: true })).toBeVisible();
  await expect(startLine).toHaveText('claude "Set me up in Memex"');
  await page.getByRole("button", { name: "Copy the Claude Code start command" }).click();
  await expect.poll(() => clipboard(page)).toBe('claude "Set me up in Memex"');
  expect(mints.length).toBe(1);

  // ── Codex: adds Memex only (PowerShell 5.1 has no &&), then its own start line ──
  await chooseAgent(page, "Codex");
  await expect(agentRadio(page, "Codex")).toBeChecked();
  await expect(step1.getByRole("heading", { name: "Step 1: Add Memex to Codex", exact: true })).toBeVisible();
  const block = page.getByTestId("home-install-block");
  await expect(block).toHaveText(/^codex mcp add memex --url https?:\/\/\S+\/mcp$/);
  await page.getByRole("button", { name: "Copy the Codex install command" }).click();
  await expect.poll(() => clipboard(page)).toBe(await block.textContent());
  const codexHelp = step1.getByTestId("home-install-help");
  await expect(codexHelp).toContainText("Using Windows?");
  await expect(codexHelp).not.toContainText("claude mcp remove");
  await expect(step2.getByRole("heading", { name: "Step 2: Start Codex with Memex", exact: true })).toBeVisible();
  await expect(startLine).toHaveText('codex "Set me up in Memex"');
  await page.getByRole("button", { name: "Copy the Codex start command" }).click();
  await expect.poll(() => clipboard(page)).toBe('codex "Set me up in Memex"');

  // ── Copilot: the one-click install, then the words to send in its chat ─────
  await chooseAgent(page, "GitHub Copilot (VS Code)");
  await expect(agentRadio(page, "GitHub Copilot (VS Code)")).toBeChecked();
  await expect(page.getByRole("link", { name: "Add to VS Code" })).toBeVisible();
  await expect(step1.getByTestId("home-install-help")).toHaveCount(0);
  await expect(step2.getByRole("heading", { name: "Step 2: Start Copilot with Memex", exact: true })).toBeVisible();
  await expect(step2).toContainText("Open Copilot Chat in Agent mode. Paste this into your agent's chat and send it.");
  await expect(startLine).toHaveText("Set me up in Memex");
  await page.getByRole("button", { name: "Copy what to send GitHub Copilot (VS Code)" }).click();
  await expect.poll(() => clipboard(page)).toBe("Set me up in Memex");
  await expect(page.getByTestId("home-then-say")).toHaveCount(0);
  await expect(page.getByTestId("first-run-home")).not.toContainText(/mxt_[A-Za-z0-9]/);
});

test(T_SETTINGS, async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  // The dev user's account predates the new experience: no Getting Started.
  await markEmailVerified(DEV_EMAIL);
  const mints = watchMints(page);
  await page.goto(bareUrl("/settings/integrations"));
  const setup = page.locator("#install-memex");
  await expect(setup.getByRole("heading", { name: "Set up Memex" })).toBeVisible({ timeout: 15_000 });
  await expect(agentRadio(setup, "Claude Code")).toBeChecked();
  await expect(setup).not.toContainText("there is no token to paste");
  // Settings shows step 1 only: nobody here is starting out.
  await expect(setup.getByTestId("home-step-1")).toBeVisible();
  await expect(setup.getByTestId("home-step-2")).toHaveCount(0);
  await expect(setup.getByRole("button", { name: /macOS \/ Linux|Windows/ })).toHaveCount(0);
  await setup.getByRole("button", { name: /Copy command/ }).click();
  await expect(setup.getByRole("button", { name: /Copied/ })).toBeVisible({ timeout: 15_000 });
  await expect.poll(() => mints.length).toBe(1);
  expect(mints[0]!.status).toBe(200);
  await expect.poll(() => clipboard(page)).toBe(mints[0]!.command);
  expect(mints[0]!.command).toMatch(ADD_SHAPE);
});

test(T_SWITCH, async ({ page, request, resources }) => {
  await arriveOnGettingStarted(page, resources, "j139-switch");
  const sentence = specOfferLine();

  // A new person has it on without choosing, and their agent is told so first.
  const before = await initializeInstructions(page, request);
  expect(before.split("\n")[0]).toBe(sentence);
  expect(sentence.length).toBeLessThanOrEqual(250);

  await page.goto(bareUrl("/settings/integrations"));
  const offer = page.getByTestId("spec-offer");
  const toggle = offer.getByRole("switch", { name: "Offer to plan features as Specs" });
  await expect(toggle).toHaveAttribute("aria-checked", "true", { timeout: 15_000 });

  // Off: saved, still off after a reload, and the next session is not told.
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", "false");
  await page.reload();
  await expect(toggle).toHaveAttribute("aria-checked", "false", { timeout: 15_000 });
  const me = await page.evaluate(async () => {
    const res = await fetch("/api/auth/me", {
      headers: { Authorization: `Bearer ${localStorage.getItem("memex-auth-token")}` },
    });
    return (await res.json()) as { specOffer?: boolean };
  });
  expect(me.specOffer).toBe(false);
  const off = await initializeInstructions(page, request);
  expect(off).not.toContain(sentence);

  // On again: the next session is told again.
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", "true");
  const on = await initializeInstructions(page, request);
  expect(on.split("\n")[0]).toBe(sentence);
});
