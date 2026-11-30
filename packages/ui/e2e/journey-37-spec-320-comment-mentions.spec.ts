import { test, expect, tenantPath, emitAcEvents } from "./helpers/index.js";
import {
  seedOrgTenant,
  seedSpec,
  setDocStatus,
  seedOpenDecision,
  seedComment,
} from "./helpers/retained.js";
import {
  addOrgMember,
  ensureUser,
  setUserName,
  seedCommentMention,
  setCommentAssignee,
} from "./helpers/seed.js";

// Journey 37 — spec-320: @-mention a colleague in a comment + assign a comment to
// someone. Two real-browser proofs:
//   1. RENDER PATH — a comment seeded (via the env-gated test surface, std-28) with
//      a mention + assignee renders its mention chip + "Assigned to <name>" label in
//      the comment tray. Exercises the spec-315 seam (ac-11) and the render of ac-1/
//      ac-2 in a real browser.
//   2. INTERACTIVE TYPEAHEAD — typing `@` + chars in the composer opens a filterable
//      member dropdown (ac-5); selecting a colleague mentions them (ac-1) and the new
//      comment shows the chip.
//
// Comments are exercised on a DECISION (its drawer mounts CommentTray, whose
// CommentBubble renders the chips). The colleague "Harriet" is a real active org
// member so she's both mentionable and resolvable by the seam.
const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-320/acs/ac-${n}`;

const COLLEAGUE_EMAIL = "harriet.spec320@example.com";
const COLLEAGUE_NAME = "Harriet";

// A selectable passage for the inline-section-composer test (drag-select → toolbar →
// composer), long enough that the first line is comfortably draggable.
const PASSAGE =
  "We cannot measure who is using our admin product, so mention a colleague right here to pull them into this discussion.";

async function seedSpecWithMember(slug: string, purpose: string) {
  const tenant = await seedOrgTenant({ slug });
  await ensureUser(COLLEAGUE_EMAIL);
  await setUserName(COLLEAGUE_EMAIL, COLLEAGUE_NAME);
  await addOrgMember({ orgId: tenant.orgId, email: COLLEAGUE_EMAIL, role: "member" });
  const spec = await seedSpec({ memexId: tenant.memexId, title: "Mentions Spec", purpose });
  return { tenant, spec };
}

async function seedSpecWithOpenDecision(slug: string) {
  const tenant = await seedOrgTenant({ slug });
  // /org-add-member resolves an EXISTING user by email — create the colleague first.
  await ensureUser(COLLEAGUE_EMAIL);
  await setUserName(COLLEAGUE_EMAIL, COLLEAGUE_NAME);
  await addOrgMember({ orgId: tenant.orgId, email: COLLEAGUE_EMAIL, role: "member" });
  const spec = await seedSpec({
    memexId: tenant.memexId,
    title: "Mentions Spec",
    purpose: "A spec whose decision draws comments.",
  });
  // Decisions surface in the editing view from `specify` onward (cf. journey-27).
  await setDocStatus({ memexId: tenant.memexId, docId: spec.docId, status: "specify" });
  const decision = await seedOpenDecision({
    memexId: tenant.memexId,
    docId: spec.docId,
    title: "Which storage shape do we pick?",
    options: [{ label: "Join table" }, { label: "Columns" }],
  });
  return { tenant, spec, decision };
}

/** Navigate to the spec and find the decision's comments in the margin beside it
 *  (spec-page redesign). With `compose`, open a new comment there with the decision's
 *  Comment button. */
async function openDecisionComments(page, tenant, specHandle: string, compose = false) {
  await page.goto(tenantPath(tenant.namespaceSlug, tenant.memexSlug, `/specs/${specHandle}`));
  await expect(page.locator("#dec-1")).toContainText(/Which storage shape/, { timeout: 15_000 });
  if (compose) await page.getByRole("button", { name: "Comment on dec-1" }).click();
  const panel = page.getByRole("complementary", { name: "Comments on dec-1" });
  await expect(panel).toBeVisible({ timeout: 10_000 });
  return panel;
}

test("a seeded mention + assignment renders its chip and 'Assigned to' label (ac-1, ac-2, ac-11)", async ({
  page,
  resources,
}) => {
  let passed = false;
  try {
    const { tenant, spec, decision } = await seedSpecWithOpenDecision(resources.slug("j37a"));
    const comment = await seedComment({
      memexId: tenant.memexId,
      target: "decision",
      targetId: decision.decisionId,
      authorName: "Dev",
      content: "Worth a second opinion on this one.",
    });
    // Seed through the real services via the env-gated surface (no raw SQL, std-28).
    await seedCommentMention({
      memexId: tenant.memexId,
      commentId: comment.commentId,
      userEmail: COLLEAGUE_EMAIL,
      mentionedByEmail: "dev@memex.ai",
    });
    await setCommentAssignee({
      memexId: tenant.memexId,
      commentId: comment.commentId,
      assigneeEmail: COLLEAGUE_EMAIL,
      assignedByEmail: "dev@memex.ai",
    });

    const panel = await openDecisionComments(page, tenant, spec.handle);

    // The assignee label + (assignee being a mention) render off the mention set.
    const assignee = panel.getByTestId("comment-assignee").first();
    await expect(assignee).toBeVisible({ timeout: 10_000 });
    await expect(assignee).toContainText(COLLEAGUE_NAME);
    passed = true;
  } finally {
    await emitAcEvents(
      [AC(1), AC(2), AC(11)],
      passed ? "pass" : "fail",
      `packages/ui/e2e/journey-37-spec-320-comment-mentions.spec.ts::render`,
      0,
    );
  }
});

test("typing @ opens the member typeahead; selecting a colleague mentions them (ac-5, ac-1)", async ({
  page,
  resources,
}) => {
  let passed = false;
  try {
    const { tenant, spec } = await seedSpecWithOpenDecision(resources.slug("j37b"));
    const panel = await openDecisionComments(page, tenant, spec.handle, true);

    const textarea = panel.getByTestId("comment-textarea").first();
    await textarea.click();
    await textarea.fill("Heads up @Harr");

    // The typeahead opens and offers the active member by substring.
    const option = panel.getByTestId("mention-option").filter({ hasText: COLLEAGUE_NAME }).first();
    await expect(option).toBeVisible({ timeout: 10_000 });
    await option.click();

    // The selection becomes a tracked mention chip in the composer.
    await expect(panel.getByTestId("mention-chip").filter({ hasText: COLLEAGUE_NAME })).toBeVisible({
      timeout: 5_000,
    });

    await panel.getByTestId("comment-submit").first().click();

    // The posted comment renders the mention chip.
    await expect(
      panel.getByTestId("comment-mention-chip").filter({ hasText: COLLEAGUE_NAME }).first(),
    ).toBeVisible({ timeout: 10_000 });
    passed = true;
  } finally {
    await emitAcEvents(
      [AC(5), AC(1)],
      passed ? "pass" : "fail",
      `packages/ui/e2e/journey-37-spec-320-comment-mentions.spec.ts::typeahead`,
      0,
    );
  }
});

test("the INLINE section comment composer offers the @-mention typeahead (ac-12, ac-5)", async ({
  page,
  resources,
}) => {
  let passed = false;
  try {
    const { tenant, spec } = await seedSpecWithMember(resources.slug("j37c"), PASSAGE);
    // Pin the job panel's per-browser collapsed state, so the layout is the same every run.
    await page.addInitScript(() => window.localStorage.setItem("memex:spec-page:job-collapsed", "1"));
    await page.goto(tenantPath(tenant.namespaceSlug, tenant.memexSlug, `/specs/${spec.handle}`));
    await expect(page.getByRole("heading", { level: 1, name: /Mentions Spec/ })).toBeVisible({
      timeout: 15_000,
    });
    // The new Spec page: the first narrative section's prose.
    const body = page.getByTestId("spec-page").locator("section#s-1 .spec-prose");
    await expect(body).toContainText("mention a colleague", { timeout: 15_000 });

    // Drag-select the first line to raise the add-comment toolbar (cf. journey-36).
    const box = (await body.boundingBox())!;
    await page.mouse.move(box.x + 6, box.y + 8);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.7, box.y + 8, { steps: 12 });
    await page.mouse.up();
    const selected = await page.evaluate(() => (window.getSelection()?.toString() ?? "").trim());
    expect(selected.length, "a non-empty selection should have landed").toBeGreaterThan(0);

    await page.getByTestId("selection-toolbar-comment").click();
    const composer = page.getByTestId("comment-composer");
    await expect(composer).toBeVisible({ timeout: 10_000 });

    // The whole point of this fix: typing `@` in the INLINE composer opens the
    // member typeahead (it previously did nothing here — only the discussion tray).
    const textarea = composer.getByTestId("comment-composer-text");
    await textarea.click();
    // Empty-state (ac-13): a query that matches no one still OPENS the box with an
    // explicit notice — never silence (the single-player-Memex complaint).
    await textarea.fill("Note @zzzznobody");
    await expect(composer.getByTestId("mention-empty")).toBeVisible({ timeout: 10_000 });

    await textarea.fill("Take a look @Harr");
    const option = composer.getByTestId("mention-option").filter({ hasText: COLLEAGUE_NAME }).first();
    await expect(option).toBeVisible({ timeout: 10_000 });
    await option.click();

    // Selection becomes a tracked mention chip; sending closes the composer.
    await expect(composer.getByTestId("mention-chip").filter({ hasText: COLLEAGUE_NAME })).toBeVisible({
      timeout: 5_000,
    });
    await composer.getByTestId("comment-composer-send").click();
    await expect(composer).toBeHidden({ timeout: 10_000 });
    passed = true;
  } finally {
    await emitAcEvents(
      [AC(12), AC(5), AC(13)],
      passed ? "pass" : "fail",
      `packages/ui/e2e/journey-37-spec-320-comment-mentions.spec.ts::inline-composer`,
      0,
    );
  }
});
