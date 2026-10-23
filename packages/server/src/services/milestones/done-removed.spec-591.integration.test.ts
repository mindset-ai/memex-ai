// spec-591 t-17 — the Done record's `removed` bucket (dec-15), against a real database,
// every scope change made through the real tag service (removeTagFromDoc, addSpecToMilestone,
// archiveDoc, won't do and move at sign-off), never raw SQL:
// - a planned Spec whose milestone tag is removed after Start, by a plain removal, is in
//   `removed` with the spec_left row's reason and who removed it, and in no other bucket;
// - a Spec removed and then archived is still removed (the removal took it out);
// - a move, an archive (the tag kept), a removal during Plan and a removal then re-adding
//   are not;
// - the Sign off view's Out of scope lists it as kind `removed`, as the record does;
// - the Done view's sub-line and Descoped row, and the Done tab row's counts, name it
//   ("· n removed" only when n > 0).

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";
import type { DoneRecord } from "@memex/shared";
import type { RequestCtx } from "../mutate.js";
import { archiveDoc, updateDocStatus } from "../documents.js";
import { removeTagFromDoc } from "../tags.js";
import {
  addMilestoneAc,
  addSpecToMilestone,
  changeMilestoneStage,
  createMilestone,
  findMilestone,
  setMilestoneAcAcceptance,
  settleLeftoverSpec,
  startMilestone,
} from "./index.js";
import { getMilestone, getMilestoneList, type MilestoneDetail } from "./reads.js";
import {
  cleanupMilestoneFixtures,
  linkTag,
  seedMilestoneMemex,
  seedSpec,
  type FixtureSpec,
  type MilestoneFixtureMemex,
} from "./__test__/fixtures.js";

const AC_35 = "mindset-prod/memex-building-itself/specs/spec-591/acs/ac-35";
const TARGET = "2027-02-01";

let fx: MilestoneFixtureMemex;
/** The owner: creates, starts and marks done. */
let ownerCtx: RequestCtx;
/** A member who is not the owner: removes the tags, so "by" is told apart from the owner. */
let memberCtx: RequestCtx;

beforeAll(async () => {
  fx = await seedMilestoneMemex("s591rmvd");
  ownerCtx = { actorUserId: fx.actor.id, channel: "rest_ui" };
  memberCtx = { actorUserId: fx.member.id, channel: "rest_ui" };
});

afterAll(async () => {
  await cleanupMilestoneFixtures();
});

let valueSeq = 0;

async function newMilestone(label: string, specs: readonly FixtureSpec[]) {
  valueSeq += 1;
  const title = `Removed ${label} ${valueSeq}`;
  const ms = await createMilestone(ownerCtx, fx.memexId, {
    title,
    ownerUserId: fx.actor.id,
    targetDate: TARGET,
    tag: { kind: "new", value: `rmvd-${label}-${valueSeq}` },
  });
  await linkTag(fx.memexId, ms.tag.id, specs.map((s) => s.id));
  await addMilestoneAc(ownerCtx, fx.memexId, ms.handle, "Orders ship the same day");
  return { id: ms.id, handle: ms.handle, tagId: ms.tag.id, title };
}

type Ms = Awaited<ReturnType<typeof newMilestone>>;

async function finish(spec: FixtureSpec) {
  await updateDocStatus(fx.memexId, spec.id, "verify", { ctx: ownerCtx });
  await updateDocStatus(fx.memexId, spec.id, "done", { ctx: ownerCtx });
}

const remove = (spec: FixtureSpec, ms: Ms, reason?: string) =>
  removeTagFromDoc(memberCtx, fx.memexId, spec.id, ms.tagId, reason === undefined ? {} : { reason });

async function toSignOff(ms: Ms, done: readonly FixtureSpec[]) {
  for (const s of done) await finish(s);
  await changeMilestoneStage(ownerCtx, fx.memexId, ms.handle, "sign_off");
}

async function markDone(ms: Ms): Promise<DoneRecord> {
  await setMilestoneAcAcceptance(ownerCtx, fx.memexId, ms.handle, 1, { kind: "accept" });
  const res = await changeMilestoneStage(ownerCtx, fx.memexId, ms.handle, "done");
  return res.doneRecord as DoneRecord;
}

async function read(id: string): Promise<MilestoneDetail> {
  const m = await getMilestone(fx.memexId, id);
  expect(m).not.toBeNull();
  return m as MilestoneDetail;
}

/** Every handle the record names outside `removed`. */
const otherBuckets = (r: DoneRecord) =>
  [...r.delivered, ...r.doneBeforeStart, ...r.wontDo, ...r.moved, ...r.archivedElsewhere].map((s) => s.handle);

describe("the Done record's removed bucket (dec-15)", () => {
  it("lists a planned Spec removed after Start by a plain tag removal, with the reason and who removed it, in no other bucket", async () => {
    tagAc(AC_35);
    const kept = await seedSpec(fx.memexId, { status: "build" });
    const removed = await seedSpec(fx.memexId, { status: "build" });
    const bare = await seedSpec(fx.memexId, { status: "build" });
    const ms = await newMilestone("plain", [kept, removed, bare]);
    await startMilestone(ownerCtx, fx.memexId, ms.handle);
    await remove(removed, ms, "Not this release");
    await remove(bare, ms);
    await toSignOff(ms, [kept]);
    const record = await markDone(ms);

    expect(record.removed).toEqual([
      { id: removed.id, handle: removed.handle, title: `fixture ${removed.handle}`, reason: "Not this release", by: fx.member.name },
      { id: bare.id, handle: bare.handle, title: `fixture ${bare.handle}`, reason: null, by: fx.member.name },
    ]);
    expect(otherBuckets(record)).toEqual([kept.handle]);
    expect(record.originalPlan.specs.map((s) => s.handle)).toEqual(expect.arrayContaining([removed.handle, bare.handle]));

    // The Done view and the Done tab read it from the record.
    const done = (await read(ms.id)).done!;
    expect(done.record.removed).toEqual(record.removed);
    expect(done.subline).toBe("Original plan 3 · added 0 · delivered 1 · 0 won't do · 0 moved · 2 removed");
    expect(done.rows.descoped).toEqual([`${removed.handle} · Removed: Not this release`, `${bare.handle} · Removed`]);
    const row = (await getMilestoneList(fx.memexId, { stage: "done" })).items.find((i) => i.handle === ms.handle)!;
    expect(row.done).toEqual(expect.objectContaining({ removed: 2, planned: 3, delivered: 1 }));
    expect(row.done!.summaryText).toBe("Planned 3 · delivered 1 · 0 won't do · 0 moved · 2 removed");
  });

  it("does not list a move or an archive; the counts leave 'removed' out at zero", async () => {
    tagAc(AC_35);
    const s = {
      kept: await seedSpec(fx.memexId, { status: "build" }),
      movedOnPage: await seedSpec(fx.memexId, { status: "build" }),
      movedAtSignOff: await seedSpec(fx.memexId, { status: "build" }),
      archived: await seedSpec(fx.memexId, { status: "build" }),
      wontDo: await seedSpec(fx.memexId, { status: "build" }),
    };
    const ms = await newMilestone("not", Object.values(s));
    const next = await newMilestone("next", []);
    await startMilestone(ownerCtx, fx.memexId, ms.handle);
    // A move: "Move here" on the other milestone (spec_left here + spec_joined there, one write).
    await addSpecToMilestone(memberCtx, fx.memexId, await findMilestone(fx.memexId, next.handle), s.movedOnPage.handle, "Later", fx.member.id);
    await archiveDoc(fx.memexId, s.archived.id, memberCtx, "Duplicate");
    await toSignOff(ms, [s.kept]);
    await settleLeftoverSpec(ownerCtx, fx.memexId, ms.handle, s.movedAtSignOff.handle, { moveTo: { milestone: next.handle, reason: "Next one" } });
    await settleLeftoverSpec(ownerCtx, fx.memexId, ms.handle, s.wontDo.handle, { wontDo: { reason: "Not needed" } });
    const record = await markDone(ms);

    expect(record.removed).toEqual([]);
    expect(record.moved.map((m) => m.handle).sort()).toEqual([s.movedOnPage.handle, s.movedAtSignOff.handle].sort());
    expect(record.archivedElsewhere.map((m) => m.handle)).toEqual([s.archived.handle]);
    expect(record.wontDo.map((m) => m.handle)).toEqual([s.wontDo.handle]);

    const done = (await read(ms.id)).done!;
    expect(done.subline).not.toContain("removed");
    const row = (await getMilestoneList(fx.memexId, { stage: "done" })).items.find((i) => i.handle === ms.handle)!;
    expect(row.done!.removed).toBe(0);
    expect(row.done!.summaryText).not.toContain("removed");
  });

  it("does not list a Spec removed during Plan, or one removed after Start and added back before Mark done", async () => {
    tagAc(AC_35);
    const kept = await seedSpec(fx.memexId, { status: "build" });
    const inPlan = await seedSpec(fx.memexId, { status: "build" });
    const back = await seedSpec(fx.memexId, { status: "build" });
    const ms = await newMilestone("back", [kept, inPlan, back]);
    await remove(inPlan, ms, "Not planned after all");
    await startMilestone(ownerCtx, fx.memexId, ms.handle);
    await remove(back, ms, "Wrong milestone");
    await addSpecToMilestone(memberCtx, fx.memexId, await findMilestone(fx.memexId, ms.handle), back.handle, "It belongs here", fx.member.id);
    await toSignOff(ms, [kept, back]);
    const record = await markDone(ms);

    expect(record.removed).toEqual([]);
    expect(record.originalPlan.specs.map((p) => p.handle)).not.toContain(inPlan.handle);
    expect(otherBuckets(record)).not.toContain(inPlan.handle);
    expect(record.delivered.map((d) => d.handle).sort()).toEqual([kept.handle, back.handle].sort());
  });

  it("lists a Spec removed and then archived, or archived and then removed, with the removal's reason and actor", async () => {
    tagAc(AC_35);
    const kept = await seedSpec(fx.memexId, { status: "build" });
    const removedThenArchived = await seedSpec(fx.memexId, { status: "build" });
    const archivedThenRemoved = await seedSpec(fx.memexId, { status: "build" });
    const ms = await newMilestone("rmarch", [kept, removedThenArchived, archivedThenRemoved]);
    await startMilestone(ownerCtx, fx.memexId, ms.handle);
    await remove(removedThenArchived, ms, "Dropping it");
    await archiveDoc(fx.memexId, removedThenArchived.id, ownerCtx, "Gone");
    await archiveDoc(fx.memexId, archivedThenRemoved.id, ownerCtx, "Superseded");
    await remove(archivedThenRemoved, ms, "Tidying the tag");
    await toSignOff(ms, [kept]);
    const record = await markDone(ms);

    expect(record.removed).toEqual([
      {
        id: removedThenArchived.id,
        handle: removedThenArchived.handle,
        title: `fixture ${removedThenArchived.handle}`,
        reason: "Dropping it",
        by: fx.member.name,
      },
      {
        id: archivedThenRemoved.id,
        handle: archivedThenRemoved.handle,
        title: `fixture ${archivedThenRemoved.handle}`,
        reason: "Tidying the tag",
        by: fx.member.name,
      },
    ]);
    expect(otherBuckets(record)).toEqual([kept.handle]);
  });
});

describe("Sign off's Out of scope names a removed planned Spec (dec-15)", () => {
  it("lists it as kind 'removed' with its reason and who removed it, and the record that follows agrees", async () => {
    tagAc(AC_35);
    const kept = await seedSpec(fx.memexId, { status: "build" });
    const removed = await seedSpec(fx.memexId, { status: "build" });
    const ms = await newMilestone("signoff", [kept, removed]);
    await startMilestone(ownerCtx, fx.memexId, ms.handle);
    await toSignOff(ms, [kept]);
    await remove(removed, ms, "Not this release");

    const so = (await read(ms.id)).signOff!;
    expect(so.outOfScope).toEqual([
      {
        id: removed.id,
        handle: removed.handle,
        title: `fixture ${removed.handle}`,
        kind: "removed",
        reason: "Not this release",
        by: fx.member.name,
        toMilestone: null,
        text: "Removed: Not this release",
      },
    ]);
    const record = await markDone(ms);
    expect(record.removed.map((r) => r.handle)).toEqual(so.outOfScope.map((o) => o.handle));
  });
});
