import { test, expect, tenantPath, emitAcEvents } from "./helpers/index.js";
import {
  seedOrgTenant,
  seedSpec,
  setDocStatus,
  seedOpenDecision,
} from "./helpers/retained.js";
import { openAgent } from "./helpers/mindset-fake.js";

const AC = (n: number) =>
  `mindset-prod/memex-building-itself/specs/spec-247/acs/ac-${n}`;
// The spec-page redesign decides nothing in place: a decision is answered through the
// copied prompt, by the coding agent. So answer-by-click, its survival across a reload
// and re-selecting an option (ac-1, ac-2, ac-3, ac-6, ac-7, ac-18, ac-22) went with the
// in-place answer. What is left to prove in the browser is the assistant's honest
// introduction (ac-11, ac-12), and that the open decision is read, not answered, here.
// (ac-9 was already retired by spec-645.)
const ACS = [11, 12].map(AC);

test.afterEach(async ({}, testInfo) => {
  await emitAcEvents(
    ACS,
    testInfo.status === "passed" ? "pass" : "fail",
    `packages/ui/e2e/journey-27-spec-247-decision-surfaces.spec.ts::${testInfo.title}`,
    testInfo.duration,
  );
});

// Journey 27 — spec-247, on the redesigned Spec page:
//
//   • The left panel introduces itself as the Spec assistant and discloses
//     its grounding without any interaction (ac-11, ac-12).
//   • The open decision reads as "Needs a decision" with its options as information,
//     and the page offers the hand-off to the agent, not an answer control.

test("the assistant discloses its grounding, and an open decision is read on the page, not answered there", async ({
  page,
  resources,
}) => {
  const slug = resources.slug("j27");
  const tenant = await seedOrgTenant({ slug });
  const seeded = await seedSpec({
    memexId: tenant.memexId,
    title: "Decision Surface Spec",
    purpose: "Exercise the one-obvious-place-to-answer surface.",
  });
  await setDocStatus({ memexId: tenant.memexId, docId: seeded.docId, status: "specify" });
  await seedOpenDecision({
    memexId: tenant.memexId,
    docId: seeded.docId,
    title: "Pick the cache layer",
    context: "Two options on the table.",
    options: [
      { label: "Redis", trade_offs: "Battle-tested; another box." },
      { label: "In-process LRU", trade_offs: "Zero-ops; per-instance only." },
    ],
  });

  await page.goto(
    tenantPath(tenant.namespaceSlug, tenant.memexSlug, `/specs/${seeded.handle}`)
  );

  // ── The assistant names itself and discloses grounding (ac-11 / ac-12) ──
  // spec-648: the Spec assistant arrives closed; open it, then its heading anchors the page.
  await openAgent(page);
  await expect(page.getByText("Spec assistant")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText("Private Agent")).toHaveCount(0);
  const grounding = page.getByTestId("chat-grounding-line");
  await expect(grounding).toBeVisible();
  await expect(grounding).toContainText(/Hasn't read your code/);
  // The way to a code-grounded agent moved out of the panel to the Spec page's bar
  // (the spec-page redesign; ac-12 is to be revised to match): "Connect your agent"
  // there, or "Agent connected" once one is.
  const bar = page.getByTestId("spec-control-bar");
  await expect(
    bar.getByRole("button", { name: /Connect your agent/ }).or(bar.getByText("Agent connected"))
  ).toBeVisible();

  // ── The open decision: read on the page, answered by the agent ──
  const card = page.locator("#dec-1");
  await expect(card).toContainText(/Pick the cache layer/, { timeout: 15_000 });
  await expect(card).toContainText("Needs a decision");
  await expect(card).toContainText("Redis");
  await expect(card).toContainText(/Zero-ops; per-instance only/);
  await expect(card.getByRole("radio")).toHaveCount(0);
  await expect(card.getByRole("button", { name: /^Resolve$/ })).toHaveCount(0);
  // The hand-off to the agent is offered beside Decisions.
  await expect(
    page.locator("#decisions").getByTestId("copy-prompt").first(),
  ).toBeVisible();
});
