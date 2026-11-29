// Journey 64 (spec-650, was spec-498's Brain): the Drift map [per std-28].
//
// Test 1 seeds a real Memex on the cold DB: the facet vocabulary plus a Spec owning a
// balloted, resolved decision (seedFacetScenario); two Standards joined by a clause
// mention; and two open drift comments on one of them, one assigned to the dev user and
// one linked to the decision. It then drives the page for real:
//   • the old /trails address lands on /drift-map, and the sidebar reads "Drift map",
//   • the page states its one question, and the drift list names the drifted Standard,
//     its count and who the drift is assigned to,
//   • a discipline drill-in says "k of N" and draws the decision, which opens on click,
//   • the drift node opens that Standard's drift in the Inbox.
// Test 2 serves a payload shaped like our largest Memex and proves the map never
// freezes the tab: no long task while it lays out and paints, nor at rest.
//
// Canvas nodes have no DOM, so positions come from the page's read-only e2e hook
// (window.__driftMapE2E). Hovering the canvas pauses the turn, so a position read
// after the pointer is over the canvas stays put for the click.

import { test, expect, tenantPath, installAcEmission, DEV_EMAIL } from "./helpers/index.js";
import {
  seedOrgTenant,
  seedStandard,
  seedClauses,
  seedComment,
  seedFacetScenario,
} from "./helpers/retained.js";
import { setCommentAssignee } from "./helpers/seed.js";
import type { Page } from "@playwright/test";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-650/acs/ac-${n}`;

const T_FLOW = "the Drift map answers its question and every node opens what it represents";
const T_FREEZE = "a large Memex's Drift map never freezes the tab";

installAcEmission(test, import.meta.url, {
  [T_FLOW]: [AC(1), AC(2), AC(5), AC(6), AC(7), AC(9)],
  [T_FREEZE]: [AC(3), AC(4), AC(11)],
});

type HookWindow = Window & {
  __driftMapE2E?: {
    nodePosition(handle: string): { x: number; y: number } | null;
    nodeKind(handle: string): string | null;
  };
};

async function waitForNode(page: Page, handle: string): Promise<void> {
  await page.waitForFunction(
    (h) => Boolean((window as HookWindow).__driftMapE2E?.nodePosition(h)),
    handle,
    { timeout: 20_000 },
  );
}

/** Park the pointer on the canvas (pausing the turn), then click the node. */
async function clickNode(page: Page, handle: string): Promise<void> {
  const box = await page.getByTestId("drift-map-canvas").boundingBox();
  if (!box) throw new Error("drift-map-canvas has no bounding box");
  await page.mouse.move(box.x + box.width / 2, box.y + box.height - 4);
  await waitForNode(page, handle);
  const pos = await page.evaluate((h) => (window as HookWindow).__driftMapE2E!.nodePosition(h), handle);
  if (!pos) throw new Error(`no screen position for ${handle}`);
  await page.mouse.click(pos.x, pos.y);
}

test(T_FLOW, async ({ page, resources }) => {
  const tenant = await seedOrgTenant({ slug: resources.slug("j64") });
  const scenario = await seedFacetScenario({ memexId: tenant.memexId, resolve: true });
  const decisionHandle = `dec-${scenario.decisionSeq}`;

  const clean = await seedStandard({ memexId: tenant.memexId, title: "Clean Standard", body: "Nothing wrong here." });
  const drifty = await seedStandard({ memexId: tenant.memexId, title: "Drifty Standard", body: "About to be contradicted." });
  await seedClauses({
    memexId: tenant.memexId,
    sectionId: clean.sectionId,
    clauses: [`Everything defers to ${drifty.handle} on this.`],
  });
  const assigned = await seedComment({
    memexId: tenant.memexId,
    target: "section",
    targetId: drifty.sectionId,
    commentType: "drift",
    content: "The code stopped honouring this clause.",
  });
  await setCommentAssignee({ memexId: tenant.memexId, commentId: assigned.commentId, assigneeEmail: DEV_EMAIL });
  await seedComment({
    memexId: tenant.memexId,
    target: "section",
    targetId: drifty.sectionId,
    commentType: "drift",
    driftDecisionId: scenario.decisionId,
    content: "The resolved decision contradicts this clause.",
  });

  // ── the old address and the new name (ac-5, ac-1) ───────────────────────────
  await page.goto(tenantPath(tenant.namespaceSlug, tenant.memexSlug, "/trails"));
  await expect(page).toHaveURL(new RegExp(`/${tenant.namespaceSlug}/${tenant.memexSlug}/drift-map$`), {
    timeout: 15_000,
  });
  const nav = page.getByTestId("primary-nav");
  await expect(nav.getByRole("link", { name: "Drift map", exact: true })).toBeVisible({ timeout: 15_000 });
  await expect(nav.getByRole("link", { name: "Trails", exact: true })).toHaveCount(0);

  // ── one question, answered (ac-2, ac-7) ─────────────────────────────────────
  await expect(page.getByTestId("drift-map-question")).toHaveText(
    "Where is this codebase drifting from its Standards?",
  );
  const row = page.getByTestId(`drift-map-row-${drifty.handle}`);
  await expect(row).toBeVisible({ timeout: 15_000 });
  await expect(row).toContainText("Drifty Standard");
  await expect(row).toContainText("2");
  // Assigned to the dev user, with the linked one still unassigned.
  const owner = page.getByTestId(`drift-map-owner-${drifty.handle}`);
  await expect(owner).toHaveText(/ · 1 unassigned$/);
  await expect(owner).not.toHaveText(/^Unassigned/);
  await expect(page.getByTestId(`drift-map-row-${clean.handle}`)).toHaveCount(0);

  await waitForNode(page, `drift:${drifty.handle}`);
  expect(await page.evaluate((h) => (window as HookWindow).__driftMapE2E!.nodeKind(h), `drift:${drifty.handle}`)).toBe(
    "drift",
  );

  // ── the discipline drill-in (ac-9) and a decision click (ac-6) ──────────────
  await page.getByTestId("drift-map-discipline-select").selectOption(scenario.facetKey);
  await expect(page.getByTestId("drift-map-drill-count")).toHaveText("1 of 1 decision, most recently resolved");
  await clickNode(page, `${scenario.specHandle}/${decisionHandle}`);
  await expect(page).toHaveURL(
    new RegExp(`/specs/${scenario.specHandle}/decisions/${decisionHandle}(\\?|#|$)`),
    { timeout: 10_000 },
  );

  // ── a drift click opens that Standard's drift in the Inbox (ac-6) ───────────
  await page.goto(tenantPath(tenant.namespaceSlug, tenant.memexSlug, "/drift-map"));
  await clickNode(page, `drift:${drifty.handle}`);
  await expect(page).toHaveURL(new RegExp(`/inbox\\?tab=drift&doc=${drifty.handle}$`), { timeout: 10_000 });
});

// The shape of our largest Memex after aggregation (spec-624 measured 16 disciplines and
// ~50 Standards; decisions are counted, not shipped).
function largeGraph() {
  const facets = Array.from({ length: 16 }, (_, i) => ({
    id: `f${i}`, key: `discipline-${i}`, name: `Discipline ${i}`, description: "", ord: i,
    standardCount: 6, decisionCount: 0, resolvedDecisionCount: 300 + i,
  }));
  const standards = Array.from({ length: 60 }, (_, i) => ({
    docId: `s${i}`, handle: `std-${i + 1}`, title: `Standard ${i + 1} about something specific`,
    clauseCount: 12, taggedClauseCount: 10, openDriftCount: i % 9 === 0 ? 2 : 0,
    driftAssignees: i % 18 === 0 ? ["Avery Example"] : [], unassignedDriftCount: i % 9 === 0 ? 1 : 0,
  }));
  const standardFacet = standards.flatMap((s, i) =>
    [0, 1, 2].map((k) => ({ standardDocId: s.docId, facetId: `f${(i + k * 3) % 16}`, clauseCount: 4 - k, evidence: [] })),
  );
  const mentions = standards.slice(1).map((s, i) => ({ sourceDocId: standards[i].docId, targetDocId: s.docId, count: 1, evidence: [] }));
  return {
    nodes: { facets, standards, specs: [], decisions: [] },
    edges: { specDecision: [], standardFacet, decisionFacet: [], mentions, semantic: [], drift: [] },
    meta: { decisionFilter: "none", truncated: false, counts: { facets: 16, standards: 60, specs: 360, decisions: 4655 } },
  };
}

test(T_FREEZE, async ({ page, resources }) => {
  const tenant = await seedOrgTenant({ slug: resources.slug("j64f") });

  // Long tasks are recorded from the first script on the page.
  await page.addInitScript(() => {
    const w = window as Window & { __longTasks?: Array<{ start: number; duration: number }> };
    w.__longTasks = [];
    try {
      new PerformanceObserver((list) => {
        for (const e of list.getEntries()) w.__longTasks!.push({ start: e.startTime, duration: e.duration });
      }).observe({ type: "longtask", buffered: true });
    } catch {
      /* longtask unsupported: the assertions below then see no entries */
    }
  });

  // Hold the payload until the page has booted, so the window we measure is exactly
  // "data arrives → map laid out and painted".
  let release!: () => void;
  const released = new Promise<void>((r) => (release = r));
  let requestedSemantic: string | null = "unset";
  let requestedDecisions: string | null = "unset";
  await page.route("**/analytics/knowledge-graph?*", async (route) => {
    const url = new URL(route.request().url());
    requestedSemantic = url.searchParams.get("semantic");
    requestedDecisions = url.searchParams.get("decisions");
    await released;
    await route.fulfill({ json: largeGraph() });
  });

  await page.goto(tenantPath(tenant.namespaceSlug, tenant.memexSlug, "/drift-map"));
  await expect(page.getByTestId("drift-map-loading")).toBeVisible({ timeout: 20_000 });
  // ac-4: the Drift map is reached from the sidebar; the Memex opens elsewhere (journey-10).
  await expect(page.getByTestId("primary-nav").getByRole("link", { name: "Drift map", exact: true })).toBeVisible();

  const t0 = await page.evaluate(() => performance.now());
  release();
  await waitForNode(page, "std-60");
  const tReady = await page.evaluate(() => performance.now());

  // The aggregate was asked for: ~80 nodes, never thousands.
  expect(requestedDecisions).toBe("none");
  expect(requestedSemantic).toBe("false");
  await expect(page.getByTestId("drift-map-list")).toContainText("open drift on 7 Standards");

  // At rest: the pointer is away, the map turns, and nothing blocks the thread.
  await page.mouse.move(0, 0);
  await page.waitForTimeout(3_000);
  const tasks = await page.evaluate(
    () => (window as Window & { __longTasks?: Array<{ start: number; duration: number }> }).__longTasks ?? [],
  );
  const layout = tasks.filter((t) => t.start >= t0 && t.start <= tReady);
  const atRest = tasks.filter((t) => t.start > tReady);
  // spec-624's baseline was one 7,056 ms task, then ~6 fps forever. Bounds are for CI.
  expect(Math.max(0, ...layout.map((t) => t.duration))).toBeLessThan(300);
  expect(atRest.filter((t) => t.duration > 100)).toEqual([]);

  // The sidebar stays usable throughout: leaving works at once.
  await page.getByTestId("primary-nav").getByRole("link", { name: "Specs", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/${tenant.namespaceSlug}/${tenant.memexSlug}/specs$`), { timeout: 5_000 });
});
