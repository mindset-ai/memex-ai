import { test, expect, tenantPath } from "./helpers/index.js";
import { seedOrgTenant, seedSpec, setDocStatus } from "./helpers/retained.js";
import { emitAcEvents } from "./helpers/emit-ac.js";
import { agentSaid, queueAgentTurn, waitForAgent } from "./helpers/mindset-fake.js";

// Journey 31 (spec-283): the four Spec review actions have moved OFF the Spec
// page and INTO the agent panel.
//
// This journey exercises the relocation end-to-end on a Specify-phase Spec
// (std-28): the four buttons live in the agent panel; clicking one starts the
// review conversation. The Spec page no longer carries the "Review actions"
// disclosure or the button row. (spec-651: the separate review-handoff copy line is
// gone with per-Spec roles — every member gets the one Specify prompt; journey-32.)
//
// spec-585 REPLACED CLAIMS. On Mindset the conversation is Mindset's element, so
// Memex can no longer see "the conversation is empty" — the review buttons are a
// Memex-owned row ABOVE the element (ChatPanel's Mindset branch) and stay while the
// Spec is in Specify, and the legacy lead line ("Ask a question, or start with a
// review:") is gone with the legacy idle state. So ac-2 ("idle-only — they vanish
// once a conversation starts") is no longer a claim this journey can make; it now
// asserts the nearest Memex-owned outcome instead: clicking a button SENDS the
// Scaffold's review prompt to the agent as the user's turn, and the agent answers.

const SPEC283 = "mindset-prod/memex-building-itself/specs/spec-283";
const SPEC585 = "mindset-prod/memex-building-itself/specs/spec-585";

const ACS_BY_TEST: Record<string, string[]> = {
  "review actions live in the agent panel, not on the Spec page": [
    `${SPEC283}/acs/ac-5`, // relocation preserves coverage + ships an e2e journey
    `${SPEC283}/acs/ac-1`, // buttons appear in the agent panel; clicking starts the review
    `${SPEC283}/acs/ac-3`, // the page no longer shows the row
    `${SPEC585}/acs/ac-18`,
  ],
};

test.afterEach(async ({}, testInfo) => {
  if (testInfo.status === "skipped") return;
  const refs = ACS_BY_TEST[testInfo.title];
  if (!refs) return;
  await emitAcEvents(
    refs,
    testInfo.status === "passed" ? "pass" : "fail",
    `packages/ui/e2e/journey-31-spec-283-review-actions-in-agent.spec.ts::${testInfo.title}`,
    testInfo.duration,
  );
});

test("review actions live in the agent panel, not on the Spec page", async ({ page, resources }) => {
  const tenant = await seedOrgTenant({ slug: resources.slug("j31") });
  const spec = await seedSpec({
    memexId: tenant.memexId,
    title: "Review actions relocation",
    purpose: "Exercise the relocated review actions in the agent panel.",
  });
  await setDocStatus({ memexId: tenant.memexId, docId: spec.docId, status: "specify" });

  await page.goto(tenantPath(tenant.namespaceSlug, tenant.memexSlug, `/specs/${spec.handle}`));

  // spec-648: the agent panel arrives closed; waitForAgent opens it. Once open, its
  // heading is always present. (The Specify overview prose sits behind the Narrative
  // sub-tab, so it's not a reliable page-load anchor — the panel heading is.)
  await waitForAgent(page);
  await expect(page.getByText("Spec assistant")).toBeVisible({ timeout: 15_000 });

  // ── The agent panel carries the four review buttons (ac-1) ──
  // The row only renders once the bound doc is a Spec in Specify, so its visibility
  // also proves ChatContext's doc is bound.
  const reviewBlock = page.getByTestId("agent-review-actions");
  await expect(reviewBlock).toBeVisible({ timeout: 15_000 });
  for (const label of ["Summarise Spec", "Security review", "Design review", "Architecture review"]) {
    await expect(reviewBlock.getByRole("button", { name: label })).toBeVisible();
  }

  // ── The Spec page carries neither the disclosure nor the button row (ac-3, dec-4).
  //    Its control bar holds the phase's one Copy prompt, and no review button sits
  //    anywhere on the page itself. ──
  const specPage = page.getByTestId("spec-page");
  await expect(specPage).toBeVisible();
  await expect(page.getByTestId("review-actions-toggle")).toHaveCount(0);
  await expect(page.getByTestId("review-action-row")).toHaveCount(0);
  await expect(page.getByTestId("review-handoff-line")).toHaveCount(0);
  await expect(page.getByTestId("spec-control-bar").getByTestId("copy-prompt")).toHaveCount(1);
  for (const label of ["Summarise Spec", "Security review", "Design review", "Architecture review"]) {
    await expect(specPage.getByRole("button", { name: label })).toHaveCount(0);
  }

  // ── Clicking one starts the review (ac-1) ──
  // The button sends the Scaffold's review prompt through the same bridge as typing:
  // it lands as the user's turn, and the agent answers it.
  await queueAgentTurn(page, [{ say: "Here is the summary." }]);
  await reviewBlock.getByRole("button", { name: "Summarise Spec" }).click();
  await expect(page.getByTestId("mindset-fake-user")).toHaveCount(1, { timeout: 10_000 });
  await expect(page.getByTestId("mindset-fake-user").first()).toContainText(/concise summary of this Spec/);
  await agentSaid(page, /Here is the summary\./).toBeVisible({ timeout: 10_000 });
});
