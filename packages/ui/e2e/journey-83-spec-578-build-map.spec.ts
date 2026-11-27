import { test, expect, tenantPath, bareUrl, seedAc, seedIssue, seedOpenDecision, seedTask, seedTestEvent } from "./helpers/index.js";
import type { Page } from "@playwright/test";
import { seedOrgTenant, seedSpec, setDocStatus } from "./helpers/retained.js";
import { installAcEmission } from "./helpers/emit-ac.js";

// spec-578 t-5 — the PR-gate journey (std-28) for the build map.
//
// Seeded through the real services (decision → AC parent link, task → AC link via
// servesAcs), then read through the real page with the new design on:
//   * the four columns, each with its header figure (ac-14, ac-27),
//   * focusing a task lights exactly what it links to (ac-15, ac-3),
//   * the list view carries the same items and links, and an item opens in full
//     beside the map (ac-5, ac-2),
//   * browsing the map writes nothing.
const SPEC = "mindset-prod/memex-building-itself/specs/spec-578";
const T1 = "the build map shows the Spec's items in four columns, lights an item's links, and opens one in full";
const T2 = "the map's nodes wear the prototype's shapes and state colours, and hovering one dims the rest and lights its links";
const T3 = "a decision opened in the Detail panel reads its context, its options with their trade-offs, and its resolution";
const T4 = "a task opened in the Detail panel reads its description, its checklist, and what blocks it";
const T5 = "an issue opened in the Detail panel reads its body, its type and when it was raised";
const T6 = "an AC opened in the Detail panel reads its kind, its statement, its test evidence and the decision it came from";

installAcEmission(test, import.meta.url, {
  [T1]: [`${SPEC}/acs/ac-14`, `${SPEC}/acs/ac-15`, `${SPEC}/acs/ac-3`, `${SPEC}/acs/ac-5`, `${SPEC}/acs/ac-2`],
  [T2]: [`${SPEC}/acs/ac-44`, `${SPEC}/acs/ac-46`],
  [T3]: [`${SPEC}/acs/ac-47`],
  [T4]: [`${SPEC}/acs/ac-48`],
  [T5]: [`${SPEC}/acs/ac-49`],
  [T6]: [`${SPEC}/acs/ac-50`],
});

async function setSwitch(page: Page, on: boolean) {
  await page.goto(bareUrl("/settings/profile"));
  const toggle = page.getByRole("switch", { name: /new design/i });
  if ((await toggle.getAttribute("aria-checked")) !== String(on)) await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", String(on));
}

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

  await setSwitch(page, true);
  await page.goto(tenantPath(tenant.namespaceSlug, tenant.memexSlug, `/specs/${spec.handle}`));
  await expect(page.getByTestId("lens-build")).toBeVisible({ timeout: 15_000 });

  // ac-14 / ac-27: four columns, each carrying its figure.
  for (const kind of ["decision", "ac", "task", "issue"]) {
    await expect(page.getByTestId(`meter-${kind}`)).toBeVisible();
  }
  await expect(page.getByTestId("meter-task")).toHaveText("0% complete");
  const node = (handle: string) => page.locator(`[data-testid="map-node"][data-handle="${handle}"]`);
  for (const h of [`dec-${d.seq}`, `ac-${a1.seq}`, `ac-${a2.seq}`, `t-${t.seq}`, `issue-${i.seq}`]) {
    await expect(node(h)).toBeVisible();
  }

  const writes: string[] = [];
  const appHost = new URL(bareUrl("/")).hostname;
  page.on("request", (req) => {
    const u = req.url();
    if (req.method() !== "GET" && new URL(u).hostname === appHost && !/\/presence|\/telemetry/.test(u)) {
      writes.push(`${req.method()} ${u}`);
    }
  });

  // ac-15 / ac-3: focusing the task lights the AC it serves, and only that.
  await node(`t-${t.seq}`).focus();
  await expect(node(`ac-${a1.seq}`)).toHaveAttribute("data-linked", "true");
  await expect(node(`ac-${a2.seq}`)).toHaveAttribute("data-dimmed", "true");
  await expect(node(`issue-${i.seq}`)).toHaveAttribute("data-dimmed", "true");
  // The decision→AC and AC→task links are drawn.
  await expect(page.locator('path[data-link-kind="decision-ac"]')).toHaveCount(1);
  await expect(page.locator('path[data-link-kind="ac-task"]')).toHaveCount(1);

  // ac-2: an item opens in full beside the map.
  await node(`ac-${a1.seq}`).click();
  const detail = page.getByRole("region", { name: `ac-${a1.seq}` });
  await expect(detail).toContainText("Exports reconcile to the ledger");
  await expect(detail).toContainText(`dec-${d.seq}`);
  await expect(detail).toContainText(`t-${t.seq}`);

  // ac-5: the list view carries the same items.
  await page.getByRole("button", { name: /list view/i }).click();
  const list = page.getByRole("list", { name: /spec items/i });
  await expect(list.getByRole("listitem")).toHaveCount(5);

  expect(writes).toEqual([]);
});

// spec-578 t-14 (ac-44, ac-46) — what jsdom cannot show: the styles actually applied.
// The shape per kind, the state colour taken from the map tokens (dec-15), the "?" on
// a decision with no AC, and, on hover, the computed dim of the rest and the lit link.
test(T2, async ({ page, resources }) => {
  const tenant = await seedOrgTenant({ slug: resources.slug("j83b") });
  const spec = await seedSpec({ memexId: tenant.memexId, title: "Map nodes journey" });
  await setDocStatus({ memexId: tenant.memexId, docId: spec.docId, status: "build" });
  const linked = await seedOpenDecision({
    memexId: tenant.memexId,
    docId: spec.docId,
    title: "Export granularity",
    options: [{ label: "Per invoice" }, { label: "Per line item" }],
  });
  const bare = await seedOpenDecision({
    memexId: tenant.memexId,
    docId: spec.docId,
    title: "Retention window",
    options: [{ label: "30 days" }, { label: "90 days" }],
  });
  const a = await seedAc({
    memexId: tenant.memexId,
    docId: spec.docId,
    statement: "Exports reconcile to the ledger",
    parentDecisionId: linked.decisionId,
  });
  const t = await seedTask({
    memexId: tenant.memexId,
    docId: spec.docId,
    title: "Build the exporter",
    status: "in_progress",
    servesAcIds: [a.acId],
  });
  const i = await seedIssue({ memexId: tenant.memexId, docId: spec.docId, title: "Export crashes on empty set" });

  await setSwitch(page, true);
  await page.goto(tenantPath(tenant.namespaceSlug, tenant.memexSlug, `/specs/${spec.handle}`));
  await expect(page.getByTestId("lens-build")).toBeVisible({ timeout: 15_000 });
  const node = (handle: string) => page.locator(`[data-testid="map-node"][data-handle="${handle}"]`);

  // ac-44: shape gives the kind, state gives the colour and the symbol.
  const shapes: [string, string, string][] = [
    [`dec-${linked.seq}`, "diamond", "active"],
    [`ac-${a.seq}`, "circle", "pending"],
    [`t-${t.seq}`, "square", "active"],
    [`issue-${i.seq}`, "triangle", "active"],
  ];
  for (const [h, shape, state] of shapes) {
    await expect(node(h)).toHaveAttribute("data-state", state);
    await expect(node(h).locator("svg[data-glyph]")).toHaveAttribute("data-shape", shape);
  }
  await expect(node(`ac-${a.seq}`).locator("[data-node-head]")).toHaveText(`ac-${a.seq} · Untested`);
  // The fill is the map token, not a status colour: read both from the live page.
  const fill = await node(`t-${t.seq}`).locator("svg [class^='map-fill-']").evaluate((el) => getComputedStyle(el).fill);
  const token = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--ch-map-active").trim());
  expect(fill).toBe(`rgb(${token.split(/\s+/).join(", ")})`);
  // The decision with no AC on record carries the "?"; the linked one does not.
  await expect(node(`dec-${bare.seq}`).locator("[data-no-ac]")).toBeVisible();
  await expect(node(`dec-${linked.seq}`).locator("[data-no-ac]")).toHaveCount(0);

  // ac-46: hovering the task dims what it does not touch and lights its link.
  await node(`t-${t.seq}`).hover();
  await expect(node(`issue-${i.seq}`)).toHaveCSS("opacity", "0.14");
  await expect(node(`ac-${a.seq}`)).toHaveCSS("opacity", "1");
  await expect(page.locator('path[data-link-kind="ac-task"]')).toHaveCSS("stroke-width", "2.2px");
  await expect(page.locator('path[data-link-kind="decision-ac"]')).toHaveCSS("opacity", "0.14");
  // Leaving the map restores everything.
  await page.mouse.move(0, 0);
  await expect(node(`issue-${i.seq}`)).toHaveCSS("opacity", "1");
});

// spec-578 t-15 (ac-47): the Detail panel shows what a decision IS, as the tabbed
// DecisionPanel does, through the real page. spec-651: every member can answer, so
// the options read from the picker every member now gets.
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

  await setSwitch(page, true);
  await page.goto(tenantPath(tenant.namespaceSlug, tenant.memexSlug, `/specs/${spec.handle}`));
  await expect(page.getByTestId("lens-build")).toBeVisible({ timeout: 15_000 });
  const node = (handle: string) => page.locator(`[data-testid="map-node"][data-handle="${handle}"]`);

  await node(`dec-${open.seq}`).click();
  let detail = page.getByRole("region", { name: `dec-${open.seq}` });
  await expect(detail.getByTestId("decision-context")).toContainText("Reads are slow because every request hits the database.");
  await expect(detail.getByTestId("open-option-0")).toBeVisible();
  await expect(detail.getByTestId("open-option-1")).toBeVisible();
  await expect(detail.getByText("Fast, but extra infrastructure to run.")).toBeVisible();
  await expect(detail.getByText("Simple, but lost on restart.")).toBeVisible();

  await node(`dec-${settled.seq}`).click();
  detail = page.getByRole("region", { name: `dec-${settled.seq}` });
  await expect(detail.getByTestId("decision-resolution")).toContainText("CSV first; Parquet behind a flag.");
  await expect(detail.getByTestId("resolved-option-0")).toBeChecked();
  await expect(detail.getByTestId("resolved-option-1")).not.toBeChecked();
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

  await setSwitch(page, true);
  await page.goto(tenantPath(tenant.namespaceSlug, tenant.memexSlug, `/specs/${spec.handle}`));
  await expect(page.getByTestId("lens-build")).toBeVisible({ timeout: 15_000 });
  await page.locator(`[data-testid="map-node"][data-handle="t-${t.seq}"]`).click();
  const detail = page.getByRole("region", { name: `t-${t.seq}` });
  await expect(detail.getByTestId("task-description")).toContainText("Split exports over 1 GB into numbered parts with a manifest.");
  await expect(detail.getByTestId("task-checklist-item")).toHaveText([/Parts are checksummed/, /Manifest lists row ranges/]);
  await detail.getByTestId("task-blockers").getByRole("button", { name: `dec-${gate.seq}` }).click();
  await expect(page.getByRole("region", { name: `dec-${gate.seq}` })).toBeVisible();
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

  await setSwitch(page, true);
  await page.goto(tenantPath(tenant.namespaceSlug, tenant.memexSlug, `/specs/${spec.handle}`));
  await expect(page.getByTestId("lens-build")).toBeVisible({ timeout: 15_000 });
  await page.locator(`[data-testid="map-node"][data-handle="issue-${i.seq}"]`).click();
  const detail = page.getByRole("region", { name: `issue-${i.seq}` });
  await expect(detail.getByTestId("issue-body")).toContainText("The last row is missing.");
  await expect(detail.getByTestId("issue-body").getByRole("listitem")).toHaveCount(2);
  await expect(detail.getByTestId("issue-type")).toHaveText("bug");
  await expect(detail.getByTestId("issue-meta")).toContainText(`issue-${i.seq} · bug · open · raised`);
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

  await setSwitch(page, true);
  await page.goto(tenantPath(tenant.namespaceSlug, tenant.memexSlug, `/specs/${spec.handle}`));
  await expect(page.getByTestId("lens-build")).toBeVisible({ timeout: 15_000 });
  await page.locator(`[data-testid="map-node"][data-handle="ac-${a.seq}"]`).click();
  const detail = page.getByRole("region", { name: `ac-${a.seq}` });
  await expect(detail.getByTestId("ac-kind")).toHaveAttribute("data-ac-kind", "implementation");
  await expect(detail.getByTestId("ac-statement").locator("strong")).toHaveText("50 ms");
  await expect(detail.getByTestId("ac-meta")).toContainText("1 test");
  await expect(detail.getByTestId("ac-meta")).toContainText("1 passing");
  await detail.getByTestId("ac-origin").getByRole("button", { name: `dec-${d.seq}` }).click();
  await expect(page.getByRole("region", { name: `dec-${d.seq}` })).toBeVisible();
});
