import { test, expect, bareUrl, emitAcEvents } from "./helpers/index.js";

// Journey 24 — Integrations setup surface (spec-201 + spec-642, std-28 gate).
//
// SCOPE: the consolidated /settings/integrations page is the single discoverable
// surface for BOTH connecting an agent and installing the AC emitter. spec-642 made its
// "Set up Memex" section render the shared "Your coding agent" picker Getting Started
// uses, MCP only. spec-695: the agents are radio pills, and Settings shows only step 1
// (add Memex to the agent); starting the agent is Getting Started's step 2. This journey proves that end-to-end in a real browser — route → React
// → rendered page → live picker interaction + clipboard — which the jsdom suites can't.
//
// Emits spec-201 scope ACs (ac-1/ac-2) and spec-642 ac-1 (TEST_1); the AC-emitter
// section still emits spec-201 ac-3/ac-4 (TEST_2).

const AC201 = (n: number) =>
  `mindset-prod/memex-building-itself/specs/spec-201/acs/ac-${n}`;
const AC642 = (n: number) =>
  `mindset-prod/memex-building-itself/specs/spec-642/acs/ac-${n}`;

const ACS_BY_TEST: Record<string, string[]> = {};

test.afterEach(async ({}, testInfo) => {
  if (testInfo.status === "skipped") return;
  const acRefs = ACS_BY_TEST[testInfo.title] ?? [];
  if (acRefs.length === 0) return;
  await emitAcEvents(
    acRefs,
    testInfo.status === "passed" ? "pass" : "fail",
    `packages/ui/e2e/journey-24-integrations-setup.spec.ts::${testInfo.title}`,
    testInfo.duration,
  );
});

const TEST_1 =
  "Set up Memex is the shared agent picker: switching agents swaps the steps, Copy writes the command, the env-derived MCP URL reaches the page (spec-201 ac-1/ac-2; spec-642 ac-1)";
ACS_BY_TEST[TEST_1] = [AC201(1), AC201(2), AC642(1)];

test(TEST_1, async ({ page }) => {
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);

  // std-28: path-based nav. The route is top-level + member-visible.
  await page.goto(bareUrl("/settings/integrations"));
  await expect(
    page.getByRole("heading", { name: "Integrations", level: 1 }),
  ).toBeVisible({ timeout: 15_000 });

  const setup = page.locator("#install-memex");

  // spec-201 ac-1: one surface for connecting an agent and installing the AC emitter.
  await expect(setup.getByRole("heading", { name: "Set up Memex" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Install the AC emitter" })).toBeVisible();

  // spec-642 ac-1: the shared picker, defaulting to Claude Code. spec-695: the agents are
  // radio pills, and Settings shows step 1 only (add Memex): no step 2, no start line. Claude
  // Code's step 1 is the add command, its token masked until Copy.
  const picker = setup.getByTestId("agent-install-picker");
  await expect(picker).toBeVisible();
  const agents = setup.getByRole("group", { name: "Your coding agent" });
  const agent = (name: string) => agents.getByRole("radio", { name, exact: true });
  // The radio is visually hidden behind its pill; a person clicks the pill's text.
  const choose = (name: string) => agents.getByText(name, { exact: true }).click();
  await expect(agent("Claude Code")).toBeChecked();
  await expect(setup.getByTestId("home-step-1")).toContainText("Add Memex to Claude Code");
  await expect(setup.getByTestId("home-step-2")).toHaveCount(0);
  await expect(setup.getByTestId("home-start-line")).toHaveCount(0);
  await expect(setup.getByTestId("home-setup-command-text")).toHaveText(
    /^claude mcp add --scope user --transport http memex https?:\/\/.+\/mcp --header "Authorization: Bearer mxt_••••••••"$/,
  );
  const block = setup.getByTestId("home-install-block");

  // spec-201 ac-2: the env-derived MCP URL (a real http(s) URL ending in /mcp) reaches
  // the browser — "Other" shows the bare URL.
  await choose("Other");
  await expect(agent("Other")).toBeChecked();
  const mcpUrlText = (await block.textContent())?.trim() ?? "";
  expect(mcpUrlText).toMatch(/^https?:\/\/.+\/mcp$/);

  // Switching agents swaps the steps.
  await choose("Cursor");
  await expect(setup.getByTestId("home-step-1")).toContainText("Add Memex to Cursor");
  await expect(setup.getByRole("link", { name: "Add to Cursor" })).toBeVisible();
  await expect(setup.getByTestId("home-install-fallback")).toContainText(".cursor/mcp.json");
  await choose("GitHub Copilot (VS Code)");
  await expect(setup.getByTestId("home-step-1")).toContainText("Add Memex to VS Code");
  await expect(setup.getByRole("link", { name: "Add to VS Code" })).toBeVisible();
  await expect(picker).toContainText("When VS Code asks, click Install, then sign in to Memex in your browser.");
  await expect(setup.getByTestId("home-step-2")).toHaveCount(0);

  // spec-201 ac-2: copy controls are live — Copy writes the command to the clipboard and
  // the control confirms. Proves the real clipboard path, not just markup.
  await choose("Codex");
  const copy = setup.getByRole("button", { name: "Copy the Codex install command" });
  await copy.click();
  await expect(copy).toHaveText("Copied");
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  expect(copied).toBe(`codex mcp add memex --url ${mcpUrlText}`);
});

const TEST_2 =
  "the AC-emitter section installs from the shared adapter matrix — command, key, Emission Keys deep link, tagAc example (ac-3 / ac-4)";
ACS_BY_TEST[TEST_2] = [AC201(3), AC201(4)];

test(TEST_2, async ({ page }) => {
  await page.goto(bareUrl("/settings/integrations"));
  await expect(
    page.getByRole("heading", { name: "Install the AC emitter" }),
  ).toBeVisible({ timeout: 15_000 });

  // ac-4: the adapter matrix is data-sourced from the shared manifest — one row
  // per shipped adapter. (Manifest drift is guarded by AcEmitterSection.test.tsx;
  // here we assert the matrix actually renders every adapter in the browser.)
  const matrix = page.getByRole("table", { name: "AC emitter adapters" });
  await expect(matrix).toBeVisible();
  await expect(matrix.getByRole("row")).toHaveCount(4);
  for (const pkg of [
    "@memex-ai-ac/vitest",
    "memex-ai-ac-pytest",
    "@memex-ai-ac/jest",
    "github.com/mindset-ai/memex-ai-ac-go",
  ]) {
    await expect(matrix.getByText(pkg, { exact: true })).toBeVisible();
  }
  // ac-4: per-adapter statuses are shown, and a non-available adapter is
  // non-selectable (the row button is disabled).
  await expect(matrix.getByText("Available").first()).toBeVisible();
  await expect(matrix.getByText("Coming soon")).toBeVisible();
  await expect(matrix.getByRole("row", { name: /pytest/ })).toBeDisabled();

  // ac-3: the install instructions for the default (available) adapter — the
  // command, the MEMEX_EMIT_KEY step, the Emission Keys deep link, the tagAc
  // example — are all present on the surface.
  const emitter = page.locator("#install-ac-emitter");
  await expect(
    emitter.getByText("npm install --save-dev @memex-ai-ac/vitest"),
  ).toBeVisible();
  await expect(emitter.getByText(/MEMEX_EMIT_KEY=/)).toBeVisible();
  await expect(emitter.getByRole("link", { name: "Emission Keys" })).toBeVisible();
  // `tagAc('` (with the quote) is the tagged-test example in the code block; the
  // bare `tagAc()` in the prose above is a separate match, so anchor on the quote
  // to stay unambiguous.
  await expect(
    emitter.getByText("tagAc('your-namespace/your-memex/specs/spec-1/acs/ac-1')"),
  ).toBeVisible();
});
