import { test, expect, bareUrl, emitAcEvents } from "./helpers/index.js";
import type { Page } from "@playwright/test";
import { seedOrgTenant } from "./helpers/retained.js";
import { agentSaid, agentToolCalls, queueAgentTurn, type AgentStep } from "./helpers/mindset-fake.js";

// spec-230 — in-app Spec creation reaches web ↔ MCP parity: a substantial input
// fleshes out into a RICH, multi-section Spec (sections + decision + AC) and the
// user lands ON the populated Spec; a vague one-liner stays LIGHT (overview only).
//
// spec-585: the New Spec modal now hosts the Mindset creation agent (the e2e server
// mounts the fake element). The agent is SCRIPTED — its page tools (create_doc /
// section add / decision create / ac create) execute for real through
// /agent-tools/execute against a freshly seeded, isolated memex, so the authored
// sections/decision/AC are genuine server state. Because the memex is fresh, the first
// created Spec is deterministically `spec-1` (nextSpecHandle is per-memex), which lets
// us pre-queue the authoring steps with a known ref.
//
// spec-585 REPLACED CLAIM: the legacy modal rendered collapsed "Ran <tool>" markers,
// which this journey asserted. Mindset renders its own tool rows, so the journey now
// asserts the page-tool RESULTS the server returned (none an error) and — for the light
// case — the persisted Spec itself (no body sections), read back from the API.
//
// Scope boundary (honest): with a scripted agent the journey proves the PLUMBING —
// authoring tools run for real past create_doc, and the modal lands the user on the
// populated Spec (rich) vs. stops at a light Spec (vague). The model's input-driven
// JUDGMENT (deciding a substantial doc warrants richness) is the prompt's job and is
// pinned by system-prompt.creation-parity (ac-8); it is not faked here.

const SPEC230 = "mindset-prod/memex-building-itself/specs/spec-230";
const AC_RICH = `${SPEC230}/acs/ac-11`; // paste → rich, lands on Spec
const AC_NAV = `${SPEC230}/acs/ac-9`; // loop continues + navigates
const AC_LIGHT = `${SPEC230}/acs/ac-4`; // vague → light, no stub scaffolding
const AC_MINDSET = "mindset-prod/memex-building-itself/specs/spec-585/acs/ac-18";

const SUBSTANTIAL_DOC = [
  "# Realtime Presence PRD",
  "",
  "## Problem",
  "Users can't tell who else is viewing a document. We need live presence.",
  "",
  "## Goals",
  "- Show avatars of active viewers in the doc header.",
  "- Sub-second join/leave updates over the existing SSE bus.",
  "- No new infrastructure; reuse the mutation bus.",
  "",
  "## Design",
  "Avatar stack in the header, overflow collapses to a +N pill.",
  "",
  "## Architecture",
  "A presence channel keyed by docId on the SSE bus; ephemeral, not persisted.",
  "",
  "## Open questions",
  "- Do we debounce rapid focus/blur churn server-side or client-side?",
].join("\n");

/** Open the New Spec modal from the board and send `text` through its agent. */
async function createThroughModal(page: Page, steps: AgentStep[], text: string): Promise<void> {
  await page.getByRole("button", { name: "+ New Spec" }).click();
  const modal = page.getByTestId("new-spec-modal-mindset");
  await expect(modal).toBeVisible();
  await queueAgentTurn(page, steps);
  await modal.getByTestId("mindset-fake-input").fill(text);
  await modal.getByTestId("mindset-fake-send").click();
}

test.describe("spec-230 — in-app creation reaches MCP parity (rich vs light)", () => {
  test.afterEach(async ({}, testInfo) => {
    await emitAcEvents(
      [AC_RICH, AC_NAV, AC_LIGHT, AC_MINDSET],
      testInfo.status === "passed" ? "pass" : "fail",
      `packages/ui/e2e/journey-26-creation-parity.spec.ts::${testInfo.title}`,
      testInfo.duration,
    );
  });

  test("a substantial document fleshes out into a rich, multi-section Spec the user lands on", async ({ page }) => {
    const tenant = await seedOrgTenant({
      slug: "spec230-rich",
      ownerEmail: "dev@memex.ai",
      memexSlug: "creation",
    });
    const specRef = `${tenant.namespaceSlug}/${tenant.memexSlug}/specs/spec-1`;

    // Bootstrap the dev session, then land on the seeded memex's Specs board.
    await page.goto(bareUrl("/"), { waitUntil: "commit" });
    await page.goto(bareUrl(`/${tenant.namespaceSlug}/${tenant.memexSlug}/specs`));
    await expect(page.getByRole("heading", { name: "Specs" })).toBeVisible({ timeout: 15_000 });

    // The agent's authoring run: create the Spec, then flesh it out (two body sections
    // + a decision + a scope AC) against the real spec-1, then the closing hand-off
    // text. This is exactly the MCP authoring shape.
    await createThroughModal(
      page,
      [
        {
          tool: "create_doc",
          args: {
            title: "Realtime Presence",
            purpose: "Live presence: show who is viewing a document, in real time, over the existing SSE bus.",
            docType: "spec",
          },
        },
        {
          tool: "section",
          args: {
            verb: "add",
            ref: specRef,
            sectionType: "design",
            title: "Design",
            content: "Avatar stack in the doc header; overflow collapses to a +N pill.",
          },
        },
        {
          tool: "section",
          args: {
            verb: "add",
            ref: specRef,
            sectionType: "architecture",
            title: "Architecture",
            content: "Ephemeral presence channel keyed by docId on the SSE bus; not persisted.",
          },
        },
        {
          tool: "decision",
          args: {
            verb: "create",
            ref: specRef,
            title: "Debounce focus/blur churn client-side or server-side?",
            context: "Rapid focus/blur could flood the bus.",
          },
        },
        {
          tool: "ac",
          args: {
            verb: "create",
            ref: specRef,
            kind: "scope",
            statement: "Active viewers' avatars appear in the doc header within one second of joining.",
          },
        },
        { say: "Your Spec is ready — I've drafted the Design, Architecture, a decision, and an acceptance criterion." },
      ],
      SUBSTANTIAL_DOC,
    );

    // The run continued PAST create_doc — every authoring tool ran for real, and the
    // server answered none of them with an error.
    await agentSaid(page, /Your Spec is ready/).toBeVisible({ timeout: 20_000 });
    const calls = await agentToolCalls(page);
    expect(calls.map((c) => c.name)).toEqual(["create_doc", "section", "section", "decision", "ac"]);
    for (const c of calls) expect(c.result, `${c.name} failed`).not.toMatch(/^Error:/);
    await page.screenshot({ path: "test-results/spec230-rich-1-authored.png" });

    // No dead-end: a primary "Open Spec" lands the user on the populated Spec.
    const openSpec = page.getByTestId("new-spec-open");
    await expect(openSpec).toBeVisible({ timeout: 15_000 });
    await openSpec.click();

    await expect(page).toHaveURL(/\/specs\/spec-1$/, { timeout: 15_000 });
    // The Spec is RICH — the authored body sections render (DocOutline lists them).
    await expect(page.getByText("Realtime Presence").first()).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText("Design").first()).toBeVisible();
    await expect(page.getByText("Architecture").first()).toBeVisible();
    await page.screenshot({ path: "test-results/spec230-rich-2-populated-spec.png", fullPage: true });
  });

  test("a vague one-liner stays a light Spec — no force-scaffolded stub sections", async ({ page }) => {
    const tenant = await seedOrgTenant({
      slug: "spec230-light",
      ownerEmail: "dev@memex.ai",
      memexSlug: "creation",
    });

    await page.goto(bareUrl("/"), { waitUntil: "commit" });
    await page.goto(bareUrl(`/${tenant.namespaceSlug}/${tenant.memexSlug}/specs`));
    await expect(page.getByRole("heading", { name: "Specs" })).toBeVisible({ timeout: 15_000 });

    // A vague one-liner: the agent creates the Overview and stops — no extra
    // authoring steps, so no stub sections are force-scaffolded (the spec-5
    // Issue-4 guardrail still holds).
    await createThroughModal(
      page,
      [
        {
          tool: "create_doc",
          args: {
            title: "Maybe improve onboarding",
            purpose: "A vague idea to revisit onboarding at some point.",
            docType: "spec",
          },
        },
        { say: "Created a light Spec — add detail whenever you're ready." },
      ],
      "maybe we should improve onboarding someday",
    );

    await agentSaid(page, /Created a light Spec/).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId("new-spec-open")).toBeVisible({ timeout: 15_000 });
    const calls = await agentToolCalls(page);
    expect(calls.map((c) => c.name)).toEqual(["create_doc"]);
    expect(calls[0].result).not.toMatch(/^Error:/);

    // create_doc itself scaffolded nothing beyond the Overview — read the persisted Spec
    // back from the API (not the modal's state).
    const apiBase = process.env.E2E_API_URL ?? `http://localhost:${process.env.E2E_SERVER_PORT ?? 8090}`;
    const res = await page.request.get(`${apiBase}/api/${tenant.namespaceSlug}/${tenant.memexSlug}/docs/spec-1`);
    expect(res.ok()).toBeTruthy();
    const doc = (await res.json()) as { title: string; sections?: { sectionType?: string }[]; decisions?: unknown[] };
    expect(doc.title).toBe("Maybe improve onboarding");
    const bodySections = (doc.sections ?? []).filter((s) => s.sectionType && s.sectionType !== "overview");
    expect(bodySections).toHaveLength(0);
    expect(doc.decisions ?? []).toHaveLength(0);
    await page.screenshot({ path: "test-results/spec230-light-1-overview-only.png" });
  });
});
