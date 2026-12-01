import type { Page } from "@playwright/test";
import { test, expect, tenantPath, chooseSpecAction } from "./helpers/index.js";
import { seedOrgTenant, seedSpec, setDocStatus, type SeededOrgTenant } from "./helpers/retained.js";
import { installAcEmission } from "./helpers/emit-ac.js";

// spec-664 — the PR-gate journey (std-28) for "Draft is a deliberate flag, not where a
// Spec starts", and the fixes from the int review that ride the same Spec.
//
// Through the real router, REST routes, MCP endpoint and services:
//   1. a Spec a coding agent creates over MCP lands in Specify, with no Draft label;
//   2. a person marks it as draft from the Spec page's ⋯ menu: one Draft pill by the
//      title, and the Specs list's Draft tab lists it; Mark as ready from the pill takes
//      the label away and leaves the phase where it was;
//   3. a Spec in Build marked as draft stays in Build, on its page and on the board;
//   4. the Specs list orders by Priority (the board's order) or Most recent, remembered,
//      and a long list shows 10 rows then "Show N more";
//   5. Insights has its own sidebar item, the features with none say where they show
//      up, and /signup while signed in lands on the normal landing.
// Seeding is only the tenant and its Specs, through the env-gated test surface.

const SPEC = "mindset-prod/memex-building-itself/specs/spec-664";
const ac = (n: number) => `${SPEC}/acs/ac-${n}`;

const T1 = "a Spec created over MCP lands in Specify, unflagged";
const T2 = "mark as draft from the menu shows the pill and the Draft tab lists it; Mark as ready takes it away and leaves the phase";
const T3 = "a Build-phase Spec marked as draft stays in Build, on its page and the board";
const T4 = "the Specs list switches Priority / Most recent, remembered, and shows 10 then Show N more";
const T5 = "Insights has a sidebar item, hidden features say where they appear, and /signup lands home";

installAcEmission(test, import.meta.url, {
  [T1]: [ac(1), ac(7)],
  [T2]: [ac(2), ac(3), ac(9)],
  [T3]: [ac(2), ac(3), ac(11)],
  [T4]: [ac(12), ac(15), ac(16), ac(17)],
  [T5]: [ac(13), ac(14), ac(18), ac(19)],
});

const FIRST_OPEN_MS = 30_000;
const DEV_MCP_BEARER = "mxt_DEV_LOCAL_ONLY_NEVER_PRODUCTION";
// `/mcp` is served by the API server directly (the Vite proxy only carries /api/*).
const MCP_URL = (process.env.E2E_API_URL ?? `http://localhost:${process.env.E2E_SERVER_PORT ?? 8090}`) + "/mcp";

/** Call a real MCP tool over the wire, as a coding agent would. */
async function mcpToolCall(page: Page, name: string, args: Record<string, unknown>): Promise<{ isError: boolean; text: string }> {
  const res = await page.request.post(MCP_URL, {
    headers: {
      Authorization: `Bearer ${DEV_MCP_BEARER}`,
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    },
    data: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } },
  });
  expect(res.ok(), `MCP ${name} should respond (got ${res.status()})`).toBeTruthy();
  const text = await res.text();
  const dataLine = text.split("\n").find((l) => l.startsWith("data: "));
  expect(dataLine, `MCP ${name} returned no SSE data: ${text}`).toBeTruthy();
  const payload = JSON.parse(dataLine!.slice(6));
  return { isError: Boolean(payload.result?.isError), text: String(payload.result?.content?.[0]?.text ?? "") };
}

const currentPhase = (page: Page) =>
  page.getByTestId("spec-control-bar").getByRole("list", { name: "Phase" }).locator('li[aria-current="step"]');

async function openSpec(page: Page, tenant: SeededOrgTenant, handle: string): Promise<void> {
  await page.goto(tenantPath(tenant.namespaceSlug, tenant.memexSlug, `/specs/${handle}`));
  await expect(page.getByTestId("spec-page")).toBeVisible({ timeout: FIRST_OPEN_MS });
}

async function openList(page: Page, tenant: SeededOrgTenant, query = ""): Promise<void> {
  await page.goto(tenantPath(tenant.namespaceSlug, tenant.memexSlug, `/specs${query}`));
  await expect(page.getByTestId("spec-list")).toBeVisible({ timeout: FIRST_OPEN_MS });
}

const row = (page: Page, handle: string) => page.locator(`[data-testid="spec-row"][data-handle="${handle}"]`);

test(T1, async ({ page, resources }) => {
  const tenant = await seedOrgTenant({ slug: resources.slug("j133a") });
  const created = await mcpToolCall(page, "create_doc", {
    memex: `${tenant.namespaceSlug}/${tenant.memexSlug}`,
    title: "Created by a coding agent",
    purpose: "A Spec an agent wrote over MCP.",
  });
  expect(created.isError, created.text).toBeFalsy();
  const handle = /specs\/(spec-\d+)/.exec(created.text)?.[1];
  expect(handle, created.text).toBeTruthy();

  await openSpec(page, tenant, handle!);
  await expect(currentPhase(page)).toHaveText("Specify", { timeout: 15_000 });
  await expect(page.getByTestId("spec-draft-pill")).toHaveCount(0);

  await openList(page, tenant);
  await expect(row(page, handle!).getByTestId("spec-row-phase")).toHaveText(/specify/i);
  await expect(row(page, handle!).getByTestId("spec-row-draft")).toHaveCount(0);
  await expect(page.getByTestId("phase-tab-count-draft")).toHaveText("0");
});

test(T2, async ({ page, resources }) => {
  const tenant = await seedOrgTenant({ slug: resources.slug("j133b") });
  const spec = await seedSpec({ memexId: tenant.memexId, title: "Draft flag journey" });
  await seedSpec({ memexId: tenant.memexId, title: "Never a draft" });

  await openSpec(page, tenant, spec.handle);
  await expect(page.getByTestId("spec-draft-pill")).toHaveCount(0);
  await chooseSpecAction(page, "Mark as draft");

  // One quiet pill by the title, and the phase is still Specify.
  const pill = page.getByTestId("spec-draft-pill");
  await expect(pill).toHaveText("Draft", { timeout: 15_000 });
  await expect(page.getByTestId("sensitive-banner")).toHaveCount(0);
  await expect(currentPhase(page)).toHaveText("Specify");
  // Marked: the menu no longer offers it.
  await page.getByTestId("spec-byline").getByRole("button", { name: /^Actions for / }).click();
  await expect(page.getByRole("menuitem", { name: "Mark as draft" })).toHaveCount(0);
  await page.keyboard.press("Escape");

  // The list's Draft tab lists it — and only it.
  await openList(page, tenant);
  await expect(row(page, spec.handle).getByTestId("spec-row-draft")).toHaveText("Draft");
  await expect(page.getByTestId("phase-tab-count-draft")).toHaveText("1");
  await page.getByTestId("phase-tab-draft").click();
  await expect(page.getByTestId("spec-row")).toHaveCount(1);
  await expect(page.getByTestId("spec-row-title")).toHaveText("Draft flag journey");

  // Mark as ready from the pill: the label goes, the phase stays.
  await openSpec(page, tenant, spec.handle);
  await page.getByTestId("spec-draft-pill").click();
  await expect(page.getByTestId("spec-draft-popover")).toContainText("Its phase is unchanged");
  await page.getByTestId("spec-mark-ready").click();
  await expect(page.getByTestId("spec-draft-pill")).toHaveCount(0, { timeout: 15_000 });
  await expect(currentPhase(page)).toHaveText("Specify");
  await page.reload();
  await expect(page.getByTestId("spec-page")).toBeVisible({ timeout: FIRST_OPEN_MS });
  await expect(page.getByTestId("spec-draft-pill")).toHaveCount(0);

  await openList(page, tenant);
  await expect(page.getByTestId("phase-tab-count-draft")).toHaveText("0");
});

test(T3, async ({ page, resources }) => {
  const tenant = await seedOrgTenant({ slug: resources.slug("j133c") });
  const spec = await seedSpec({ memexId: tenant.memexId, title: "Drafted while building" });
  await setDocStatus({ memexId: tenant.memexId, docId: spec.docId, status: "build" });

  await openSpec(page, tenant, spec.handle);
  await expect(currentPhase(page)).toHaveText("Build", { timeout: 15_000 });
  await chooseSpecAction(page, "Mark as draft");
  await expect(page.getByTestId("spec-draft-pill")).toHaveText("Draft", { timeout: 15_000 });
  await expect(currentPhase(page)).toHaveText("Build");

  // On the board it sits in Build with the pill; there is no Draft column.
  await page.addInitScript(() => window.localStorage.setItem("memex:specs:view", "board"));
  await page.goto(tenantPath(tenant.namespaceSlug, tenant.memexSlug, "/specs"));
  await expect(page.getByTestId("kanban-board")).toBeVisible({ timeout: FIRST_OPEN_MS });
  await expect(page.getByTestId("kanban-column-draft")).toHaveCount(0);
  const card = page.getByTestId("kanban-column-build").getByTestId("spec-card").filter({ hasText: "Drafted while building" });
  await expect(card.getByTestId("spec-card-draft")).toHaveText("Draft");

  // The list's Draft tab lists it in its phase; the Build tab counts it too.
  await page.getByTestId("specs-view-list").click();
  await expect(page.getByTestId("phase-tab-count-draft")).toHaveText("1");
  await expect(page.getByTestId("phase-tab-count-build")).toHaveText("1");
  await page.getByTestId("phase-tab-draft").click();
  await expect(row(page, spec.handle).getByTestId("spec-row-phase")).toHaveText(/build/i);
});

test(T4, async ({ page, resources }) => {
  const tenant = await seedOrgTenant({ slug: resources.slug("j133d") });
  // Twelve Specs, created in order: each new Spec tops its column, so the board's
  // priority order is newest first. The oldest is then made the most recently active.
  const titles = Array.from({ length: 12 }, (_, i) => `Queue item ${String(i + 1).padStart(2, "0")}`);
  const seeded: Array<{ docId: string; handle: string }> = [];
  for (const title of titles) seeded.push(await seedSpec({ memexId: tenant.memexId, title }));
  await setDocStatus({ memexId: tenant.memexId, docId: seeded[0]!.docId, status: "build" });

  await openList(page, tenant);
  // Priority is the default; it is a visible switch.
  await expect(page.getByTestId("specs-sort-priority")).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("spec-row")).toHaveCount(10);
  await expect(page.getByTestId("spec-list-show-more")).toHaveText("Show 2 more");
  await expect(page.getByTestId("spec-row-title").first()).not.toHaveText("Queue item 01");

  // Most recent: the item that just moved phase leads.
  await page.getByTestId("specs-sort-recent").click();
  await expect(page.getByTestId("spec-row-title").first()).toHaveText("Queue item 01", { timeout: 10_000 });

  // Show the rest, then a tab change cuts back to the first 10.
  await page.getByTestId("spec-list-show-more").click();
  await expect(page.getByTestId("spec-row")).toHaveCount(12);
  await expect(page.getByTestId("spec-list-show-more")).toHaveCount(0);
  await page.getByTestId("phase-tab-specify").click();
  await expect(page.getByTestId("spec-row")).toHaveCount(10);
  await expect(page.getByTestId("spec-list-show-more")).toHaveText("Show 1 more");

  // Remembered for the next visit.
  await openList(page, tenant);
  await expect(page.getByTestId("specs-sort-recent")).toHaveAttribute("aria-pressed", "true");
});

test(T5, async ({ page, resources }) => {
  const tenant = await seedOrgTenant({ slug: resources.slug("j133e") });
  await seedSpec({ memexId: tenant.memexId, title: "Anything" });
  await openList(page, tenant);

  // Insights: its own sidebar item, after Standards; the Specs header no longer
  // repeats it as a Stats link.
  const nav = page.getByTestId("primary-nav");
  const insights = nav.getByRole("link", { name: "Insights" });
  await expect(insights).toBeVisible();
  const labels = (await nav.getByRole("link").allInnerTexts()).map((t) => t.trim());
  expect(labels.indexOf("Insights")).toBe(labels.indexOf("Standards") + 1);
  await expect(insights).toHaveAttribute("href", new RegExp(`/${tenant.namespaceSlug}/${tenant.memexSlug}/insights$`));
  await expect(page.getByTestId("specs-stats-link")).toHaveCount(0);

  // The features with no sidebar item say where they appear.
  await page.goto(tenantPath(tenant.namespaceSlug, tenant.memexSlug, "/settings?tab=features"));
  await expect(page.getByTestId("feature-row-drift-appears-in")).toHaveText("Shows as a tab in Inbox.", { timeout: FIRST_OPEN_MS });
  await expect(page.getByTestId("feature-row-issues-appears-in")).toHaveText("Shows as a tab in Inbox.");
  await expect(page.getByTestId("feature-row-qa-reports-appears-in")).toHaveText("Shows as a filter on Specs.");

  // Signed in, /signup lands on the normal landing — never "Namespace not found".
  await page.goto("/signup");
  await expect(page).not.toHaveURL(/\/signup$/, { timeout: FIRST_OPEN_MS });
  await expect(page.getByText(/namespace not found/i)).toHaveCount(0);
});
