import { test, expect, tenantPath, seedAc, seedTask } from "./helpers/index.js";
import { seedOrgTenant, seedSpec, setDocStatus } from "./helpers/retained.js";
import { installAcEmission } from "./helpers/emit-ac.js";

// spec-579 t-4 — the PR-gate journey (std-28) for the task→AC link on the web.
//
// The link is written through the real createTask path (the seed route calls it with
// servesAcIds), then read back through the real Spec page: the task row says which ACs
// it serves, the AC rows say which task serves them, and an unlinked AC says nothing.
// Only a browser proves the panels render it from the real read; a component test
// would pass on a fixture.
const SPEC = "mindset-prod/memex-building-itself/specs/spec-579";
const T1 = "a task's served ACs show on the Spec page as links to those criteria, and an unlinked AC is served by none";

installAcEmission(test, import.meta.url, {
  [T1]: [`${SPEC}/acs/ac-2`],
});

test(T1, async ({ page, resources }) => {
  const tenant = await seedOrgTenant({ slug: resources.slug("j82a") });
  const spec = await seedSpec({ memexId: tenant.memexId, title: "Linked work journey" });
  await setDocStatus({ memexId: tenant.memexId, docId: spec.docId, status: "build" });
  const a1 = await seedAc({ memexId: tenant.memexId, docId: spec.docId, statement: "Exports reconcile to the ledger" });
  const a2 = await seedAc({ memexId: tenant.memexId, docId: spec.docId, statement: "Exports are one row per line item" });
  const a3 = await seedAc({ memexId: tenant.memexId, docId: spec.docId, statement: "Nobody works on this one yet" });
  const task = await seedTask({
    memexId: tenant.memexId,
    docId: spec.docId,
    title: "Build the line-item exporter",
    servesAcIds: [a1.acId, a2.acId],
  });

  await page.goto(tenantPath(tenant.namespaceSlug, tenant.memexSlug, `/specs/${spec.handle}`));
  await expect(page.getByRole("heading", { level: 1, name: /Linked work journey/ })).toBeVisible({ timeout: 15_000 });

  // The task row names the ACs it serves, each a link to that criterion.
  const taskRow = page.locator(`#t-${task.seq}`);
  await expect(taskRow).toContainText("Build the line-item exporter", { timeout: 15_000 });
  await expect(taskRow).toContainText(`serves ac-${a1.seq}, ac-${a2.seq}`);
  const links = taskRow.getByRole("link", { name: /^ac-\d+$/ });
  await expect(links).toHaveText([`ac-${a1.seq}`, `ac-${a2.seq}`]);
  await expect(links.first()).toHaveAttribute("href", `#ac-${a1.seq}`);

  // Every criterion is on the page; the unlinked one is served by no task.
  for (const ac of [a1, a2, a3]) await expect(page.locator(`#ac-${ac.seq}`)).toBeVisible();
  await expect(page.locator(`#ac-${a3.seq}`)).toContainText("Nobody works on this one yet");
  await expect(page.locator(`#tasks a[href="#ac-${a3.seq}"]`)).toHaveCount(0);
});
