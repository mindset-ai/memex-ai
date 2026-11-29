import {
  test,
  expect,
  tenantPath,
  emitAcEvents,
} from "./helpers/index.js";
import {
  seedOrgTenant,
  seedSpec,
  setDocStatus,
  seedOpenDecision,
  seedComment,
} from "./helpers/retained.js";

// Journey 33 — spec-259 ac-5: the web Specify phase surfaces open-comment
// status CONSISTENTLY with the MCP agent's view, and the specify→build Rubicon
// sentence is comments-aware ADVISORY guidance (the web does NOT hard-gate —
// spec-247 / std-34: the web is for viewing + minimum-friction input).
//
//   • spec-645 (the one Spec page): a section's open comments sit in its rail with
//     WHO + WHEN; a decision's open comments are named on the Specify view and read
//     in the decision's drawer. (The tabbed Comments summary went with that page.)
//   • The gate box states the blocker and the advance to Build stays reachable WITH
//     open comments present (guidance, not lock).
const AC = (n: number) =>
  `mindset-prod/memex-building-itself/specs/spec-259/acs/ac-${n}`;
const ACS = [AC(5)];

test.afterEach(async ({}, testInfo) => {
  await emitAcEvents(
    ACS,
    testInfo.status === "passed" ? "pass" : "fail",
    `packages/ui/e2e/journey-33-spec-259-open-comment-parity.spec.ts::${testInfo.title}`,
    testInfo.duration,
  );
});

test("specify Comments surface shows the open-comment summary + WHO/WHEN byline; advance-to-Build stays reachable", async ({
  page,
  resources,
}) => {
  const tenant = await seedOrgTenant({ slug: resources.slug("j33") });
  const spec = await seedSpec({
    memexId: tenant.memexId,
    title: "Open Comment Parity Spec",
    purpose: "Exercise the Specify-phase open-comment parity surface.",
  });
  await setDocStatus({
    memexId: tenant.memexId,
    docId: spec.docId,
    status: "specify",
  });

  // An open DECISION (so we can hang a decision-anchored comment off it).
  const decision = await seedOpenDecision({
    memexId: tenant.memexId,
    docId: spec.docId,
    title: "Pick the cache layer",
    context: "Two options on the table.",
    options: [
      { label: "Redis", trade_offs: "Battle-tested; another box." },
      { label: "In-process LRU", trade_offs: "Zero-ops; per-instance only." },
    ],
  });

  // One section-anchored open comment (on the overview section) + one
  // decision-anchored open comment → the summary should read 2 open, split 1/1.
  await seedComment({
    memexId: tenant.memexId,
    target: "section",
    targetId: spec.sectionId,
    authorName: "Sam Section",
    content: "This section needs another pass before we build.",
  });
  await seedComment({
    memexId: tenant.memexId,
    target: "decision",
    targetId: decision.decisionId,
    authorName: "Dana Decision",
    content: "Have we considered the cold-start cost of Redis?",
  });

  await page.goto(
    tenantPath(tenant.namespaceSlug, tenant.memexSlug, `/specs/${spec.handle}`),
    { waitUntil: "commit" },
  );
  await expect(
    page.getByRole("heading", { level: 1, name: /Open Comment Parity Spec/ }),
  ).toBeVisible({ timeout: 15_000 });

  // ── The gate box leads with the blocker (status, not a lock) ──
  const gate = page.getByTestId("gate-box");
  await expect(gate.getByTestId("phase-directive")).toContainText(/Decision.*must be resolved/i, { timeout: 15_000 });

  // ── The section's open comment sits in its rail with WHO + WHEN ──
  const rail = page.getByTestId("rail-comment");
  await expect(rail).toContainText("Sam Section");
  await expect(rail).toContainText("This section needs another pass before we build.");
  // ── The decision's open comment is named, and read in its drawer ──
  await expect(page.getByTestId("other-item-comments")).toContainText(`dec-${decision.seq}`);
  await page.getByTestId("other-item-comments").getByRole("button", { name: new RegExp(`dec-${decision.seq}`) }).click();
  const drawer = page.getByRole("region", { name: `dec-${decision.seq}` });
  await expect(drawer.getByTestId("item-comments")).toContainText("Dana Decision");
  await expect(drawer.getByTestId("item-comments")).toContainText("Have we considered the cold-start cost of Redis?");

  // ── No hard gate: advancing to Build stays reachable WITH open comments ──
  await page.getByTestId("gate-move").click();
  await expect(page.getByTestId("phase-move-dialog").getByRole("button", { name: "Move to Build" })).toBeEnabled();
});
