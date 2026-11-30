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
//   • The Spec page redesign: every open comment sits in the margin beside what it is
//     about (a section's beside the section, a decision's beside the decision), each
//     with WHO + WHEN; the job panel counts the open decisions AND the open comments,
//     the same summary the agent reads.
//   • Nothing locks: the page has no phase controls, and the bar's phase prompt (the
//     hand-off to the coding agent) stays available WITH open comments present.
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

  // The job panel's steps carry the summary: keep it open.
  await page.addInitScript(() => window.localStorage.setItem("memex:spec-page:job-collapsed", "0"));
  await page.goto(
    tenantPath(tenant.namespaceSlug, tenant.memexSlug, `/specs/${spec.handle}`),
    { waitUntil: "commit" },
  );
  await expect(
    page.getByRole("heading", { level: 1, name: /Open Comment Parity Spec/ }),
  ).toBeVisible({ timeout: 15_000 });

  // ── The job panel leads with the blocker AND counts the open comments ──
  const job = page.locator("#your-job");
  await expect(job).toContainText("1 of 1 decision unresolved, 2 open comments", { timeout: 15_000 });

  // ── The section's open comment sits in its margin with WHO + WHEN ──
  const sectionMargin = page.locator("section#s-1").getByTestId("margin-comment");
  await expect(sectionMargin).toContainText("Sam Section");
  await expect(sectionMargin).toContainText("This section needs another pass before we build.");
  await expect(sectionMargin).toContainText(/Just now|\d{1,2}:\d{2}/);

  // ── The decision's open comment sits beside the decision ──
  const decMargin = page.getByRole("complementary", { name: `Comments on dec-${decision.seq}` }).getByTestId("margin-comment");
  await expect(decMargin).toContainText("Dana Decision");
  await expect(decMargin).toContainText("Have we considered the cold-start cost of Redis?");
  await expect(decMargin).toContainText(/Just now|\d{1,2}:\d{2}/);

  // ── No hard gate: the phase hand-off stays available WITH open comments ──
  await expect(
    page.getByTestId("spec-control-bar").getByTestId("copy-prompt"),
  ).toBeEnabled();
});
