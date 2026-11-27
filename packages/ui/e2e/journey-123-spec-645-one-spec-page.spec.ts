import { test, expect, tenantPath, bareUrl, seedAc, seedIssue, seedOpenDecision, seedTask } from "./helpers/index.js";
import { getDocStatus, seedOrgTenant, seedSpec, setDocStatus } from "./helpers/retained.js";
import { installAcEmission } from "./helpers/emit-ac.js";

// spec-645 — the PR-gate journey (std-28) for the one Spec page.
//
// Through the real router and server:
//   * every browser gets the same page: no new-design switch in My profile, and a
//     stored "off" choice is ignored and dropped (ac-1, ac-9);
//   * the header has an Ask button, one ⋯ menu holding every Spec action, one
//     "Copy <phase> prompt" button and no posture control (ac-2, ac-8);
//   * the assistant column is closed when the page opens and Ask opens it (ac-4);
//   * the stepper only views; the gate box moves forward and ⋯ moves back (ac-6, ac-7);
//   * Build is four grouped lists, settled folded, and the drawer lists links (ac-3).
const SPEC = "mindset-prod/memex-building-itself/specs/spec-645";
const T1 = "every browser gets the one Spec page: no design switch, and a stored choice is ignored and dropped";
const T2 = "the header has Ask, one ⋯ menu with every Spec action, one Copy-prompt button and no posture control; the assistant opens only from Ask";
const T3 = "the stepper only views; the gate box moves the Spec forward and ⋯ moves it back";
const T4 = "Build lists Tasks, ACs, Decisions and Issues, settled items folded, and the drawer lists an item's links";

installAcEmission(test, import.meta.url, {
  [T1]: [`${SPEC}/acs/ac-1`, `${SPEC}/acs/ac-9`, `${SPEC}/acs/ac-5`],
  [T2]: [`${SPEC}/acs/ac-2`, `${SPEC}/acs/ac-4`, `${SPEC}/acs/ac-8`],
  [T3]: [`${SPEC}/acs/ac-6`, `${SPEC}/acs/ac-7`],
  [T4]: [`${SPEC}/acs/ac-3`],
});

test(T1, async ({ page, resources }) => {
  const tenant = await seedOrgTenant({ slug: resources.slug("j123a") });
  const spec = await seedSpec({ memexId: tenant.memexId, title: "One page journey" });

  await page.goto(bareUrl("/settings/profile"));
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole("switch", { name: /new design/i })).toHaveCount(0);

  // A browser that chose "off" for the old switch still gets the one page, and the
  // stored choice is gone after load.
  await page.evaluate(() => localStorage.setItem("memex.newDesign", "off"));
  await page.goto(tenantPath(tenant.namespaceSlug, tenant.memexSlug, `/specs/${spec.handle}`));
  await expect(page.getByTestId("spec-map-page")).toBeVisible({ timeout: 15_000 });
  expect(await page.evaluate(() => localStorage.getItem("memex.newDesign"))).toBeNull();
  await expect(page.locator("html")).not.toHaveAttribute("data-design", /.*/);
  // No tabbed page anywhere: no Narrative / Decisions & ACs sub-tabs.
  await expect(page.getByRole("button", { name: /^Narrative\b/ })).toHaveCount(0);

  // /docs/:id for a Spec lands on the same page.
  await page.goto(tenantPath(tenant.namespaceSlug, tenant.memexSlug, `/docs/${spec.handle}`));
  await expect(page).toHaveURL(new RegExp(`/specs/${spec.handle}$`));
  await expect(page.getByTestId("spec-map-page")).toBeVisible({ timeout: 15_000 });
});

test(T2, async ({ page, resources }) => {
  const tenant = await seedOrgTenant({ slug: resources.slug("j123b") });
  const spec = await seedSpec({ memexId: tenant.memexId, title: "Header journey" });
  await setDocStatus({ memexId: tenant.memexId, docId: spec.docId, status: "build" });
  await page.goto(tenantPath(tenant.namespaceSlug, tenant.memexSlug, `/specs/${spec.handle}`));
  await expect(page.getByTestId("spec-map-page")).toBeVisible({ timeout: 15_000 });

  // ac-4: the assistant column is closed on open (its collapsed strip shows), and Ask opens it.
  await expect(page.getByTestId("doc-chat-collapsed")).toBeVisible();
  await page.getByTestId("ask-agent-button").click();
  await expect(page.getByTestId("doc-chat-collapsed")).toHaveCount(0);
  await expect(page.getByRole("tab", { name: "Spec assistant" })).toHaveAttribute("aria-selected", "true");

  // ac-2 / ac-8: no posture control, one Copy-prompt button, one ⋯ menu.
  await expect(page.getByText(/you are (editing|reviewing)/i)).toHaveCount(0);
  await expect(page.getByRole("button", { name: /change spec state|manage spec/i })).toHaveCount(0);
  const prompt = page.getByTestId("phase-handoff-line").getByRole("button");
  await expect(prompt).toHaveCount(1);
  await expect(prompt).toContainText("Copy Build prompt");
  await page.getByRole("button", { name: "Actions for Header journey" }).click();
  const items = page.getByRole("menuitem");
  await expect(items).toHaveText([
    "Rename", "Share", "Download MD", "Spec Coding Agent",
    "Flag as sensitive", "Pause…", "Move back to Specify", "Stats",
    "Create new version", "Move to another memex", "Archive",
  ]);
  // Sensitive from the menu: the banner appears.
  await page.getByRole("menuitem", { name: "Flag as sensitive" }).click();
  await expect(page.getByTestId("sensitive-banner")).toBeVisible({ timeout: 10_000 });
  // Stats from the menu: a view, not a phase.
  await page.getByRole("button", { name: "Actions for Header journey" }).click();
  await page.getByRole("menuitem", { name: "Stats" }).click();
  await expect(page.getByTestId("lens-stats")).toBeVisible();
  expect(await getDocStatus(spec.docId)).toBe("build");
});

test(T3, async ({ page, resources }) => {
  const tenant = await seedOrgTenant({ slug: resources.slug("j123c") });
  const spec = await seedSpec({ memexId: tenant.memexId, title: "Phase journey" });
  await page.goto(tenantPath(tenant.namespaceSlug, tenant.memexSlug, `/specs/${spec.handle}`));
  await expect(page.getByTestId("spec-map-page")).toBeVisible({ timeout: 15_000 });
  const stepper = page.getByRole("navigation", { name: /phase levels/i });
  await expect(stepper.getByRole("button")).toHaveCount(5);

  // Viewing every phase moves nothing.
  for (const level of ["specify", "build", "verify", "done", "draft"]) {
    await stepper.locator(`[data-level="${level}"]`).click();
    await expect(page.getByTestId(`lens-${level}`)).toBeVisible();
  }
  expect(await getDocStatus(spec.docId)).toBe("draft");

  // The gate box moves forward, after a confirmation.
  await page.getByTestId("gate-move").click();
  const dialog = page.getByTestId("phase-move-dialog");
  await dialog.getByRole("button", { name: "Move to Specify" }).click();
  await expect.poll(() => getDocStatus(spec.docId)).toBe("specify");
  await expect(stepper.locator('[data-level="specify"]')).toHaveAttribute("aria-current", "step");

  // Forward again to Build (blocked moves still go, deliberately), then back from ⋯.
  await page.getByTestId("gate-move").click();
  await expect(page.getByTestId("phase-move-warnings")).toBeVisible();
  await page.getByTestId("phase-move-dialog").getByRole("button", { name: "Move to Build" }).click();
  await expect.poll(() => getDocStatus(spec.docId)).toBe("build");
  await page.getByRole("button", { name: "Actions for Phase journey" }).click();
  await page.getByRole("menuitem", { name: "Move back to Specify" }).click();
  await page.getByTestId("phase-move-dialog").getByRole("button", { name: "Move to Specify" }).click();
  await expect.poll(() => getDocStatus(spec.docId)).toBe("specify");
});

test(T4, async ({ page, resources }) => {
  const tenant = await seedOrgTenant({ slug: resources.slug("j123d") });
  const spec = await seedSpec({ memexId: tenant.memexId, title: "Build lists journey" });
  await setDocStatus({ memexId: tenant.memexId, docId: spec.docId, status: "build" });
  const d = await seedOpenDecision({
    memexId: tenant.memexId,
    docId: spec.docId,
    title: "Export granularity",
    options: [{ label: "Per invoice" }, { label: "Per line item" }],
  });
  const a1 = await seedAc({ memexId: tenant.memexId, docId: spec.docId, kind: "implementation", statement: "Exports reconcile", parentDecisionId: d.decisionId });
  const t1 = await seedTask({ memexId: tenant.memexId, docId: spec.docId, title: "Build the exporter", status: "in_progress", servesAcIds: [a1.acId] });
  const t2 = await seedTask({ memexId: tenant.memexId, docId: spec.docId, title: "Write the docs", status: "complete" });
  const i = await seedIssue({ memexId: tenant.memexId, docId: spec.docId, title: "Export crashes on empty set" });

  await page.goto(tenantPath(tenant.namespaceSlug, tenant.memexSlug, `/specs/${spec.handle}`));
  await expect(page.getByTestId("lens-build")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId("build-groups").locator(":scope > [data-group]")).toHaveCount(4);
  expect(await page.getByTestId("build-groups").locator(":scope > [data-group]").evaluateAll((els) => els.map((e) => e.getAttribute("data-group")))).toEqual([
    "task", "ac", "decision", "issue",
  ]);
  // No connector lines, no legend, no map/list toggle.
  await expect(page.locator("path[data-link-kind]")).toHaveCount(0);
  await expect(page.getByRole("list", { name: /legend/i })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /list view|map view/i })).toHaveCount(0);

  const node = (handle: string) => page.locator(`[data-testid="map-node"][data-handle="${handle}"]`);
  await expect(node(`t-${t1.seq}`)).toBeVisible();
  await expect(node(`issue-${i.seq}`)).toBeVisible();
  // The complete task is folded until asked for.
  await expect(node(`t-${t2.seq}`)).toHaveCount(0);
  await page.getByTestId("build-groups").locator("[data-group=\"task\"]").getByRole("button", { name: "Show 1 settled" }).click();
  await expect(node(`t-${t2.seq}`)).toBeVisible();

  // The drawer lists the task's links, and a link opens.
  await node(`t-${t1.seq}`).click();
  const detail = page.getByRole("region", { name: `t-${t1.seq}` });
  await expect(detail).toBeVisible();
  await expect(detail.getByTestId("item-links")).toContainText(`ac-${a1.seq}`);
  await detail.getByTestId("item-links").getByRole("button", { name: new RegExp(`^Open ac-${a1.seq}\\b`) }).click();
  await expect(page.getByRole("region", { name: `ac-${a1.seq}` })).toBeVisible();
});
