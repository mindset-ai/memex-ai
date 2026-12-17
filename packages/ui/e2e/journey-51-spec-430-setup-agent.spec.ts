import {
  test,
  expect,
  bareUrl,
  emitAcEvents,
  ensureUser,
  setUserName,
  setIdentityConfirmed,
  DEV_EMAIL,
  DEV_NAME,
} from "./helpers/index.js";

// Journey 51 — spec-642: Settings installs over MCP only (std-28 gate).
//
// SCOPE: /settings/integrations "Set up Memex" renders the shared agent picker (spec-695: radio
// pills, step 1 only). No agent's
// steps tell the user to run `npx -y memex-ai install`, add the memex plugin or paste a
// CLAUDE.md genesis prompt; the CLI is named once, as the CI / no-browser option next to
// MCP Tokens. Old `?client=` deep links (spec-452's tab ids) land on the matching agent.
//
// (The file keeps its spec-430 name; spec-642 dec-1 superseded what it used to assert.)
//
// Emits spec-642 ac-3 (no retired flow) and ac-4 (deep links).

const FILE = "packages/ui/e2e/journey-51-spec-430-setup-agent.spec.ts";
const AC642 = (n: number) =>
  `mindset-prod/memex-building-itself/specs/spec-642/acs/ac-${n}`;

test.afterEach(async ({}, testInfo) => {
  if (testInfo.status === "skipped") return;
  await emitAcEvents(
    [AC642(3), AC642(4)],
    testInfo.status === "passed" ? "pass" : "fail",
    `${FILE}::${testInfo.title}`,
    testInfo.duration,
  );
});

// spec-695: the agents are radio pills, named by their label.
const AGENTS = ["Claude Code", "Claude app", "Cursor", "GitHub Copilot (VS Code)", "Codex", "Other"];

test("Set up Memex is MCP only: no plugin, genesis prompt or npx step for any agent; the CLI is the headless line; ?client=copilot lands on VS Code (spec-642 ac-3/ac-4)", async ({
  page,
}) => {
  // Shared dev user, identity-confirmed so the app routes straight to the surface.
  await ensureUser(DEV_EMAIL);
  await setUserName(DEV_EMAIL, DEV_NAME);
  await setIdentityConfirmed(DEV_EMAIL, true);

  // std-28: path-based nav. An old spec-452 deep link id.
  await page.goto(bareUrl("/settings/integrations?client=copilot"));
  await expect(
    page.getByRole("heading", { name: "Integrations", level: 1 }),
  ).toBeVisible({ timeout: 15_000 });

  const setup = page.locator("#install-memex");
  await expect(setup.getByRole("heading", { name: "Set up Memex" })).toBeVisible();

  // spec-642 ac-4 (dec-3): copilot → VS Code.
  const agents = setup.getByRole("group", { name: "Your coding agent" });
  const agent = (name: string) => agents.getByRole("radio", { name, exact: true });
  // The radio is visually hidden behind its pill; a person clicks the pill's text.
  const choose = (name: string) => agents.getByText(name, { exact: true }).click();
  await expect(agent("GitHub Copilot (VS Code)")).toBeChecked();
  await expect(agent("GitHub Copilot (VS Code)")).toHaveValue("vscode");
  await expect(setup.getByRole("link", { name: "Add to VS Code" })).toBeVisible();

  // spec-642 ac-3: no agent's steps carry the retired flow.
  const picker = setup.getByTestId("agent-install-picker");
  for (const name of AGENTS) {
    await choose(name);
    await expect(agent(name)).toBeChecked();
    await expect(picker).not.toContainText("memex-ai install");
    await expect(setup).not.toContainText("claude plugin");
    await expect(setup).not.toContainText("CLAUDE.md");
    await expect(setup).not.toContainText("YOUR_TOKEN_HERE");
  }
  // Choosing an agent writes it back to the URL, so the link can be shared.
  await expect(page).toHaveURL(/[?&]client=other\b/);

  // The CLI is named once, as the CI / no-browser option, pointing at MCP Tokens.
  const headless = setup.getByTestId("install-headless");
  await expect(headless).toContainText("On a machine with no browser");
  await expect(headless).toContainText("npx -y memex-ai install");
  await expect(headless.getByRole("link", { name: "MCP Tokens" })).toHaveAttribute("href", "#mcp-tokens");

  // An unknown id falls back to Claude Code; another old id maps to the Claude app.
  await page.goto(bareUrl("/settings/integrations?client=emacs"));
  await expect(agent("Claude Code")).toBeChecked({ timeout: 15_000 });
  await page.goto(bareUrl("/settings/integrations?client=claude-desktop"));
  await expect(agent("Claude app")).toBeChecked({ timeout: 15_000 });
});
