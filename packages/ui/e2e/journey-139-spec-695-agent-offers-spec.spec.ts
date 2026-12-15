// Journey 139 — spec-695: the agent offers a Spec, and the install steps that get it there.
//
//   1. Getting Started's picker: Claude Code first, then Codex, GitHub Copilot, Cursor, the Claude
//      app and other. Claude Code's one-paste line has a Windows form that Copy mints as well;
//      Codex and Copilot both end on "Then say to your agent"; Codex's command chains nothing.
//   2. Settings → Integrations, for someone with no Getting Started (the dev user, whose account
//      predates the new experience): the same Claude Code line, minted on Copy (dec-3).
//   3. The "Offer to plan features as Specs" switch: on by default for a new person, saved on the
//      server across a reload, and read by their agent on its next MCP initialize, whose
//      instructions begin with the Spec-offer sentence only while it is on (dec-2, dec-4).
//
// Everything goes through the real screens and the real /mcp endpoint; seeding is the env-gated
// test surface only (std-28).

import type { APIRequestContext, Page } from "@playwright/test";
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

const T_PICKER = "Getting Started's picker: agent order, the Windows line, Codex and Copilot";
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
  const answers: Array<{ status: number; command?: string; windowsCommand?: string }> = [];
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

  const picker = page.getByLabel("Your coding agent", { exact: true });
  await expect(picker).toHaveValue("claude-code");
  await expect(picker.locator("option")).toHaveText([
    "Claude Code",
    "Codex",
    "GitHub Copilot (VS Code)",
    "Cursor",
    "Claude app",
    "Other",
  ]);

  // ── The Windows form: shown masked, and Copy mints it ─────────────────────
  await page.getByRole("button", { name: "Windows" }).click();
  await expect(page.getByRole("button", { name: "Windows" })).toHaveAttribute("aria-pressed", "true");
  await expect(commandText(page)).toContainText(
    /^powershell -NoProfile -ExecutionPolicy Bypass -Command "claude mcp remove --scope local memex; claude mcp remove --scope user memex; claude mcp add --scope user --transport http memex \S+\/mcp --header 'Authorization: Bearer mxt_••••••••'; if \(\(Get-Variable LASTEXITCODE -ValueOnly\) -eq 0\) \{ claude 'Set me up in Memex' \}"$/,
  );
  await expect(commandText(page)).not.toContainText("$");
  await page.getByRole("button", { name: /Copy command/ }).click();
  await expect(page.getByRole("button", { name: /Copied/ })).toBeVisible();
  await expect.poll(() => mints.length).toBe(1);
  expect(mints[0]!.status).toBe(200);
  const windows = await clipboard(page);
  expect(windows).toBe(mints[0]!.windowsCommand);
  expect(windows).toMatch(/Authorization: Bearer mxt_[A-Za-z0-9_-]+'/);

  // Back to macOS / Linux: the next Copy is the shell form, with a fresh token.
  await page.getByRole("button", { name: "macOS / Linux" }).click();
  await expect(commandText(page)).toContainText(/^claude mcp remove --scope local memex; /);
  await page.getByRole("button", { name: /Copy command/ }).click();
  await expect.poll(() => mints.length).toBe(2);
  await expect.poll(() => clipboard(page)).toBe(mints[1]!.command);
  expect(mints[1]!.command).toMatch(/ && claude "Set me up in Memex"$/);

  // ── Codex: adds Memex only (PowerShell 5.1 has no &&), then the line to say ──
  await picker.selectOption("codex");
  const block = page.getByTestId("home-install-block");
  await expect(block).toHaveText(/^codex mcp add memex --url https?:\/\/\S+\/mcp$/);
  await expect(page.getByTestId("home-then-say")).toHaveText("Then say to your agent: Set me up in Memex");
  await page.getByRole("button", { name: "Copy the Codex install command" }).click();
  await expect.poll(() => clipboard(page)).toBe(await block.textContent());

  // ── Copilot: the one-click install, then the line to say ───────────────────
  await picker.selectOption("vscode");
  await expect(page.getByRole("link", { name: "Add to VS Code" })).toBeVisible();
  await expect(page.getByTestId("home-then-say")).toHaveText("Then say to your agent: Set me up in Memex");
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
  await expect(setup.getByLabel("Your coding agent", { exact: true })).toHaveValue("claude-code");
  await expect(setup).not.toContainText("there is no token to paste");
  await setup.getByRole("button", { name: "macOS / Linux" }).click();
  await setup.getByRole("button", { name: /Copy command/ }).click();
  await expect(setup.getByRole("button", { name: /Copied/ })).toBeVisible({ timeout: 15_000 });
  await expect.poll(() => mints.length).toBe(1);
  expect(mints[0]!.status).toBe(200);
  const copied = await clipboard(page);
  expect(copied).toBe(mints[0]!.command);
  expect(copied).toMatch(
    /^claude mcp remove --scope local memex; claude mcp remove --scope user memex; claude mcp add --scope user --transport http memex \S+\/mcp --header "Authorization: Bearer mxt_[A-Za-z0-9_-]+" && claude "Set me up in Memex"$/,
  );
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
