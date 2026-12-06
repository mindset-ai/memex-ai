// Journey 123 — spec-648: agents on demand and one Inbox (std-28 PR-gate journey).
//
//   1. The sidebar has ONE Inbox item (no Drift, no Build Issues), badged with the
//      viewer's own open items: drift assigned to them + open issues on Specs assigned
//      to them. Items that are someone else's (or nobody's) do not count.
//   2. The Inbox opens on the Drift tab, Assigned to me; Everyone widens it; the Issues
//      tab does the same for issues.
//   3. The agent is closed on arrival, and the header's Ask button opens the active
//      tab's agent beside the list.
//   4. The old /drift and /issues addresses (bookmarks, emails, badges) open the
//      matching Inbox tab, keeping their query string.
//
// Seeding goes over the env-gated test surface only [per std-28]; the tenant is this
// test's own and every name is made up [std-31]; navigation is path-based [per std-2].

import {
  test,
  expect,
  tenantPath,
  installAcEmission,
  ensureUser,
  seedIssue,
  seedAssignee,
  DEV_EMAIL,
} from "./helpers/index.js";
import { seedOrgTenant, seedSpec, seedStandard, seedComment } from "./helpers/retained.js";
import { setCommentAssignee } from "./helpers/seed.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-648/acs/ac-${n}`;
const T_INBOX = "one Inbox item counts only my open items, and its tabs default to mine with an Everyone toggle";
const T_ASK = "the Inbox agent is closed on arrival and opens from the header's Ask button";
const T_REDIRECTS = "old /drift and /issues links open the matching Inbox tab";
const T_DISCUSS = "Discuss with Agent on a closed panel opens the drift agent and the agent receives the message";

installAcEmission(test, import.meta.url, {
  [T_INBOX]: [AC(3), AC(4), AC(6), AC(8), AC(9)],
  [T_ASK]: [AC(1), AC(2), AC(10)],
  [T_REDIRECTS]: [AC(5), AC(7)],
  [T_DISCUSS]: [AC(1), AC(2), AC(10)],
});

test.describe.configure({ timeout: 120_000 });

const OPEN_MS = 20_000;

interface Seeded {
  namespaceSlug: string;
  memexSlug: string;
  standardHandle: string;
}

/**
 * One drift item assigned to the viewer and one assigned to nobody; one open issue on
 * a Spec assigned to the viewer and one on a Spec nobody holds. The viewer's count is 2.
 */
async function seed(slug: string): Promise<Seeded> {
  const tenant = await seedOrgTenant({ slug });
  const devUserId = await ensureUser(DEV_EMAIL);

  const standard = await seedStandard({
    memexId: tenant.memexId,
    title: "Harbour logging standard",
    body: "Every request logs its tide window.",
  });
  const mine = await seedComment({
    memexId: tenant.memexId,
    target: "section",
    targetId: standard.sectionId,
    commentType: "drift",
    content: "The ferry handler logs nothing.",
  });
  await seedComment({
    memexId: tenant.memexId,
    target: "section",
    targetId: standard.sectionId,
    commentType: "drift",
    content: "The lighthouse job logs the wrong window.",
  });
  await setCommentAssignee({ memexId: tenant.memexId, commentId: mine.commentId, assigneeEmail: DEV_EMAIL });

  const myspec = await seedSpec({ memexId: tenant.memexId, title: "Tide table export" });
  await seedAssignee({ memexId: tenant.memexId, docId: myspec.docId, userId: devUserId });
  await seedIssue({ memexId: tenant.memexId, docId: myspec.docId, title: "Export drops the last row", type: "bug" });
  const theirs = await seedSpec({ memexId: tenant.memexId, title: "Buoy telemetry" });
  await seedIssue({ memexId: tenant.memexId, docId: theirs.docId, title: "Telemetry gaps at night", type: "bug" });

  return { namespaceSlug: tenant.namespaceSlug, memexSlug: tenant.memexSlug, standardHandle: standard.handle };
}

test(T_INBOX, async ({ page, resources }) => {
  const s = await seed(resources.slug("j123a"));

  // ── 1. One Inbox item, badged with only my items ──
  await page.goto(tenantPath(s.namespaceSlug, s.memexSlug, "/specs"));
  const nav = page.getByTestId("primary-nav");
  const inbox = nav.getByRole("link", { name: /^Inbox/ });
  await expect(inbox).toBeVisible({ timeout: OPEN_MS });
  await expect(nav.getByRole("link", { name: "Drift", exact: true })).toHaveCount(0);
  await expect(nav.getByRole("link", { name: /Build Issues/ })).toHaveCount(0);
  await expect(page.getByTestId("inbox-nav-badge")).toHaveText("2", { timeout: OPEN_MS });

  // ── 2. Drift tab, Assigned to me: only my drift item ──
  await inbox.click();
  await expect(page).toHaveURL(/\/inbox$/);
  await expect(page.getByRole("heading", { name: "Inbox", exact: true })).toBeVisible();
  await expect(page.getByTestId("inbox-tab-drift")).toHaveAttribute("aria-selected", "true");
  await expect(page.getByTestId("inbox-scope-me")).toHaveAttribute("aria-checked", "true");
  const driftRows = page.getByTestId("drift-inbox-row");
  await expect(driftRows).toHaveCount(1, { timeout: OPEN_MS });
  await expect(driftRows.first()).toContainText(s.standardHandle);

  // Everyone: both drift items.
  await page.getByTestId("inbox-scope-everyone").click();
  await expect(driftRows).toHaveCount(2, { timeout: OPEN_MS });

  // ── Issues tab, keeping the scope: both issues; back to mine: only mine ──
  await page.getByTestId("inbox-tab-issues").click();
  await expect(page.getByText("Telemetry gaps at night")).toBeVisible({ timeout: OPEN_MS });
  await expect(page.getByText("Export drops the last row")).toBeVisible();
  await page.getByTestId("inbox-scope-me").click();
  await expect(page.getByText("Export drops the last row")).toBeVisible({ timeout: OPEN_MS });
  await expect(page.getByText("Telemetry gaps at night")).toHaveCount(0);
});

test(T_ASK, async ({ page, resources }) => {
  const s = await seed(resources.slug("j123b"));

  await page.goto(tenantPath(s.namespaceSlug, s.memexSlug, "/inbox"));
  await expect(page.getByRole("heading", { name: "Inbox", exact: true })).toBeVisible({ timeout: OPEN_MS });
  const panel = page.getByTestId("inbox-assistant-panel");
  const ask = page.getByTestId("ask-agent-button");

  // Closed on arrival: the list has the page.
  await expect(page.getByTestId("drift-inbox-row")).toHaveCount(1, { timeout: OPEN_MS });
  await expect(panel).toHaveCount(0);
  await expect(page.locator("mindset-agent")).toHaveCount(0);

  // Ask opens the drift agent beside the list (std-38: the same shell, its own mode).
  await ask.click();
  await expect(panel).toBeVisible();
  await expect(panel.locator("mindset-agent")).toHaveAttribute("agent", "memex-drift", { timeout: OPEN_MS });

  // The Issues tab's agent is a different agent: closed until asked for.
  await page.getByTestId("inbox-tab-issues").click();
  await expect(panel).toHaveCount(0);
  await ask.click();
  await expect(panel.locator("mindset-agent")).toHaveAttribute("agent", "memex-issues", { timeout: OPEN_MS });

  // The panel's own control closes it.
  await page.getByTestId("chat-collapse").click();
  await expect(panel).toHaveCount(0);
  await expect(ask).toHaveAttribute("aria-pressed", "false");
});

test(T_REDIRECTS, async ({ page, resources }) => {
  const s = await seed(resources.slug("j123c"));

  // A per-Standard drift link: the Drift tab, filtered, on Everyone so the item shows.
  await page.goto(tenantPath(s.namespaceSlug, s.memexSlug, `/drift?doc=${s.standardHandle}`));
  await expect(page).toHaveURL(new RegExp(`/inbox\\?doc=${s.standardHandle}&tab=drift$`));
  await expect(page.getByTestId("inbox-tab-drift")).toHaveAttribute("aria-selected", "true", { timeout: OPEN_MS });
  await expect(page.getByTestId("drift-filter-chip")).toContainText(s.standardHandle);
  await expect(page.getByTestId("drift-inbox-row")).toHaveCount(2, { timeout: OPEN_MS });

  // An Issues link, scope and all.
  await page.goto(tenantPath(s.namespaceSlug, s.memexSlug, "/issues?scope=everyone"));
  await expect(page).toHaveURL(/\/inbox\?scope=everyone&tab=issues$/);
  await expect(page.getByTestId("inbox-tab-issues")).toHaveAttribute("aria-selected", "true", { timeout: OPEN_MS });
  await expect(page.getByText("Telemetry gaps at night")).toBeVisible({ timeout: OPEN_MS });
});

test(T_DISCUSS, async ({ page, resources }) => {
  const s = await seed(resources.slug("j123d"));

  await page.goto(tenantPath(s.namespaceSlug, s.memexSlug, "/inbox"));
  const row = page.getByTestId("drift-inbox-row").first();
  await expect(row).toBeVisible({ timeout: OPEN_MS });
  const panel = page.getByTestId("inbox-assistant-panel");
  await expect(panel).toHaveCount(0);

  // The row's Discuss is aimed at the agent: it opens the closed panel, and the message
  // it sends reaches the agent that mounts there (it is not lost to a panel nobody sees).
  await row.getByTestId("drift-discuss-button").click();
  await expect(panel.locator("mindset-agent")).toHaveAttribute("agent", "memex-drift", { timeout: OPEN_MS });
  await expect(panel.getByTestId("mindset-fake-user").first()).toContainText(/Help me resolve the drift report c-\d+ on /, {
    timeout: OPEN_MS,
  });
  await expect(page.getByTestId("ask-agent-button")).toHaveAttribute("aria-pressed", "true");
});
