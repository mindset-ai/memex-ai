import { test, expect, tenantPath, emitAcEvents } from "./helpers/index.js";
import { seedAc } from "./helpers/seed.js";
import {
  seedAcProposal,
  seedClauses,
  seedComment,
  seedOpenDecision,
  seedOrgTenant,
  seedSpec,
  seedStandard,
  setDocStatus,
} from "./helpers/retained.js";
import { copyCard, copyPromptLine, lineRe, objectPattern } from "./helpers/copy-prompt.js";

// Journey 137 — spec-669 (std-28): the Standards page, understand first.
//
// One person's pass through the page against a real server and database:
//
//   ac-2 — Standards are grouped by discipline: picking a discipline shows only its
//          Standards, and the disciplines with no Standard are named.
//   ac-4 — what is waiting on the Standards is one quiet line below the search, and a
//          Standard's badge reaches the Inbox's Drift tab in one click.
//   ac-3 — a Standard is shown by its short name and one plain sentence once it has
//          them (written here through the web edit control on the Standard's own
//          page), and by its title while it has neither.
//   ac-1 — describing some work shows the Standards the coding agent would be given,
//          with the part of the rule that matched (dec-9).
//   ac-5 — from the results the exact-text search is one click away, and changing a
//          Standard is a hand-off to the coding agent from the Standard's own page.
//
// Then the drift that waits on a Standard (dec-8), through the same person's eyes:
//
//   ac-24 — the Standards page, the Standard's own page and the Inbox say the same
//           count in the same words, and each badge opens the Inbox filtered to it.
//   ac-20 — with nothing assigned to them, the Inbox opens on everyone's drift, each
//           view shows its count, and the sidebar still says something is waiting.
//   ac-21 — each item is one line (kind, what it concerns, a plain reason) whose detail
//           opens with a chevron; a link to one item opens it.
//   ac-22 — a prompt can be copied for one item and for everything the tab shows.
//   ac-23 — no Accept, Reject or other deciding control; Discuss stays.
//   ac-30 — the info button beside a page title says what the page is for.
//
// And the owner's calls of 2026-12-05 on the Standards page:
//
//   ac-31 — search is one ranked list in the agent's order, headed by how many Standards
//           the agent would be given (dec-9).
//   ac-11 — each result names the chosen disciplines it governs as chips, with no "why
//           it applies" line.
//   ac-13 — a word is highlighted where it shares a query word's stem.
//   ac-32 — "unattributed" is on the Standard's own page, not on its card (dec-7).
//   ac-33 — an "All Standards" link beside the browse heading lists every Standard once.
//   ac-25 — the info button sits beside the page title.
//
// And the owner's call of 2026-12-06 (dec-9, option C): the search previews what the
// coding agent is told.
//
//   ac-12 — a Standard given in full shows its sections with their clause refs.
//   ac-35 — the disciplines are suggested from the words; turning one on reruns the lookup.
//   ac-36 — the exact readout the agent receives can be shown and copied.
//
// The search words below all appear in the seeded clause, so the journey holds whether
// or not the environment has an embedding provider: with none, search is by text.

const SPEC = "mindset-prod/memex-building-itself/specs/spec-669";
const AC = (n: number) => `${SPEC}/acs/ac-${n}`;

const TITLE =
  "a person browses Standards by discipline, sees what is waiting, reads them in plain language, and finds the rule that applies to their work";
const ACS = [
  AC(1), AC(2), AC(3), AC(4), AC(5), AC(11), AC(13), AC(20), AC(21), AC(22), AC(23), AC(24), AC(25),
  AC(30), AC(31), AC(32), AC(33), AC(12), AC(35), AC(36),
];

test.afterEach(async ({}, testInfo) => {
  if (testInfo.status === "skipped" || testInfo.title !== TITLE) return;
  await emitAcEvents(
    ACS,
    testInfo.status === "passed" ? "pass" : "fail",
    `packages/ui/e2e/journey-137-spec-669-standards-page.spec.ts::${testInfo.title}`,
    testInfo.duration,
  );
});

test(TITLE, async ({ page, resources }) => {
  // A fresh org Memex owned by the signed-in dev user: it starts with no Standards,
  // so the page holds exactly what is seeded here.
  const tenant = await seedOrgTenant({
    slug: resources.slug("spec669-standards"),
    ownerEmail: "dev@memex.ai",
    memexSlug: "rules",
  });
  const { memexId } = tenant;
  const ns = tenant.namespaceSlug;
  const mx = tenant.memexSlug;
  // spec-697: the hand-offs below copy one line, read back from the clipboard.
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  const FORMAL_TITLE = "Unauthorized resource access returns 404, not 403";
  const CLAUSE = "A delete endpoint returns 404 to a caller who cannot see the row.";

  const hidden = await seedStandard({ memexId, title: FORMAL_TITLE });
  await seedClauses({ memexId, sectionId: hidden.sectionId, clauses: [CLAUSE], facets: ["security", "api-design"] });

  const keyboard = await seedStandard({ memexId, title: "Every screen works with a keyboard alone" });
  await seedClauses({
    memexId,
    sectionId: keyboard.sectionId,
    clauses: ["Every control can be reached and used without a pointer."],
    facets: ["accessibility"],
  });
  await seedComment({
    memexId,
    target: "section",
    targetId: keyboard.sectionId,
    commentType: "drift",
    content: "The new settings dialog traps focus.",
  });
  await seedComment({
    memexId,
    target: "section",
    targetId: keyboard.sectionId,
    commentType: "plan_revision",
    content: "Also require a visible skip link on every page.",
  });

  // A criterion change on a Spec, waiting in the same Inbox.
  const spec = await seedSpec({ memexId, title: "The exporter reconciles to the ledger" });
  const ac = await seedAc({ memexId, docId: spec.docId, kind: "implementation", statement: "The exporter writes one row per invoice." });
  const cause = await seedOpenDecision({
    memexId,
    docId: spec.docId,
    title: "Billing moved to line-item granularity",
    options: [{ label: "Per line item" }, { label: "Keep per invoice" }],
  });
  const criterionChange = await seedAcProposal({
    memexId,
    acId: ac.acId,
    decisionId: cause.decisionId,
    proposedStatement: "The exporter writes one row per invoice LINE ITEM.",
  });
  await setDocStatus({ memexId, docId: spec.docId, status: "build" });

  const unsorted = await seedStandard({ memexId, title: "Nobody has sorted this rule yet" });

  const standardsUrl = tenantPath(tenant.namespaceSlug, tenant.memexSlug, "/standards");
  await page.goto(standardsUrl);

  // ── ac-2: browse by discipline ─────────────────────────────────────────────
  const tiles = page.getByTestId("discipline-tile");
  await expect(tiles.first()).toBeVisible({ timeout: 15_000 });
  const cards = page.getByTestId("standard-card");
  const tile = (name: RegExp) => tiles.filter({ hasText: name });
  const back = page.getByTestId("standards-discipline-back");
  // Picking a discipline opens it in place of the tiles; the back link returns to them.
  // The back link animates out, so wait for it to go before reading the page again.
  const goBack = async () => {
    await back.click();
    await expect(back).toHaveCount(0);
  };
  const open = async (name: RegExp) => {
    if (await back.isVisible()) await goBack();
    await tile(name).getByRole("link").click();
    await expect(page).toHaveURL(/[?&]discipline=/);
  };
  // Landing shows the tiles and no Standards until a discipline is picked.
  await expect(cards).toHaveCount(0);

  // ac-30: the eye beside the title says what Standards are.
  await page.getByTestId("info-button-standards").click();
  await expect(page.getByRole("note")).toContainText("The rules this codebase follows");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("note")).toHaveCount(0);

  // Every Standard once, from the link beside the browse heading.
  await page.getByTestId("standards-all-link").click();
  await expect(page).toHaveURL(/[?&]discipline=all/);
  await expect(page.getByTestId("selected-discipline-name")).toHaveText("All Standards");
  await expect(cards).toHaveCount(3);
  // "unattributed" is said on a Standard's own page, not on its card.
  await expect(page.getByTestId("standard-unattributed")).toHaveCount(0);
  await goBack();

  await open(/accessibility/i);
  await expect(page.getByTestId("selected-discipline-name")).toHaveText(/accessibility/i);
  await expect(cards).toHaveCount(1);
  await expect(cards.first()).toContainText(keyboard.handle);

  await open(/security/i);
  await expect(cards).toHaveCount(1);
  await expect(cards.first()).toContainText(hidden.handle);
  // The same Standard sits under its other discipline too.
  await open(/api design/i);
  await expect(cards.first()).toContainText(hidden.handle);

  // A Standard with no discipline is not lost: it has the last tile.
  await open(/no discipline yet/i);
  await expect(cards).toHaveCount(1);
  await expect(cards.first()).toContainText(unsorted.handle);

  // Disciplines nobody has written a rule for are named, back on the tiles.
  await goBack();
  await expect(page).not.toHaveURL(/discipline=/);
  await expect(page.getByTestId("standards-uncovered")).toContainText("No rules yet for");

  // ── ac-4: what is waiting ──────────────────────────────────────────────────
  const waiting = page.getByTestId("standards-waiting-line");
  await expect(waiting).toHaveText("1 Standard needs a decision: 1 drift report, 1 rule change");
  // Below the search, not above it.
  const searchBox = await page.getByTestId("standards-search").boundingBox();
  const waitingBox = await waiting.boundingBox();
  expect(waitingBox!.y).toBeGreaterThan(searchBox!.y);
  // The square says it with a name, not only a colour.
  await expect(
    tile(/accessibility/i).getByRole("img", { name: /drift or a rule change waiting/ }),
  ).toHaveCount(1);
  await expect(tile(/security/i).getByRole("img", { name: /holding/ })).toHaveCount(1);

  await open(/accessibility/i);
  await expect(cards.first().getByTestId("standard-waiting-badge")).toHaveText("1 drift · 1 rule change");
  // ac-24: the Standard's own page says the same, and both open the Inbox filtered to it.
  await cards.first().click();
  const pageBadge = page.getByTestId("standard-total-drift-count");
  await expect(pageBadge).toHaveText("1 drift · 1 rule change");
  await expect(page.getByTestId("standard-unattributed")).toBeVisible();
  await pageBadge.click();
  await expect(page).toHaveURL(new RegExp(`/inbox\\?tab=drift&doc=${keyboard.handle}`));

  // ── dec-8: the Inbox's Drift tab ───────────────────────────────────────────
  // ac-20: nothing is assigned to this person, so the view is everyone's, with counts,
  // and the sidebar badge still says something waits (in its quieter style).
  await expect(page.getByTestId("inbox-scope-everyone")).toHaveAttribute("aria-checked", "true");
  await expect(page.getByTestId("inbox-scope-everyone-count")).toHaveText("3");
  await expect(page.getByTestId("inbox-scope-me-count")).toHaveText("0");
  await expect(page.getByTestId("inbox-nav-badge")).toHaveAttribute("data-quiet", "true");
  await expect(page.getByTestId("inbox-nav-badge")).toHaveText("3");

  // ac-21: the filtered tab holds this Standard's two items, each one line, closed.
  const rows = page.getByTestId("drift-inbox-row");
  await expect(rows).toHaveCount(2);
  const reportRow = page.locator('[data-testid="drift-inbox-row"][data-kind="drift"]');
  await expect(reportRow.getByTestId("drift-kind")).toHaveText(/drift report/i);
  await expect(reportRow.getByTestId("drift-target")).toContainText(keyboard.handle);
  await expect(reportRow.getByTestId("drift-reason")).toHaveText("The new settings dialog traps focus.");
  await expect(reportRow).toHaveAttribute("data-expanded", "false");
  await reportRow.getByTestId("drift-row-chevron").click();
  await expect(reportRow).toHaveAttribute("data-expanded", "true");
  await expect(reportRow.getByTestId("drift-row-detail")).toBeVisible();

  // ac-23: nothing here decides; Discuss stays beside the copy-prompt button.
  await expect(page.getByRole("button", { name: /^(accept|reject|resolve|apply)$/i })).toHaveCount(0);
  await expect(reportRow.getByTestId("drift-discuss-button")).toBeVisible();

  // ac-22: one item's prompt names it by its Standard and comment handle (spec-697: one
  // line; the options are Memex's to serve the agent).
  const keyboardObj = { re: objectPattern(keyboard.handle, ns, mx, `standards/${keyboard.handle}`) };
  const itemLine = await copyPromptLine(
    page,
    reportRow.getByTestId("drift-copy-prompt").getByRole("button", { name: "Ask your agent to resolve this", exact: true }),
  );
  expect(itemLine).toMatch(lineRe("Help me resolve the drift flagged on ", keyboardObj, { re: " \\(c-\\d+\\)" }));
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(copyCard(page)).toHaveCount(0);
  // The whole filtered queue: the Memex by its ref (the queue has no handle), on this Standard.
  const allLine = await copyPromptLine(
    page,
    page.getByTestId("drift-work-through-all").getByRole("button", { name: "Work through all the drift", exact: true }),
  );
  expect(allLine).toBe(`Walk me through the open drift in ${ns}/${mx} on ${keyboard.handle}`);
  await page.keyboard.press("Escape");
  await expect(copyCard(page)).toHaveCount(0);

  // ac-21: a link to one item opens that item, here the criterion change on the Spec.
  await page.goto(
    tenantPath(tenant.namespaceSlug, tenant.memexSlug, `/inbox?tab=drift&drift=${criterionChange.commentId}`),
  );
  const changeRow = page.locator(`[data-testid="drift-inbox-row"][data-comment-id="${criterionChange.commentId}"]`);
  await expect(changeRow).toHaveAttribute("data-expanded", "true", { timeout: 15_000 });
  await expect(changeRow.getByTestId("drift-kind")).toHaveText(/criterion change/i);
  await expect(changeRow.getByTestId("drift-target")).toContainText(spec.handle);
  await expect(changeRow.getByRole("button", { name: /^(accept|reject)$/i })).toHaveCount(0);

  // ── ac-3: plain language ───────────────────────────────────────────────────
  // With no short name the card is headed by the Standard's title.
  await page.goto(standardsUrl);
  await open(/security/i);
  await expect(cards.first().getByTestId("standard-card-name")).toHaveText(FORMAL_TITLE);
  await expect(cards.first().getByTestId("standard-card-summary")).toHaveCount(0);

  // A person writes them on the Standard's own page.
  await cards.first().click();
  await page.getByTestId("standard-plain-terms-edit").click();
  await page.getByLabel("Short name").fill("Hide what you may not see");
  await page.getByLabel("In plain language").fill("A caller with no access is told the thing does not exist.");
  await page.getByRole("button", { name: "Save" }).click();
  // The page opens with the sentence; the short name heads the card (checked below).
  await expect(page.getByTestId("standard-plain-terms")).toContainText("A caller with no access is told the thing does not exist.");
  // Changing the rule itself is a hand-off to the coding agent, from this page.
  const evolveLine = await copyPromptLine(
    page,
    page.getByTestId("standard-evolve-handoff").getByRole("button", { name: "Change this Standard", exact: true }),
  );
  expect(evolveLine).toMatch(lineRe("I want to change ", { re: objectPattern(hidden.handle, ns, mx, `standards/${hidden.handle}`) }));
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(copyCard(page)).toHaveCount(0);

  await page.goto(standardsUrl);
  await open(/security/i);
  await expect(cards.first().getByTestId("standard-card-name")).toHaveText("Hide what you may not see");
  await expect(cards.first().getByTestId("standard-card-summary")).toHaveText(
    "A caller with no access is told the thing does not exist.",
  );
  await expect(cards.first()).not.toContainText(FORMAL_TITLE);

  // ── ac-1: what will my agent be told? ──────────────────────────────────────
  await expect(page.getByRole("heading", { name: "What will my agent be told?" })).toBeVisible();
  // Stems meet: "deleting endpoints" lights the clause's "delete endpoint".
  await page.getByTestId("standards-search").fill("deleting endpoints");
  await page.getByTestId("standards-search-submit").click();
  const results = page.getByTestId("standards-search-results");
  await expect(results).toBeVisible({ timeout: 15_000 });
  await expect(page).toHaveURL(/[?&]q=deleting/);
  const result = page.getByTestId("search-result").filter({ hasText: hidden.handle });
  await expect(result).toHaveCount(1);
  await expect(result).toContainText("Hide what you may not see");
  // ac-12: given in full, with the section and the clause ref the agent cites.
  await expect(result).toContainText("In full");
  await expect(result).toContainText(CLAUSE);
  await expect(result).toContainText(/cl-\d+/);
  // The query's words are marked in the quote by stem, and only text in the clause.
  await expect(result.locator("mark")).toHaveText(["delete", "endpoint"]);
  // One ranked list in the agent's order, headed by what it would be given.
  await expect(page.getByTestId("standards-search-headline")).toHaveText(/^Your agent would be given \d+ Standards?$/);
  await expect(page.getByText(/worth a look/i)).toHaveCount(0);
  await expect(result.getByTestId("search-result-discipline").first()).toHaveText(/security/i);
  await expect(result.getByTestId("search-result-why")).toHaveCount(0);
  // The browse sections give way to the results.
  await expect(tiles).toHaveCount(0);

  // ── ac-35: the disciplines are suggested from the words, and any can be turned on ──
  const toggles = page.getByTestId("search-discipline-toggle");
  await expect(toggles.filter({ hasText: /^security$/i })).toHaveAttribute("aria-pressed", "true");
  const accessibility = toggles.filter({ hasText: /^accessibility$/i });
  await expect(accessibility).toHaveAttribute("aria-pressed", "false");
  await expect(results.filter({ hasText: keyboard.handle })).toHaveCount(0);
  await accessibility.click();
  await expect(page).toHaveURL(/[?&]facets=[^&]*accessibility/);
  await expect(page.getByTestId("search-discipline-toggle").filter({ hasText: /^accessibility$/i })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  // The lookup reran with the choice: the keyboard rule now comes back too.
  await expect(page.getByTestId("standards-search-results")).toContainText(keyboard.handle);

  // ── ac-36: exactly what the agent sees ─────────────────────────────────────
  await page.getByRole("button", { name: "Copy exactly what your agent sees" }).click();
  const readout = page.getByTestId("search-readout");
  await expect(readout).toBeVisible();
  await expect(readout).toContainText(`▸ ${hidden.handle} —`);
  await expect(readout).toContainText(CLAUSE);

  // ── ac-5: search the exact wording instead ─────────────────────────────────
  await page.getByTestId("standards-search").fill("delete endpoint");
  await page.getByTestId("standards-search-submit").click();
  await expect(page).toHaveURL(/[?&]q=delete/);
  await page.getByTestId("standards-search-exact").click();
  await expect(page).toHaveURL(/exact=1/);
  await expect(page.getByTestId("standards-search-headline")).toHaveText(/1 Standard uses the words/);
  await expect(page.getByTestId("search-result")).toContainText(CLAUSE);

  // And back to browsing.
  await page.getByTestId("standards-search-back").click();
  await expect(tiles.first()).toBeVisible();
  // The browser's own Back works across a discipline view too.
  await open(/security/i);
  await page.goBack();
  await expect(tiles.first()).toBeVisible();
});
