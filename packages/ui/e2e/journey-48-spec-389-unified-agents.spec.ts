// Journey 48 — the unified in-app agents on the Standards + Issues surfaces (spec-389).
//
// One end-to-end story: a member opens the Standards surface and finds the
// STANDARDS agent docked in the left rail on the one shared agent standard (the
// shell set by the scaffold assistant, spec-360); the same is true of the ISSUES
// agent on the Issues surface. Each agent opens with the shared STATIC intro card
// — NOT a money-burning opening LLM turn (dec-1) — a simple "<X> agent" heading,
// a live chat input, and the shared collapse-to-strip affordance. Navigation is
// path-based [std-2]; all seeding goes over the test-only HTTP surface (real
// services → std-8 bus); no SQL.
//
// The propose-then-confirm AUTHORING flows (clause edits, issue triage) drive
// non-deterministic LLM turns, so they are verified deterministically at the
// unit/integration layer (the MODE_TOOLS gate, the context builders, the system
// prompt blocks, ChatContext mode entry). This journey covers the user-facing
// SURFACE spec-389 adds: each agent is present, on the unified shell, and usable.
//
// Verifies spec-389 ac-1 (the one visual standard) and ac-4 (the standards +
// issues agents live on their surfaces).
//
// spec-585 REPLACED CLAIMS: each panel now hosts a Mindset agent (the e2e server mounts
// the fake element). The legacy static intro card (agent-intro-*), the chat-markdown
// message area and the chat-input textarea belonged to Memex's own renderer and are
// gone — Mindset's element owns the transcript, its empty state and the composer. The
// nearest claims asserted instead: the panel hosts the mode's Mindset agent
// (chat-panel-mindset + <mindset-agent agent="memex-…">), NO turn runs on arrival (no
// assistant output in the transcript — dec-1's "no money-burning opening turn"), and
// the agent's composer is live; collapse removes the agent, reopen remounts it.
//
// spec-648 (ac-1, ac-2): every panel now arrives CLOSED and opens from the page header's
// Ask button — one button, in the same place on every page. The Issues surface became
// the Inbox's Issues tab. Once open, the agent is exactly the std-38 agent it was.

import { test, expect, tenantPath, type TestResources } from "./helpers/index.js";
import { seedOrgTenant, type SeededOrgTenant } from "./helpers/retained.js";
import { emitAcEvents } from "./helpers/index.js";
import type { Page } from "@playwright/test";
import { openAgent, waitForAgent } from "./helpers/mindset-fake.js";

const AC = [
  "mindset-prod/memex-building-itself/specs/spec-389/acs/ac-1",
  "mindset-prod/memex-building-itself/specs/spec-389/acs/ac-4",
  "mindset-prod/memex-building-itself/specs/spec-585/acs/ac-18",
  "mindset-prod/memex-building-itself/specs/spec-648/acs/ac-1",
  "mindset-prod/memex-building-itself/specs/spec-648/acs/ac-2",
];

interface AgentSeed {
  tenant: SeededOrgTenant;
}

const test2 = test.extend<{ seed: AgentSeed }>({
  seed: async ({ resources }: { resources: TestResources }, use) => {
    const slug = resources.slug("j48");
    const tenant = await seedOrgTenant({ slug });
    await use({ tenant });
  },
});

async function goto(page: Page, seed: AgentSeed, path: string) {
  await page.goto(tenantPath(seed.tenant.namespaceSlug, seed.tenant.memexSlug, path));
}

test2.afterEach(async ({}, testInfo) => {
  if (testInfo.status === "skipped") return;
  await emitAcEvents(
    AC,
    testInfo.status === "passed" ? "pass" : "fail",
    `packages/ui/e2e/journey-48-spec-389-unified-agents.spec.ts::${testInfo.title}`,
    testInfo.duration,
  );
});

test2.describe("Unified in-app agents on Standards + Issues (spec-389)", () => {
  test2("the standards agent docks on the Standards surface with the unified shell", async ({
    page,
    seed,
  }) => {
    await goto(page, seed, "/standards");

    // spec-648: closed on arrival; the header's Ask button opens it.
    const panel = page.getByTestId("standards-assistant-panel");
    await expect(page.getByTestId("ask-agent-button")).toBeVisible({ timeout: 15_000 });
    await expect(panel).toHaveCount(0);
    await openAgent(page);

    // The agent rides the surface as a left-rail panel (the shared rail position).
    await expect(panel).toBeVisible({ timeout: 15_000 });
    await expect(panel.getByText("Standards agent")).toBeVisible();

    // It hosts the standards Mindset agent — and, per dec-1, NO opening LLM turn:
    // the transcript carries no assistant output on arrival.
    await expect(panel.getByTestId("chat-panel-mindset")).toBeVisible();
    await waitForAgent(page);
    await expect(panel.locator("mindset-agent")).toHaveAttribute("agent", "memex-standards");
    await expect(page.getByTestId("mindset-fake-assistant")).toHaveCount(0);

    // The conversation is LIVE on arrival (standards mode binds no doc), so a
    // member can immediately ask about the Standards.
    await expect(panel.getByTestId("mindset-fake-input")).toBeEnabled();

    // The Standards content (the explain target) renders beside it.
    await expect(page.getByTestId("standards-view-toggle")).toBeVisible();
  });

  test2("the issues agent docks on the Issues surface with the unified shell", async ({
    page,
    seed,
  }) => {
    // spec-648: Issues is the Inbox's Issues tab (the old /issues address redirects).
    await goto(page, seed, "/issues");
    await expect(page).toHaveURL(/\/inbox\?tab=issues$/);

    const panel = page.getByTestId("inbox-assistant-panel");
    await expect(panel).toHaveCount(0);
    await openAgent(page);
    await expect(panel).toBeVisible({ timeout: 15_000 });
    await expect(panel.getByText("Issues agent")).toBeVisible();

    // Same shared shell: the issues Mindset agent, no opening LLM turn, live composer.
    await expect(panel.getByTestId("chat-panel-mindset")).toBeVisible();
    await waitForAgent(page);
    await expect(panel.locator("mindset-agent")).toHaveAttribute("agent", "memex-issues");
    await expect(page.getByTestId("mindset-fake-assistant")).toHaveCount(0);
    await expect(panel.getByTestId("mindset-fake-input")).toBeEnabled();

    // The Inbox renders beside it, on its Issues tab.
    await expect(page.getByRole("heading", { name: "Inbox", exact: true })).toBeVisible();
    await expect(page.getByTestId("inbox-tab-issues")).toHaveAttribute("aria-selected", "true");
  });

  test2("the panel closes from its own control, reopens from Ask, and stays open per agent across pages", async ({
    page,
    seed,
  }) => {
    await goto(page, seed, "/standards");

    const panel = page.getByTestId("standards-assistant-panel");
    const ask = page.getByTestId("ask-agent-button");
    await openAgent(page);
    await expect(panel.locator("mindset-agent")).toHaveCount(1, { timeout: 15_000 });
    await expect(ask).toHaveAttribute("aria-pressed", "true");

    // Close: the panel's header control removes the panel entirely — no strip.
    await page.getByTestId("chat-collapse").click();
    await expect(panel).toHaveCount(0);
    await expect(page.getByTestId("standards-assistant-panel-collapsed")).toHaveCount(0);
    await expect(page.locator("mindset-agent")).toHaveCount(0);
    await expect(ask).toHaveAttribute("aria-pressed", "false");

    // Reopen from Ask: the full panel and its live agent are back.
    await ask.click();
    await expect(panel).toBeVisible();
    await expect(panel.locator("mindset-agent")).toHaveCount(1, { timeout: 15_000 });
    await expect(panel.getByTestId("mindset-fake-input")).toBeEnabled();

    // Another agent's page arrives closed (Skills is a different agent)…
    const nav = page.getByTestId("primary-nav");
    await nav.getByRole("link", { name: "Skills", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Skills", exact: true })).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId("skills-assistant-panel")).toHaveCount(0);

    // …and coming back to Standards in the same session, its agent is still open.
    await nav.getByRole("link", { name: "Standards", exact: true }).click();
    await expect(panel).toBeVisible({ timeout: 15_000 });
  });
});
