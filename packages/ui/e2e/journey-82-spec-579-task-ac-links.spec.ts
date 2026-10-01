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
const T1 = "a task's served ACs and each AC's serving tasks show on the Spec page, and an unlinked AC shows none";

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

  // The task row lists the ACs it serves.
  // The label carries the count ("Agent Task (1) & Issues").
  await page.getByRole("button", { name: /^Agent Task/ }).click();
  const serves = page.getByTestId(`task-serves-${task.seq}`);
  await expect(serves).toBeVisible({ timeout: 15_000 });
  await expect(serves.getByTestId("link-chip")).toHaveText([`ac-${a1.seq}`, `ac-${a2.seq}`]);

  // Each served AC names the task; the unlinked one names nothing.
  await page.getByRole("button", { name: /^Decisions & ACs\b/ }).click();
  for (const ac of [a1, a2]) {
    const servedBy = page.getByTestId(`ac-served-by-${ac.seq}`);
    await expect(servedBy).toBeVisible({ timeout: 15_000 });
    await expect(servedBy.getByTestId("link-chip")).toHaveText([`t-${task.seq}`]);
  }
  await expect(page.getByText("Nobody works on this one yet")).toBeVisible();
  await expect(page.getByTestId(`ac-served-by-${a3.seq}`)).toHaveCount(0);
});
