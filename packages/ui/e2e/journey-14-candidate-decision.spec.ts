import { test, expect, tenantPath, switchToEditing, sendChat } from "./helpers/index.js";
import { seedOrgTenant, seedSpec } from "./helpers/retained.js";
import { agentSaid, agentToolCalls, emitAnnotatedAcs, queueAgentTurn } from "./helpers/mindset-fake.js";

// Journey 14 (t-19 W5, rewritten under spec-247 dec-6; spec-585: on the Mindset agent):
// the candidate-decision flow. The agent extracts a decision via
// decision(verb: "create", status:'candidate'); the UI shows the candidate VIEW-ONLY — options
// render as information (no radios), there are no web Approve/Reject controls, and the
// card list carries the coding-agent boundary marker (ac-20 / ac-21). Approval happens
// agent-side (decision verb approve over the shared tool catalog — now a Mindset page tool
// that runs through /agent-tools/execute); the panel updates live via SSE when it does.

const SPEC585 = "mindset-prod/memex-building-itself/specs/spec-585";

test.afterEach(async ({}, testInfo) => emitAnnotatedAcs(testInfo, "journey-14-candidate-decision.spec.ts"));

test("candidate decisions are view-only on the web; approval happens agent-side and the panel updates live", async ({
  page,
  resources,
}) => {
  test.info().annotations.push({ type: "ac", description: `${SPEC585}/acs/ac-18` });
  const slug = resources.slug("j14");
  const tenant = await seedOrgTenant({ slug });
  const { docId, handle } = await seedSpec({
    memexId: tenant.memexId,
    title: "Candidate Spec",
    purpose: "We need to decide.",
  });

  // decision(verb: "create") (which replaced propose_decision) is keyed by the canonical
  // doc REF and takes status:"candidate" for the agent-extracted candidate path.
  const docRef = `${tenant.namespaceSlug}/${tenant.memexSlug}/specs/${handle}`;

  await page.goto(tenantPath(tenant.namespaceSlug, tenant.memexSlug, `/docs/${docId}`));
  await expect(page.getByText(/We need to decide/)).toBeVisible({ timeout: 15_000 });

  // decision(verb: "create") is an editor-only agent tool; promote out of review posture.
  await switchToEditing(page);

  await queueAgentTurn(page, [
    { say: "Looking at the options." },
    {
      tool: "decision",
      args: {
        verb: "create",
        ref: docRef,
        title: "Pick database",
        context: "Two options considered.",
        status: "candidate",
        options: [
          { label: "Postgres", trade_offs: "Familiar; SQL." },
          { label: "DynamoDB", trade_offs: "Scales; weaker queries." },
        ],
      },
    },
    { say: "Candidate filed." },
  ]);
  await sendChat(page, "postgres or dynamodb for the catalog?");
  await agentSaid(page, /Candidate filed/i).toBeVisible({ timeout: 15_000 });
  const created = await agentToolCalls(page);
  expect(created.map((c) => c.name)).toEqual(["decision"]);
  expect(created[0].result).not.toMatch(/^Error:/);

  // Open the Decisions & ACs sub-tab. spec-247 dec-7: there are no longer
  // Candidates/Open/Resolved tabs — every decision renders in one grouped list,
  // so the candidate card is visible directly.
  await page.getByRole("button", { name: /^Decisions?( \(\d+\))? & ACs?( \(\d+\))?$/i }).click();

  const panel = page.getByTestId("decision-panel");

  // spec-247 ac-20 — view-only: the options render as information…
  await expect(panel.getByText("Postgres")).toBeVisible({ timeout: 15_000 });
  await expect(panel.getByText(/Familiar; SQL/)).toBeVisible();
  // …with NO selectable radios and NO web approval controls.
  await expect(panel.getByRole("radio")).toHaveCount(0);
  await expect(panel.getByTestId("candidate-approve")).toHaveCount(0);
  await expect(panel.getByTestId("candidate-reject")).toHaveCount(0);

  // spec-247 ac-21 — the boundary marker says where approval DOES happen.
  const marker = panel.getByTestId("candidate-mcp-marker");
  await expect(marker).toBeVisible();
  await expect(marker).toContainText(/Review the candidate decisions/);
  await expect(marker).toContainText(/not in the browser/i);

  // Approval happens agent-side: the spec assistant (same tool catalog as the
  // MCP coding agents, spec-14 dec-4) calls decision(verb: "approve"); the panel
  // refetches on the SSE `decision updated` event and the decision surfaces
  // as an open card — the server-backed proof the status flipped.
  await queueAgentTurn(page, [
    { say: "Approving." },
    { tool: "decision", args: { verb: "approve", ref: `${docRef}/decisions/dec-1` } },
    { say: "Approved — it's an open decision now." },
  ]);
  await sendChat(page, "yes, that's a real decision — approve it");
  await agentSaid(page, /open decision now/).toBeVisible({ timeout: 15_000 });

  // spec-247 dec-7: no tabs — the approved decision surfaces directly as an
  // open card in the unified list.
  await expect(page.locator('[data-decision-status="open"]').first()).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText("Pick database").first()).toBeVisible({ timeout: 15_000 });
});
