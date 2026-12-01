import { test, expect, tenantPath, bareUrl, seedAc, seedIssue, seedOpenDecision, seedTask, seedTestEvent } from "./helpers/index.js";
import { seedOrgTenant, seedSpec, setDocStatus } from "./helpers/retained.js";
import { installAcEmission } from "./helpers/emit-ac.js";

// spec-578 t-5 — the PR-gate journey (std-28) for the Spec's items. Since the spec-page
// redesign there is no Build view, map or Detail panel: every decision, criterion, task
// and open issue reads in full in its own section of the one-document page.
//
// Seeded through the real services (decision → AC parent link, task → AC link via
// servesAcs), then read through the real page. Browsing writes nothing.
//
// T4 (a task's checklist and blockers) and T6 (an AC's kind, test count and origin
// decision) still drive the old Detail panel and fail: the new page shows none of that
// information anywhere (reported as a possible regression, not rewritten).
const SPEC = "mindset-prod/memex-building-itself/specs/spec-578";
const T1 = "the Spec page lists every decision, criterion, task and issue in full in its own section, with the task's links";
const T3 = "a decision on the Spec page reads its context, its options with their trade-offs, and its resolution";
const T4 = "a task opened in the Detail panel reads its description, its checklist, and what blocks it";
const T5 = "an open issue on the Spec page reads its body and its type";
const T6 = "an AC opened in the Detail panel reads its kind, its statement, its test evidence and the decision it came from";

installAcEmission(test, import.meta.url, {
  [T1]: [`${SPEC}/acs/ac-2`],
  [T3]: [`${SPEC}/acs/ac-47`],
  [T4]: [`${SPEC}/acs/ac-48`],
  [T5]: [`${SPEC}/acs/ac-49`],
  [T6]: [`${SPEC}/acs/ac-50`],
});


test(T1, async ({ page, resources }) => {
  const tenant = await seedOrgTenant({ slug: resources.slug("j83a") });
  const spec = await seedSpec({ memexId: tenant.memexId, title: "Build map journey" });
  await setDocStatus({ memexId: tenant.memexId, docId: spec.docId, status: "build" });
  const d = await seedOpenDecision({
    memexId: tenant.memexId,
    docId: spec.docId,
    title: "Export granularity",
    options: [{ label: "Per invoice" }, { label: "Per line item" }],
  });
  const a1 = await seedAc({
    memexId: tenant.memexId,
    docId: spec.docId,
    kind: "implementation",
    statement: "Exports reconcile to the ledger",
    parentDecisionId: d.decisionId,
  });
  const a2 = await seedAc({ memexId: tenant.memexId, docId: spec.docId, statement: "Exports are fast" });
  const t = await seedTask({
    memexId: tenant.memexId,
    docId: spec.docId,
    title: "Build the exporter",
    status: "in_progress",
    servesAcIds: [a1.acId],
  });
  const i = await seedIssue({ memexId: tenant.memexId, docId: spec.docId, title: "Export crashes on empty set" });

  await page.goto(tenantPath(tenant.namespaceSlug, tenant.memexSlug, `/specs/${spec.handle}`));
  await expect(page.getByTestId("spec-page")).toBeVisible({ timeout: 15_000 });

  // Every item is on the page, in full, in its own section — nothing to open.
  const inSection = (section: string, handle: string) => page.getByRole("region", { name: section }).locator(`#${handle}`);
  await expect(inSection("Decisions", `dec-${d.seq}`)).toContainText("Export granularity");
  await expect(inSection("Acceptance criteria", `ac-${a1.seq}`)).toContainText("Exports reconcile to the ledger");
  await expect(inSection("Acceptance criteria", `ac-${a2.seq}`)).toContainText("Exports are fast");
  await expect(inSection("Tasks", `t-${t.seq}`)).toContainText("Build the exporter");
  await expect(inSection("Issues", `issue-${i.seq}`)).toContainText("Export crashes on empty set");

  // From here on, reading the page must write nothing (the load's own sign-in and
  // assistant housekeeping are not the reader's doing).
  const writes: string[] = [];
  const appHost = new URL(bareUrl("/")).hostname;
  page.on("request", (req) => {
    const u = req.url();
    if (req.method() !== "GET" && new URL(u).hostname === appHost && !/\/presence|\/telemetry/.test(u)) {
      writes.push(`${req.method()} ${u}`);
    }
  });

  // The task names the criterion it serves, and the link lands on it.
  const serves = inSection("Tasks", `t-${t.seq}`).getByRole("link", { name: `ac-${a1.seq}` });
  await expect(serves).toHaveAttribute("href", `#ac-${a1.seq}`);
  await serves.click();
  await expect(page.locator(`#ac-${a1.seq}`)).toBeInViewport();

  expect(writes).toEqual([]);
});

// spec-578 t-15 (ac-47): the Detail panel shows what a decision IS, through the real page.
test(T3, async ({ page, resources }) => {
  const tenant = await seedOrgTenant({ slug: resources.slug("j83c") });
  const spec = await seedSpec({ memexId: tenant.memexId, title: "Decision detail journey" });
  await setDocStatus({ memexId: tenant.memexId, docId: spec.docId, status: "build" });
  const open = await seedOpenDecision({
    memexId: tenant.memexId,
    docId: spec.docId,
    title: "Cache layer",
    context: "Reads are slow because **every** request hits the database.",
    options: [
      { label: "Redis", trade_offs: "Fast, but extra infrastructure to run." },
      { label: "In-memory", trade_offs: "Simple, but lost on restart." },
    ],
  });
  const settled = await seedOpenDecision({
    memexId: tenant.memexId,
    docId: spec.docId,
    title: "Export format",
    options: [{ label: "CSV" }, { label: "Parquet" }],
  });
  const base = `${bareUrl("/").replace(/\/$/, "")}/api/${tenant.namespaceSlug}/${tenant.memexSlug}`;
  const res = await page.request.post(`${base}/decisions/${settled.decisionId}/resolve`, {
    data: { resolution: "CSV first; Parquet behind a flag.", chosenOptionIndex: 0 },
  });
  expect(res.ok(), await res.text()).toBe(true);

  await page.goto(tenantPath(tenant.namespaceSlug, tenant.memexSlug, `/specs/${spec.handle}`));
  await expect(page.getByTestId("spec-page")).toBeVisible({ timeout: 15_000 });

  // The open decision: its context as markdown, every option with its trade-offs.
  const openCard = page.locator(`#dec-${open.seq}`);
  await expect(openCard).toContainText("Needs a decision");
  await expect(openCard.locator("strong", { hasText: "every" })).toBeVisible();
  await expect(openCard).toContainText("Reads are slow because every request hits the database.");
  await expect(openCard).toContainText("Fast, but extra infrastructure to run.");
  await expect(openCard).toContainText("Simple, but lost on restart.");

  // The resolved one: decided, the chosen option marked, and why.
  const settledCard = page.locator(`#dec-${settled.seq}`);
  await expect(settledCard).toContainText("Decided");
  await expect(settledCard.getByRole("listitem").filter({ hasText: "CSV" })).toContainText("Chosen");
  await expect(settledCard.getByRole("listitem").filter({ hasText: "Parquet" })).not.toContainText("Chosen");
  await expect(settledCard).toContainText("CSV first; Parquet behind a flag.");
});

// spec-578 t-16 (ac-48): the Detail panel shows what a task IS, as the tabbed TaskPanel
// does. The task is created through the app's own API (description + checklist), and
// blocked by an open decision through the blockers endpoint.
test(T4, async ({ page, resources }) => {
  const tenant = await seedOrgTenant({ slug: resources.slug("j83d") });
  const spec = await seedSpec({ memexId: tenant.memexId, title: "Task detail journey" });
  await setDocStatus({ memexId: tenant.memexId, docId: spec.docId, status: "build" });
  const gate = await seedOpenDecision({
    memexId: tenant.memexId, docId: spec.docId, title: "Export format", options: [{ label: "CSV" }, { label: "Parquet" }],
  });
  const base = `${bareUrl("/").replace(/\/$/, "")}/api/${tenant.namespaceSlug}/${tenant.memexSlug}`;
  const created = await page.request.post(`${base}/tasks/doc/${spec.docId}`, {
    data: {
      title: "Split large exports",
      description: "Split exports over 1 GB into **numbered parts** with a manifest.",
      acceptanceCriteria: [{ description: "Parts are checksummed", done: false }, { description: "Manifest lists row ranges", done: false }],
    },
  });
  expect(created.ok(), await created.text()).toBe(true);
  const t = (await created.json()) as { id: string; seq: number };
  const blocked = await page.request.post(`${base}/tasks/${t.id}/blockers`, { data: { blockedBy: `D-${gate.seq}` } });
  expect(blocked.ok(), await blocked.text()).toBe(true);

  await page.goto(tenantPath(tenant.namespaceSlug, tenant.memexSlug, `/specs/${spec.handle}`));
  await expect(page.getByTestId("spec-page")).toBeVisible({ timeout: 15_000 });
  // spec-page redesign: a task's full detail opens in place, under its row.
  await page.getByRole("button", { name: `Show details for t-${t.seq}` }).click();
  const detail = page.getByRole("region", { name: `t-${t.seq}` });
  await expect(detail.getByTestId("task-description")).toContainText("Split exports over 1 GB into numbered parts with a manifest.");
  await expect(detail.getByTestId("task-checklist-item")).toHaveText([/Parts are checksummed/, /Manifest lists row ranges/]);
  // A blocker is a link to the decision on the same page.
  await detail.getByTestId("task-blockers").getByRole("button", { name: `dec-${gate.seq}` }).click();
  await expect(page.locator(`#dec-${gate.seq}`)).toBeInViewport({ timeout: 5_000 });
});

// spec-578 t-17 (ac-49): the Detail panel shows what an issue IS, as the tabbed
// IssuePanel does — its body, its type, and the meta line.
test(T5, async ({ page, resources }) => {
  const tenant = await seedOrgTenant({ slug: resources.slug("j83e") });
  const spec = await seedSpec({ memexId: tenant.memexId, title: "Issue detail journey" });
  await setDocStatus({ memexId: tenant.memexId, docId: spec.docId, status: "build" });
  const i = await seedIssue({
    memexId: tenant.memexId, docId: spec.docId, title: "Export drops the last row",
    body: "**Steps**\n\n1. Export a CSV with Windows line endings\n2. Open it\n\nThe last row is missing.",
  });

  await page.goto(tenantPath(tenant.namespaceSlug, tenant.memexSlug, `/specs/${spec.handle}`));
  await expect(page.getByTestId("spec-page")).toBeVisible({ timeout: 15_000 });
  const row = page.getByRole("region", { name: "Issues" }).locator(`#issue-${i.seq}`);
  await expect(row).toContainText("Export drops the last row");
  await expect(row).toContainText("The last row is missing.");
  // The body is markdown: a real list, a real bold.
  await expect(row.getByRole("listitem")).toHaveCount(2);
  await expect(row.locator("strong", { hasText: "Steps" })).toBeVisible();
  await expect(row).toContainText("Bug");
});

// spec-578 t-18 (ac-50): the Detail panel shows what an AC IS, as the tabbed AcPanel
// row does — kind, statement, test evidence, origin — with real test events.
test(T6, async ({ page, resources }) => {
  const tenant = await seedOrgTenant({ slug: resources.slug("j83f") });
  const spec = await seedSpec({ memexId: tenant.memexId, title: "AC detail journey" });
  await setDocStatus({ memexId: tenant.memexId, docId: spec.docId, status: "build" });
  const d = await seedOpenDecision({
    memexId: tenant.memexId, docId: spec.docId, title: "Read path", options: [{ label: "Index" }, { label: "Scan" }],
  });
  const a = await seedAc({
    memexId: tenant.memexId, docId: spec.docId, kind: "implementation",
    statement: "Reads stay under **50 ms** at p95", parentDecisionId: d.decisionId,
  });
  if (!a.subjectRef) throw new Error("seeded AC has no subject ref");
  await seedTestEvent({ subjectRef: a.subjectRef, status: "pass" });

  await page.goto(tenantPath(tenant.namespaceSlug, tenant.memexSlug, `/specs/${spec.handle}`));
  await expect(page.getByTestId("spec-page")).toBeVisible({ timeout: 15_000 });
  // spec-page redesign: a criterion's full detail opens in place, under its row.
  await page.getByRole("button", { name: `Show details for ac-${a.seq}` }).click();
  const detail = page.getByRole("region", { name: `ac-${a.seq}` });
  await expect(detail.getByTestId("ac-kind")).toHaveAttribute("data-ac-kind", "implementation");
  await expect(detail.getByTestId("ac-statement").locator("strong")).toHaveText("50 ms");
  await expect(detail.getByTestId("ac-meta")).toContainText("1 test");
  await expect(detail.getByTestId("ac-meta")).toContainText("1 passing");
  // Where it came from is a link to the decision on the same page.
  await detail.getByTestId("ac-origin").getByRole("button", { name: `dec-${d.seq}` }).click();
  await expect(page.locator(`#dec-${d.seq}`)).toBeInViewport({ timeout: 5_000 });
});
