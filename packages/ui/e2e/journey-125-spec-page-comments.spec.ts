import { test, expect, tenantPath, bareUrl, seedOpenDecision } from "./helpers/index.js";
import { seedComment, seedOrgTenant, seedSpec, setDocStatus } from "./helpers/retained.js";
import type { Page } from "@playwright/test";

// spec-page redesign — the PR-gate journey (std-28) for commenting on the new Spec page
// (packages/ui/src/spec-page/SpecBlocks.tsx, Margin.tsx).
//
// People comment on the Spec together; their threads sit in the margin beside what they
// are about. Through the real router and server:
//   * an item's Comment control opens a composer in its margin, and the posted comment
//     shows there as a `margin-comment` card, counted in Contents and the job panel;
//   * selecting a passage in a narrative section offers Comment, and the comment lands in
//     that section's margin quoting the passage;
//   * a thread resolved (by the coding agent: the page has no Resolve control by design)
//     folds to "Resolved · show" and opens again on demand; Contents counts it resolved.
//
// No AC tags yet: the redesign has no Memex Spec of its own to tag against.
const T1 = "an item's Comment control posts a comment into its margin";
const T2 = "selecting a passage in a section comments on that passage";
const T3 = "a resolved thread folds in the margin and opens again";

const PASSAGE = "The export has to reconcile against the ledger line by line before anyone signs it off.";

async function openSpec(page: Page, ns: string, mx: string, handle: string) {
  await page.addInitScript(() => {
    try {
      localStorage.setItem("memex:spec-page:job-collapsed", "0");
    } catch {
      /* storage blocked: the panel defaults to open */
    }
  });
  await page.goto(tenantPath(ns, mx, `/specs/${handle}`));
  await expect(page.getByTestId("spec-page")).toBeVisible({ timeout: 15_000 });
}

async function seedCommentable(page: Page, slug: string) {
  const tenant = await seedOrgTenant({ slug });
  const spec = await seedSpec({ memexId: tenant.memexId, title: "Commented Spec", purpose: PASSAGE });
  await setDocStatus({ memexId: tenant.memexId, docId: spec.docId, status: "specify" });
  const dec = await seedOpenDecision({
    memexId: tenant.memexId,
    docId: spec.docId,
    title: "Export granularity",
    options: [{ label: "Per invoice" }, { label: "Per line item" }],
  });
  await openSpec(page, tenant.namespaceSlug, tenant.memexSlug, spec.handle);
  return { tenant, spec, dec };
}

const contentsLink = (page: Page, label: string) =>
  page.getByRole("navigation", { name: "Contents" }).getByRole("link", { name: new RegExp(`^${label}\\b`) });

test(T1, async ({ page, resources }) => {
  const { dec } = await seedCommentable(page, resources.slug("j125c"));
  const handle = `dec-${dec.seq}`;
  await expect(contentsLink(page, "Comments")).toContainText("0/0");

  await page.locator(`#${handle}`).getByRole("button", { name: `Comment on ${handle}` }).click();
  const margin = page.getByRole("complementary", { name: `Comments on ${handle}` });
  const field = margin.getByRole("textbox", { name: `Comment on ${handle}` });
  await expect(field).toBeFocused();
  // Nothing to post until something is written.
  await expect(margin.getByRole("button", { name: "Comment", exact: true })).toBeDisabled();
  await field.fill("Finance will want per line, check with them first.");
  await margin.getByRole("button", { name: "Comment", exact: true }).click();

  const card = margin.getByTestId("margin-comment");
  await expect(card).toHaveCount(1, { timeout: 10_000 });
  await expect(card).toContainText("Finance will want per line, check with them first.");
  await expect(card).toContainText("Dev User");
  await expect(margin.getByRole("textbox")).toHaveCount(0);

  // The comment is counted, and waits on the person until the agent resolves it.
  await expect(contentsLink(page, "Comments")).toContainText("0/1");
  await expect(contentsLink(page, "Comments")).toHaveAttribute("href", /^#comment-/);
  await expect(page.locator("#your-job")).toContainText("1 open comment");

  // It survives a reload: it was saved, not just drawn.
  await page.reload();
  await expect(page.getByRole("complementary", { name: `Comments on ${handle}` }).getByTestId("margin-comment")).toContainText(
    "Finance will want per line",
    { timeout: 15_000 },
  );

  // Reply opens the composer again on the same item.
  await page.getByRole("complementary", { name: `Comments on ${handle}` }).getByRole("button", { name: "Reply" }).click();
  await expect(page.getByRole("textbox", { name: `Comment on ${handle}` })).toBeFocused();
});

test(T2, async ({ page, resources }) => {
  await seedCommentable(page, resources.slug("j125t"));
  const section = page.getByRole("article", { name: "Spec" }).locator('section[id^="s-"]').first();
  const title = (await section.getByRole("heading", { level: 2 }).textContent())!.trim();
  const quoted = "reconcile against the ledger";
  // The narrative starts below the job panel: go to it from Contents first.
  await contentsLink(page, title).click();
  await expect(section.locator(".spec-prose")).toBeInViewport();

  // Select the passage, as a reader dragging over it would.
  await section.locator(".spec-prose").evaluate((body, q) => {
    const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const at = n.textContent!.indexOf(q);
      if (at < 0) continue;
      const range = document.createRange();
      range.setStart(n, at);
      range.setEnd(n, at + q.length);
      const sel = window.getSelection()!;
      sel.removeAllRanges();
      sel.addRange(range);
      return;
    }
    throw new Error(`passage not found: ${q}`);
  }, quoted);
  await expect(page.getByTestId("selection-toolbar")).toBeVisible({ timeout: 5_000 });
  await page.getByTestId("selection-toolbar-comment").click();
  const composer = page.getByTestId("comment-composer");
  await expect(composer).toBeVisible();
  await page.getByTestId("comment-composer-text").fill("Which ledger: the GL or the sub-ledger?");
  await page.getByTestId("comment-composer-send").click();
  await expect(composer).toBeHidden({ timeout: 10_000 });
  await expect(page.getByRole("status").filter({ hasText: "Comment added" })).toBeVisible();

  const card = page.getByRole("complementary", { name: `Comments on ${title}` }).getByTestId("margin-comment");
  await expect(card).toHaveCount(1, { timeout: 10_000 });
  await expect(card).toContainText("Which ledger: the GL or the sub-ledger?");
  // The card quotes the passage it is about.
  await expect(card).toContainText(quoted);
  await expect(contentsLink(page, "Comments")).toContainText("0/1");
});

test(T3, async ({ page, resources }) => {
  const { tenant, dec } = await seedCommentable(page, resources.slug("j125x"));
  const handle = `dec-${dec.seq}`;
  const first = await seedComment({ memexId: tenant.memexId, target: "decision", targetId: dec.decisionId, authorName: "Casey Reviewer", content: "Per line, surely?" });
  await seedComment({ memexId: tenant.memexId, target: "decision", targetId: dec.decisionId, authorName: "Robin Analyst", content: "Agreed, per line." });

  const margin = page.getByRole("complementary", { name: `Comments on ${handle}` });
  await expect(margin.getByTestId("margin-comment")).toHaveCount(2, { timeout: 15_000 });
  await expect(contentsLink(page, "Comments")).toContainText("0/2");
  // The page itself offers no Resolve: that is the agent's job, from the copied prompt.
  await expect(margin.getByRole("button", { name: /resolve/i })).toHaveCount(0);

  // The coding agent resolves the first comment (the same REST route the app's client uses).
  const base = `${bareUrl("/").replace(/\/$/, "")}/api/${tenant.namespaceSlug}/${tenant.memexSlug}`;
  const res = await page.request.post(`${base}/comments/${first.commentId}/resolve`, { data: { resolution: "resolved" } });
  expect(res.ok(), await res.text()).toBe(true);

  // Live: the resolved comment folds to one line, the other stays open.
  const folded = margin.getByRole("button", { name: /Resolved · show/ });
  await expect(folded).toBeVisible({ timeout: 15_000 });
  await expect(margin.getByTestId("margin-comment")).toHaveCount(1);
  await expect(margin.getByTestId("margin-comment")).toContainText("Agreed, per line.");
  await expect(contentsLink(page, "Comments")).toContainText("1/2");

  // Show opens the resolved comment, marked Resolved; Hide folds it again.
  await folded.click();
  const opened = margin.locator(`#comment-${first.commentId}`);
  await expect(opened).toHaveAttribute("data-testid", "margin-comment");
  await expect(opened).toContainText("Per line, surely?");
  await expect(opened).toContainText("Resolved");
  await expect(opened.getByRole("button", { name: "Reply" })).toHaveCount(0);
  await opened.getByRole("button", { name: "Hide" }).click();
  await expect(margin.getByRole("button", { name: /Resolved · show/ })).toBeVisible();
});
