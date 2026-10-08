import { test, expect, tenantPath, switchToEditing, sendChat } from "./helpers/index.js";
import { seedOrgTenant, seedSpec } from "./helpers/retained.js";
import { agentSaid, agentToolCalls, emitAnnotatedAcs, queueAgentTurn } from "./helpers/mindset-fake.js";

// Journey 9: Agent tool execution + SSE propagation (spec-585: on the Mindset agent)
// Exercises the full tool-use loop through the Mindset host + the real server handler:
//   1. The agent asks to confirm, then calls the add_section PAGE TOOL
//   2. The page tool POSTs to /api/<ns>/<mx>/agent-tools/execute → services/sections.ts#addSection
//   3. addSection emits a doc-change event over SSE (routes/doc-events.ts)
//   4. The open Spec page's useDocChangeStream reloads the doc — the new section
//      appears WITHOUT a manual page reload
//   5. The tool result returns to the agent, which then answers
//
// This catches regressions in the page-tool wiring, the server gates the call passes
// through, the confirm dialog, and the SSE payload shape.

const SPEC = "mindset-prod/memex-building-itself/specs/spec-585";

test.afterEach(async ({}, testInfo) => emitAnnotatedAcs(testInfo, "journey-9-agent-tool-use.spec.ts"));

test("agent page tool creates a section behind the confirm dialog and SSE propagates it", async ({
  page,
  resources,
}) => {
  test.info().annotations.push({ type: "ac", description: `${SPEC}/acs/ac-18` }, { type: "ac", description: `${SPEC}/acs/ac-13` });
  const slug = resources.slug("j9");
  const tenant = await seedOrgTenant({ slug });
  const { docId, handle } = await seedSpec({
    memexId: tenant.memexId,
    title: "Tool-use Spec",
    purpose: "Seed purpose text",
  });
  const docRef = `${tenant.namespaceSlug}/${tenant.memexSlug}/specs/${handle}`;

  await page.goto(tenantPath(tenant.namespaceSlug, tenant.memexSlug, `/docs/${docId}`));
  await expect(page.getByText(/Seed purpose text/)).toBeVisible({ timeout: 15_000 });

  // add_section is an editor-only tool; the dev user opens a seeded Spec in REVIEW
  // posture. Promote to Editing first.
  await switchToEditing(page);

  await queueAgentTurn(page, [
    { tool: "render_confirmation", args: { message: "Add an Approach section to this Spec?" } },
    {
      tool: "add_section",
      onlyIfConfirmed: true,
      args: {
        ref: docRef,
        sectionType: "approach",
        title: "Approach",
        content: "We will tackle the work in three phases: discovery, build, rollout.",
      },
    },
    { say: "Section added." },
  ]);
  await sendChat(page, "add an approach section");

  // Propose-then-confirm (std-38 cl-7): nothing is written until the user confirms.
  const dialog = page.getByTestId("mindset-confirm-dialog");
  await expect(dialog).toBeVisible({ timeout: 15_000 });
  await expect(dialog).toContainText("Add an Approach section");
  await page.getByTestId("mindset-confirm-ok").click();

  await agentSaid(page, /Section added\./).toBeVisible({ timeout: 15_000 });

  // The new section renders WITHOUT a reload: the SSE doc_change triggered a reloadDoc
  // that re-fetched the persisted section — it landed in Postgres and round-tripped.
  await expect(page.getByText(/discovery, build, rollout/i)).toBeVisible({ timeout: 15_000 });

  const calls = await agentToolCalls(page);
  expect(calls.map((c) => c.name)).toEqual(["render_confirmation", "add_section"]);
  expect(calls[0].result).toBe("confirmed");
  expect(calls[1].result).not.toMatch(/^Error:/);
});
