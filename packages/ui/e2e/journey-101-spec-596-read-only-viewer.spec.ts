// Journey 101 — spec-596 t-5 (ac-6): a read-only viewer sees no write affordance,
// and browsing a public Memex as that viewer produces no 403 response.
//
// dev@memex.ai is a NON-member of a seeded public + featured Memex (the per-test
// fixture clears dev's org memberships), i.e. the read-only viewer of spec-500's
// "Explore" entry. The server already refuses every write from this caller
// (spec-596 t-1); this journey pins the UI half — no control that would only earn
// a 403 is rendered — and that ordinary browsing never trips the write gate (a
// read-semantics POST missing its opt-out would show up here as a 403).
//
// Pages covered (the default design): Specs board, /specs?new=1, the Spec page's
// tag picker + "Decisions & ACs" (AC accept toggle, test-event delete) + "Agent
// Tasks & Issues" (execution-plan modal — a task WITH a plan is seeded so the
// plan-readiness POST actually fires, PR #873 review L-3), Issues, Manage tags,
// Archive, Skills, and the opt-in new-design Spec map (tag picker, Build lens
// task → plan modal, whose PlanBadge fires its own readiness POST).

import type { Response } from "@playwright/test";
import {
  test,
  expect,
  tenantPath,
  ensureUser,
  seedOrg,
  setMemexVisibility,
  setFeaturedDemo,
  seedAc,
  seedIssue,
  seedTestEvent,
  emitAcEvents,
} from "./helpers/index.js";
import { seedSpec, setDocStatus, seedTags, seedArchive, seedExecutionPlan } from "./helpers/retained.js";

const ACS = ["mindset-prod/memex-building-itself/specs/spec-596/acs/ac-6"];

test.afterEach(async ({}, testInfo) => {
  if (testInfo.status === "skipped") return;
  await emitAcEvents(
    ACS,
    testInfo.status === "passed" ? "pass" : "fail",
    `packages/ui/e2e/journey-101-spec-596-read-only-viewer.spec.ts::${testInfo.title}`,
    testInfo.duration,
  );
});

// Every control that would fire a write, by test id. None may render for a reader.
const WRITE_TEST_IDS = [
  "column-tail",
  "tag-chip-remove",
  "tag-picker-add",
  "ac-accept-button",
  "ac-unaccept-button",
  "delete-test-events-button",
  "plan-approve",
  "plan-request-changes",
  "issue-convert-spec",
  "manage-tags-new",
  "tag-rename",
  "tag-delete",
  "new-skill-button",
  "skills-empty-cta",
];

// The Explore welcome ("This read-only Memex is set up for you") overlays the page
// after every full load (its dismissal is in-memory only, spec-508) and mounts a
// beat after the content; wait briefly for it and dismiss it so it can't block a click.
async function dismissExploreWelcome(page: import("@playwright/test").Page) {
  const start = page.getByRole("button", { name: "Start exploring" });
  try {
    await start.waitFor({ state: "visible", timeout: 5_000 });
    await start.click();
    await start.waitFor({ state: "hidden", timeout: 5_000 });
  } catch {
    // No welcome on this load.
  }
}

// The batched plan-readiness POST (a read in substance, opted out of the write gate
// by #871). Armed BEFORE the navigation that triggers it — it may fire as soon as the
// task list loads — then awaited and required to be a 200, so a reader-refused
// readiness can't slip past the final no-403 check by racing it.
function readinessResponse(page: import("@playwright/test").Page) {
  return page.waitForResponse(
    (r) => r.request().method() === "POST" && new URL(r.url()).pathname.endsWith("/execution-plans/readiness"),
    { timeout: 20_000 },
  );
}

async function expectNoWriteAffordance(page: import("@playwright/test").Page, where: string) {
  for (const id of WRITE_TEST_IDS) {
    await expect(page.getByTestId(id), `${where}: ${id} must not render for a reader`).toHaveCount(0);
  }
}

test("a read-only viewer sees no write affordance, and browsing raises no 403 (ac-6)", async ({
  page,
  resources,
}) => {
  test.setTimeout(120_000);

  // ── Seed a public + featured Memex owned by someone else, with something on
  //    every surface a write control would sit on.
  const ownerEmail = resources.email("ro-owner");
  await ensureUser(ownerEmail);
  const org = await seedOrg({
    ownerEmail,
    slug: resources.slug("ro-596"),
    name: "Read-only Org",
    memexName: "Read-only Explore",
  });
  await setMemexVisibility({ memexId: org.memexId, visibility: "public" });
  await setFeaturedDemo({ memexId: org.memexId, isFeaturedDemo: true });

  const spec = await seedSpec({ memexId: org.memexId, title: "Read-only viewer journey", purpose: "Look, don't touch." });
  await setDocStatus({ memexId: org.memexId, docId: spec.docId, status: "build" });
  await seedTags({ memexId: org.memexId, docId: spec.docId, tags: ["area::ui"] });
  const ac = await seedAc({ memexId: org.memexId, docId: spec.docId, statement: "It renders read-only." });
  if (ac.subjectRef) await seedTestEvent({ subjectRef: ac.subjectRef, status: "pass", testIdentifier: "ro.test::one" });
  await seedIssue({ memexId: org.memexId, docId: spec.docId, title: "An open issue" });
  await seedExecutionPlan({ memexId: org.memexId, docId: spec.docId, taskTitle: "A planned task" });
  const archived = await seedSpec({ memexId: org.memexId, title: "An archived spec" });
  await seedArchive({ memexId: org.memexId, docId: archived.docId });

  // ── Record every 403 the browser receives while the reader browses.
  const forbidden: string[] = [];
  page.on("response", (res: Response) => {
    if (res.status() === 403) forbidden.push(`${res.request().method()} ${new URL(res.url()).pathname}`);
  });

  const at = (path: string) => tenantPath(org.namespaceSlug, org.memexSlug, path);

  // Specs board.
  await page.goto(at("/specs"), { waitUntil: "commit" });
  await expect(page.getByTestId("readonly-sidebar-badge")).toBeVisible({ timeout: 15_000 });
  await dismissExploreWelcome(page);
  // Bounded by a rendered card, not just the sidebar badge.
  await expect(page.getByText("Read-only viewer journey").first()).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole("button", { name: /new spec/i })).toHaveCount(0);
  await expectNoWriteAffordance(page, "specs board");

  // The ?new=1 deep link must not open the create modal for a reader.
  await page.goto(at("/specs?new=1"), { waitUntil: "commit" });
  await expect(page.getByTestId("readonly-sidebar-badge")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole("heading", { name: "New Spec", level: 2 })).toHaveCount(0);

  // Spec page: tag picker, Decisions & ACs, Agent Tasks & Issues.
  const docReadiness = readinessResponse(page);
  await page.goto(at(`/specs/${spec.handle}`), { waitUntil: "commit" });
  await expect(page.getByRole("heading", { level: 1, name: /Read-only viewer journey/ })).toBeVisible({ timeout: 15_000 });
  await dismissExploreWelcome(page);
  await expectNoWriteAffordance(page, "spec page");

  await page.getByRole("button", { name: /^Decisions & AC/ }).click();
  await expect(page.getByTestId("ac-unified-list")).toBeVisible({ timeout: 15_000 });
  // The seeded test event makes the AC's test history present; open it so the
  // test-event delete it would hold is actually on screen to be absent.
  const matrix = page.getByTestId("ac-matrix-collapsible").first();
  await expect(matrix).toBeVisible({ timeout: 15_000 });
  await matrix.getByRole("button").first().click();
  await expect(matrix).toHaveAttribute("data-open", "true");
  await expectNoWriteAffordance(page, "decisions & ACs");

  await page.getByRole("button", { name: /^Agent Task/ }).click();
  expect((await docReadiness).status(), "spec page plan-readiness POST").toBe(200);
  const planTrigger = page.getByTestId("plan-trigger").first();
  await expect(planTrigger).toBeVisible({ timeout: 15_000 });
  await planTrigger.click();
  await expectNoWriteAffordance(page, "execution plan modal");
  await page.keyboard.press("Escape");

  // Issues, Manage tags, Archive, Skills — each waits on its own content first, so
  // an absence assertion can never pass on a page that hasn't rendered yet.
  // Scope "everyone": the default "mine" shows only issues the viewer raised.
  await page.goto(at("/issues?scope=everyone"), { waitUntil: "commit" });
  await expect(page.getByText("An open issue")).toBeVisible({ timeout: 15_000 });
  await dismissExploreWelcome(page);
  await expectNoWriteAffordance(page, "issues");
  await expect(page.getByRole("button", { name: "Close issue" })).toHaveCount(0);

  await page.goto(at("/specs/tags"), { waitUntil: "commit" });
  await expect(page.getByText("ui", { exact: true }).first()).toBeVisible({ timeout: 15_000 });
  await dismissExploreWelcome(page);
  await expectNoWriteAffordance(page, "manage tags");

  await page.goto(at("/specs/archive"), { waitUntil: "commit" });
  await expect(page.getByText("An archived spec")).toBeVisible({ timeout: 15_000 });
  await dismissExploreWelcome(page);
  await expect(page.getByRole("button", { name: /^Restore\b/ })).toHaveCount(0);
  await expectNoWriteAffordance(page, "archive");

  await page.goto(at("/skills"), { waitUntil: "commit" });
  // A fresh Memex has no skills: the empty state is the content to wait on.
  await expect(page.getByTestId("skills-empty")).toBeVisible({ timeout: 15_000 });
  await dismissExploreWelcome(page);
  await expectNoWriteAffordance(page, "skills");

  // The opt-in new-design Spec map (localStorage 'memex.newDesign'): its tag picker,
  // and the Build lens task → PlanBadge → plan modal, which also fires the
  // ItemContent plan-readiness POST.
  await page.evaluate(() => localStorage.setItem("memex.newDesign", "on"));
  const mapReadiness = readinessResponse(page);
  await page.goto(at(`/specs/${spec.handle}`), { waitUntil: "commit" });
  const taskNode = page.getByTestId("map-node").filter({ hasText: "A planned task" });
  await expect(taskNode).toBeVisible({ timeout: 15_000 });
  await dismissExploreWelcome(page);
  await expectNoWriteAffordance(page, "spec map");
  await taskNode.click();
  expect((await mapReadiness).status(), "spec map plan-readiness POST").toBe(200);
  const mapPlanTrigger = page.getByTestId("plan-trigger").first();
  await expect(mapPlanTrigger).toBeVisible({ timeout: 15_000 });
  await mapPlanTrigger.click();
  await expect(page.getByTestId("plan-readiness")).toBeVisible({ timeout: 15_000 });
  await expectNoWriteAffordance(page, "spec map plan modal");

  // ── Browsing as a reader never tripped the write gate.
  expect(forbidden, "403 responses while a reader browsed").toEqual([]);
});
