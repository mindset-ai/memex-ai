// spec-590 t-18 — smoke check for the milestone seeding helpers (helpers/milestones.ts)
// that journeys A and B (t-19, t-20) are written against.
//
// Seeds through the helpers only (std-28 cl-5: the env-gated test surface, backed by
// the real milestone and tag services) and reads back through the API: the milestone
// exists with its owner, assignee, target, need, AC and Specs; its Specs carry the
// bound tag on the product's own Specs read (GET /api/<ns>/<mx>/docs?tags=…, the read
// the filtered board makes); a set rank order holds; a re-order of a milestone's Specs
// holds; the started milestone has its original plan; and a Memex with Milestones off
// refuses a seed. No browser step: this proves the seeding contract, the journeys
// prove the UI.
//
// UNTAGGED on purpose: t-18 serves no AC. Made-up names only (std-31); every slug and
// email carries the fixture's per-test suffix (std-37).

import { test, expect } from "./helpers/index.js";
import { seedOrgTenant, seedSpec, setDocStatus } from "./helpers/retained.js";
import {
  MILESTONE_PEOPLE_NAMES,
  getMilestone,
  listMilestones,
  rankMilestones,
  reorderMilestoneSpecs,
  seedMilestone,
  seedMilestonePerson,
  setMilestonesEnabled,
  startMilestone,
  tagSpecsIntoMilestone,
} from "./helpers/milestones.js";

const API_URL =
  process.env.E2E_API_URL ??
  `http://localhost:${process.env.E2E_SERVER_PORT ?? 8090}`;

/** The Specs the product's own list read returns for a tag filter, with their tags. */
async function specsTagged(
  namespaceSlug: string,
  memexSlug: string,
  tagLabel: string,
): Promise<Array<{ handle: string; tags: Array<{ scope: string | null; value: string }> }>> {
  const url = `${API_URL}/api/${namespaceSlug}/${memexSlug}/docs?docType=spec&include=tags&tags=${encodeURIComponent(tagLabel)}`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`GET ${url} failed (${res.status}): ${await res.text()}`);
  return (await res.json()) as Array<{ handle: string; tags: Array<{ scope: string | null; value: string }> }>;
}

test.describe.configure({ timeout: 90_000 });

test("milestone seeding: create, tag, rank, re-order and start read back through the API", async ({ resources }) => {
  const tenant = await seedOrgTenant({ slug: resources.slug("s590-seed") });
  await setMilestonesEnabled(tenant.memexId, true);
  const assignee = await seedMilestonePerson({
    orgId: tenant.orgId,
    uniq: resources.uniq,
    label: "s590-assignee",
    name: MILESTONE_PEOPLE_NAMES[1],
  });

  const alpha = await seedSpec({ memexId: tenant.memexId, title: "Lantern intake form" });
  const beta = await seedSpec({ memexId: tenant.memexId, title: "Lantern export" });
  const gamma = await seedSpec({ memexId: tenant.memexId, title: "Lantern alerts" });
  await setDocStatus({ memexId: tenant.memexId, docId: gamma.docId, status: "build" });

  // 1. A milestone in Plan with everything journey A starts from.
  const lantern = await seedMilestone({
    memexId: tenant.memexId,
    title: "Lantern beta",
    tag: { kind: "new", value: "lantern-beta" },
    assigneeEmails: [assignee.email],
    targetDate: "2031-03-14",
    needSection: { content: "Teams copy launch numbers by hand." },
    references: [{ kind: "link", label: "Pilot notes", url: "https://example.com/pilot" }],
    acs: ["A pilot team runs one launch end to end."],
    specDocIds: [alpha.docId, beta.docId],
  });
  expect(lantern.handle).toMatch(/^ms-\d+$/);
  expect(lantern.ref).toBe(`${tenant.namespaceSlug}/${tenant.memexSlug}/milestones/${lantern.handle}`);
  expect(lantern.acs.map((a) => a.ref)).toEqual([`${lantern.ref}/acs/ac-1`]);
  expect(lantern.placementWarnings).toEqual([]);

  const plan = await getMilestone(tenant.memexId, lantern.handle);
  expect(plan, "the seeded milestone reads back").not.toBeNull();
  expect(plan!.stage).toBe("plan");
  expect(plan!.owner?.name).toBeTruthy();
  expect(plan!.assignees.map((a) => a.userId)).toEqual([assignee.userId]);
  expect(plan!.targetDate).toBe("2031-03-14");
  expect(plan!.sections.map((s) => s.title)).toEqual(["Problem space"]);
  expect(plan!.acs.map((a) => a.statement)).toEqual(["A pilot team runs one launch end to end."]);
  expect(plan!.specs.map((s) => s.handle).sort()).toEqual([alpha.handle, beta.handle].sort());

  // 2. Its Specs carry the bound tag on the product's own read.
  await tagSpecsIntoMilestone({
    memexId: tenant.memexId,
    handle: lantern.handle,
    specDocIds: [gamma.docId],
    reason: "Added for the smoke check",
  });
  const tagged = await specsTagged(tenant.namespaceSlug, tenant.memexSlug, lantern.tag.label);
  expect(tagged.map((s) => s.handle).sort()).toEqual([alpha.handle, beta.handle, gamma.handle].sort());
  for (const spec of tagged) {
    expect(spec.tags).toContainEqual(expect.objectContaining({ scope: "milestone", value: "lantern-beta" }));
  }
  const afterJoin = await getMilestone(tenant.memexId, lantern.handle);
  expect(afterJoin!.planWarning, "a Spec in Build while the milestone is in Plan").not.toBeNull();

  // 3. Re-ordering the milestone's Specs holds.
  const reversed = [...afterJoin!.specs.map((s) => s.handle)].reverse();
  await reorderMilestoneSpecs({ memexId: tenant.memexId, handle: lantern.handle, specHandles: reversed });
  expect((await getMilestone(tenant.memexId, lantern.handle))!.specs.map((s) => s.handle)).toEqual(reversed);

  // 4. Two more milestones, then a rank order that holds.
  const harbor = await seedMilestone({ memexId: tenant.memexId, title: "Harbor launch", tag: { kind: "new", value: "harbor" } });
  const quill = await seedMilestone({ memexId: tenant.memexId, title: "Quill rollout", tag: { kind: "new", value: "quill" } });
  expect((await listMilestones(tenant.memexId)).map((m) => m.handle)).toEqual([lantern.handle, harbor.handle, quill.handle]);
  const wanted = [quill.handle, lantern.handle, harbor.handle];
  expect((await rankMilestones({ memexId: tenant.memexId, order: wanted })).map((m) => m.handle)).toEqual(wanted);
  const ranked = await listMilestones(tenant.memexId);
  expect(ranked.map((m) => [m.handle, m.position])).toEqual(wanted.map((h, i) => [h, i + 1]));

  // 5. Start: the started milestone has its original plan.
  const started = await startMilestone({ memexId: tenant.memexId, handle: lantern.handle });
  expect(started.originalPlan.targetDate).toBe("2031-03-14");
  const inProgress = await getMilestone(tenant.memexId, lantern.handle);
  expect(inProgress!.stage).toBe("in_progress");
  expect(inProgress!.originalPlan).not.toBeNull();
  expect(inProgress!.originalPlan!.specs.map((s) => s.handle).sort()).toEqual(
    [alpha.handle, beta.handle, gamma.handle].sort(),
  );
  expect(inProgress!.originalPlan!.acs).toHaveLength(1);
  expect(inProgress!.originalPlan!.text).toContain("Original plan");
});

test("milestone seeding: a Memex with Milestones off refuses a seed", async ({ resources }) => {
  const tenant = await seedOrgTenant({ slug: resources.slug("s590-off") });
  await expect(
    seedMilestone({ memexId: tenant.memexId, title: "Never written", tag: { kind: "new", value: "never" } }),
  ).rejects.toThrow(/Milestones is not enabled/);
  expect(await listMilestones(tenant.memexId)).toEqual([]);

  // On, seeded, then off: the seed is refused again and nothing is lost.
  await setMilestonesEnabled(tenant.memexId, true);
  const kept = await seedMilestone({ memexId: tenant.memexId, title: "Kept", tag: { kind: "new", value: "kept" } });
  await setMilestonesEnabled(tenant.memexId, false);
  await expect(
    seedMilestone({ memexId: tenant.memexId, title: "Refused", tag: { kind: "new", value: "refused" } }),
  ).rejects.toThrow(/Milestones is not enabled/);
  expect((await getMilestone(tenant.memexId, kept.handle))?.handle).toBe(kept.handle);
});
