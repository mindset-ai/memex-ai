// spec-593 t-1 (dec-4, dec-7; ac-1, ac-8, ac-9, ac-10, ac-22, ac-23, ac-25) — what still
// needs a reason, derived on read from milestone_events.
//
// Every scope change here is made through the real write paths a person or an agent uses:
// the board's tag write (setTagOnDoc / removeTagFromDoc, rest_ui), the REST tag route's
// batch (applyTagStrings), the MCP `spec update` tag path (applyTagString /
// removeTagString, mcp), archive / restore (archiveDoc / restoreDoc), "Move here"
// (addSpecToMilestone) and a move to another Memex (moveDoc). Members are linked before
// Start with the fixture helper (setup, not the code under test).
//
// Each assertion reads the pending changes three ways and requires them to agree: the
// Milestones list's count (getMilestoneList), the milestone read's count and entries
// (getMilestone), and the standalone batch (readPendingReasons).
//
// TAGGED with tagAc → emits to the PROD memex.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import type { DoneRecord } from "@memex/shared";
import { db, runWithMemexId } from "../../db/connection.js";
import { docComments, documents, memexes, milestoneEvents, milestones, orgMemberships } from "../../db/schema.js";
import type { RequestCtx } from "../mutate.js";
import { archiveDoc, restoreDoc } from "../documents.js";
import { moveDoc } from "../doc-move.js";
import { listDriftInbox } from "../drift-inbox.js";
import { applyMilestoneSettings } from "../memexes.js";
import { applyTagString, applyTagStrings, removeTagFromDoc, removeTagString, setTagOnDoc } from "../tags.js";
import {
  addSpecToMilestone,
  archiveMilestone,
  changeMilestoneStage,
  createMilestone,
  findMilestone,
  getMilestone,
  getMilestoneList,
  startMilestone,
  updateMilestone,
} from "./index.js";
import { readPendingForSpec, readPendingReasons, type PendingChange } from "./pending-reasons.js";
import {
  cleanupMilestoneFixtures,
  linkTag,
  seedMilestoneMemex,
  seedSpec,
  type FixtureSpec,
  type MilestoneFixtureMemex,
} from "./__test__/fixtures.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-593/acs/ac-${n}`;
const TARGET = "2027-03-01";

let fx: MilestoneFixtureMemex;
let elsewhere: MilestoneFixtureMemex;
/** A person on the board / Spec page / milestone page. */
let board: RequestCtx;
/** An agent over MCP. */
let agent: RequestCtx;

beforeAll(async () => {
  fx = await seedMilestoneMemex("s593pr");
  elsewhere = await seedMilestoneMemex("s593pr-to");
  // The mover must be a member of both Memexes (move_doc's own check).
  await db.insert(orgMemberships).values({ userId: fx.actor.id, orgId: elsewhere.orgId, role: "member" });
  board = { actorUserId: fx.actor.id, channel: "rest_ui" };
  agent = { actorUserId: fx.actor.id, channel: "mcp" };
});

afterAll(async () => {
  await cleanupMilestoneFixtures();
});

let seq = 0;

interface Ms {
  id: string;
  handle: string;
  tagId: string;
  /** The tag as `scope::value`, for the string-based tag paths. */
  tagString: string;
}

/** A milestone with `members` linked (setup), started unless `start` is false. */
async function milestone(members: readonly FixtureSpec[], opts: { start?: boolean; memex?: MilestoneFixtureMemex } = {}): Promise<Ms> {
  const memex = opts.memex ?? fx;
  const ctx: RequestCtx = { actorUserId: memex.actor.id, channel: "rest_ui" };
  seq += 1;
  const ms = await createMilestone(ctx, memex.memexId, {
    title: `Pending ${seq}`,
    ownerUserId: memex.actor.id,
    targetDate: TARGET,
    tag: { kind: "new", value: `pending-${seq}-${Date.now().toString(36)}` },
  });
  await linkTag(memex.memexId, ms.tag.id, members.map((s) => s.id));
  if (opts.start !== false) await startMilestone(ctx, memex.memexId, ms.handle);
  return { id: ms.id, handle: ms.handle, tagId: ms.tag.id, tagString: `${ms.tag.scope}::${ms.tag.value}` };
}

const specs = (n: number) => Promise.all(Array.from({ length: n }, () => seedSpec(fx.memexId)));

const tagOf = async (ms: Ms, memex = fx) => (await findMilestone(memex.memexId, ms.handle)).tag;
const tagOn = async (ctx: RequestCtx, ms: Ms, spec: FixtureSpec) =>
  setTagOnDoc(ctx, fx.memexId, spec.id, await tagOf(ms), fx.actor.id);
const untag = (ctx: RequestCtx, ms: Ms, spec: FixtureSpec) => removeTagFromDoc(ctx, fx.memexId, spec.id, ms.tagId);

interface Read {
  listCount: number;
  detailCount: number;
  detail: PendingChange[];
  batch: PendingChange[];
}

/** The pending changes of `ms`, read three ways. */
async function read(ms: Ms, memex = fx): Promise<Read> {
  const list = await getMilestoneList(memex.memexId, {});
  const done = await getMilestoneList(memex.memexId, { stage: "done" });
  const item = [...list.items, ...done.items].find((i) => i.id === ms.id);
  const detail = (await getMilestone(memex.memexId, ms.id))!;
  const batch = (await readPendingReasons(memex.memexId, [ms.id])).get(ms.id) ?? [];
  return {
    listCount: item?.pendingReasonCount ?? -1,
    detailCount: detail.pendingReasonCount,
    detail: detail.pendingReasons,
    batch,
  };
}

/** Asserts exactly these (kind, Spec) changes are pending on `ms`, newest first, on every read. */
async function expectPending(ms: Ms, expected: Array<[PendingChange["kind"], FixtureSpec]>, memex = fx) {
  const r = await read(ms, memex);
  const shape = (p: PendingChange[]) => p.map((c) => [c.kind, c.specHandle]);
  const want = expected.map(([kind, spec]) => [kind, spec.handle]);
  expect(shape(r.batch)).toEqual(want);
  expect(shape(r.detail)).toEqual(want);
  expect(r.detailCount).toBe(expected.length);
  expect(r.listCount).toBe(expected.length);
  return r;
}

/** Puts `ms` in Done. Mark done's conditions are spec-591's; only the stage matters here (fixture write). */
async function markDoneDirectly(ms: Ms) {
  const doneAt = new Date();
  const record: DoneRecord = {
    doneAt: doneAt.toISOString(),
    originalPlan: { targetDate: TARGET, specs: [], acs: [] },
    delivered: [],
    doneBeforeStart: [],
    wontDo: [],
    moved: [],
    removed: [],
    archivedElsewhere: [],
    issues: { settled: [], open: [] },
    acs: [],
    owner: fx.actor.name,
    assignees: [],
    targetDate: TARGET,
    time: { elapsedDays: 1, activeDays: 1, reopenCount: 0 },
  };
  await db.update(milestones).set({ stage: "done", doneAt, doneRecord: record }).where(eq(milestones.documentId, ms.id));
}

async function eventIdOf(ms: Ms, spec: FixtureSpec, kind: string): Promise<string> {
  const rows = await db
    .select({ id: milestoneEvents.id })
    .from(milestoneEvents)
    .where(and(eq(milestoneEvents.milestoneId, ms.id), eq(milestoneEvents.specId, spec.id), eq(milestoneEvents.kind, kind as never)))
    .orderBy(sql`${milestoneEvents.createdAt} DESC`);
  return rows[0].id;
}

// ── ac-8: which changes ask, and when ────────────────────────────────────────

describe("spec-593 ac-8: a reason-less scope change after Start is pending while In progress or at Sign off", () => {
  it("a spec_left, a spec_joined and a spec_archived without a reason are each pending, with who, how and when", async () => {
    tagAc(AC(8));
    tagAc(AC(1));
    const [leaver, archived, kept] = await specs(3);
    const ms = await milestone([leaver, archived, kept]);
    const joiner = await seedSpec(fx.memexId);
    await untag(board, ms, leaver);
    await tagOn(agent, ms, joiner);
    await archiveDoc(fx.memexId, archived.id, board);
    const r = await expectPending(ms, [
      ["spec_archived", archived],
      ["spec_joined", joiner],
      ["spec_left", leaver],
    ]);
    const left = r.batch.find((c) => c.kind === "spec_left")!;
    expect(left).toMatchObject({ milestoneId: ms.id, specId: leaver.id, actorName: fx.actor.name, channel: "rest_ui" });
    expect(left.eventId).toBe(await eventIdOf(ms, leaver, "spec_left"));
    expect(left.createdAt).toBeInstanceOf(Date);
    expect(r.batch.find((c) => c.kind === "spec_joined")!.channel).toBe("mcp");
  });

  it("asks nothing for changes recorded before Start", async () => {
    tagAc(AC(8));
    const [counted, early, gone] = await specs(3);
    const ms = await milestone([counted, gone], { start: false });
    await tagOn(board, ms, early);
    await untag(board, ms, gone);
    await startMilestone(board, fx.memexId, ms.handle);
    await expectPending(ms, []);
  });

  it("asks nothing in Plan, keeps asking at Sign off, and stops at Done", async () => {
    tagAc(AC(8));
    const [a, b] = await specs(2);
    const plan = await milestone([a, b], { start: false });
    await untag(board, plan, a);
    await expectPending(plan, []);

    const [c, d] = await specs(2);
    const ms = await milestone([c, d]);
    await untag(board, ms, c);
    await changeMilestoneStage(board, fx.memexId, ms.handle, "sign_off");
    await expectPending(ms, [["spec_left", c]]);

    await markDoneDirectly(ms);
    expect((await readPendingReasons(fx.memexId, [ms.id])).get(ms.id)).toEqual([]);
    const detail = (await getMilestone(fx.memexId, ms.id))!;
    expect(detail.pendingReasonCount).toBe(0);
    expect(detail.pendingReasons).toEqual([]);
    const row = (await getMilestoneList(fx.memexId, { stage: "done" })).items.find((i) => i.id === ms.id)!;
    expect(row.pendingReasonCount).toBe(0);
  });

  it("never asks for a change that carries a reason: Move here, and a move to another Memex", async () => {
    tagAc(AC(8));
    const [stays, movedHere, movedAway] = await specs(3);
    const from = await milestone([movedHere]);
    const ms = await milestone([stays, movedAway]);
    // Move here always carries its reason (spec-590 dec-15); it leaves `from` with it too.
    await addSpecToMilestone(board, fx.memexId, await findMilestone(fx.memexId, ms.handle), movedHere.handle, "Needed for launch", fx.actor.id);
    // spec-591 dec-16: the move writes spec_left with "moved to another Memex".
    await moveDoc(fx.memexId, movedAway.id, elsewhere.memexId, board);
    const [left] = await db
      .select({ reason: milestoneEvents.reason })
      .from(milestoneEvents)
      .where(and(eq(milestoneEvents.milestoneId, ms.id), eq(milestoneEvents.kind, "spec_left")));
    expect(left.reason).toBe("moved to another Memex");
    await expectPending(ms, []);
    await expectPending(from, []);
  });

  it("an archived milestone asks nothing, and every read agrees", async () => {
    tagAc(AC(8));
    const [leaver, kept] = await specs(2);
    const ms = await milestone([leaver, kept]);
    await untag(board, ms, leaver);
    await expectPending(ms, [["spec_left", leaver]]);
    await archiveMilestone(board, fx.memexId, ms.handle, "Archived in a test");
    // Present (a milestone of this Memex), with nothing pending, as in Plan and Done.
    expect((await readPendingReasons(fx.memexId, [ms.id])).get(ms.id)).toEqual([]);
    const detail = (await getMilestone(fx.memexId, ms.id))!;
    expect(detail.archivedAt).not.toBeNull();
    expect(detail.pendingReasonCount).toBe(0);
    expect(detail.pendingReasons).toEqual([]);
    expect(await readPendingForSpec(fx.memexId, leaver.id)).toEqual([]);
    expect((await getMilestoneList(fx.memexId, {})).items.some((i) => i.id === ms.id)).toBe(false);
  });

  it("the standalone reads say nothing while Milestones is switched off (std-55 cl-11)", async () => {
    tagAc(AC(8));
    const off = await seedMilestoneMemex("s593pr-off");
    const offCtx: RequestCtx = { actorUserId: off.actor.id, channel: "rest_ui" };
    const spec = await seedSpec(off.memexId);
    const other = await seedSpec(off.memexId);
    const ms = await milestone([spec, other], { memex: off });
    await removeTagFromDoc(offCtx, off.memexId, spec.id, ms.tagId);
    expect((await readPendingReasons(off.memexId, [ms.id])).get(ms.id)).toHaveLength(1);
    expect(await readPendingForSpec(off.memexId, spec.id)).toHaveLength(1);

    await db.update(memexes).set({ milestonesEnabled: false }).where(eq(memexes.id, off.memexId));
    expect((await readPendingReasons(off.memexId, [ms.id])).size).toBe(0);
    expect(await readPendingForSpec(off.memexId, spec.id)).toEqual([]);
  });

  it("reads nothing for ids that are not milestones of this Memex", async () => {
    tagAc(AC(8));
    const [a, b] = await specs(2);
    const ms = await milestone([a, b]);
    await untag(board, ms, a);
    const foreign = await readPendingReasons(elsewhere.memexId, [ms.id]);
    expect(foreign.size).toBe(0);
    expect((await readPendingReasons(fx.memexId, ["not-a-uuid", "00000000-0000-0000-0000-000000000000"])).size).toBe(0);
    expect(await readPendingReasons(fx.memexId, [])).toEqual(new Map());
    expect(await readPendingForSpec(elsewhere.memexId, a.id)).toEqual([]);
    expect(await readPendingForSpec(fx.memexId, "junk")).toEqual([]);
  });
});

// ── ac-9: net change ─────────────────────────────────────────────────────────

describe("spec-593 ac-9: changes that undo each other cancel; a changed membership asks once, for the latest row", () => {
  it("a leave then a rejoin, a join then a leave, and an archive then a restore are each nothing", async () => {
    tagAc(AC(9));
    tagAc(AC(1));
    const [back, archivedBack, member] = await specs(3);
    const visitor = await seedSpec(fx.memexId);
    const ms = await milestone([back, archivedBack, member]);
    await untag(board, ms, back);
    await tagOn(board, ms, back);
    await tagOn(agent, ms, visitor);
    await untag(agent, ms, visitor);
    await archiveDoc(fx.memexId, archivedBack.id, board);
    await restoreDoc(fx.memexId, archivedBack.id, board);
    await expectPending(ms, []);
  });

  it("leave, rejoin, leave again asks exactly once, for the latest leave", async () => {
    tagAc(AC(9));
    const [spec, other] = await specs(2);
    const ms = await milestone([spec, other]);
    await untag(board, ms, spec);
    await tagOn(board, ms, spec);
    await untag(board, ms, spec);
    const latest = await eventIdOf(ms, spec, "spec_left");
    const r = await expectPending(ms, [["spec_left", spec]]);
    expect(r.batch[0].eventId).toBe(latest);
  });

  it("an archive of a Spec that then loses the tag asks once, for the latest row", async () => {
    tagAc(AC(9));
    const [spec, other] = await specs(2);
    const ms = await milestone([spec, other]);
    await archiveDoc(fx.memexId, spec.id, board);
    await untag(board, ms, spec);
    await expectPending(ms, [["spec_left", spec]]);
  });

  it("the run starts after the last reasoned row: a reasoned leave, then a reason-less rejoin, asks for the rejoin", async () => {
    tagAc(AC(9));
    const [spec, other] = await specs(2);
    const ms = await milestone([spec, other]);
    await removeTagFromDoc(board, fx.memexId, spec.id, ms.tagId);
    // A reason given to the leave (spec-590 t-25's write, here as a fixture update).
    await db.update(milestoneEvents).set({ reason: "Paused for a quarter" }).where(eq(milestoneEvents.id, await eventIdOf(ms, spec, "spec_left")));
    await expectPending(ms, []);
    await tagOn(board, ms, spec);
    await expectPending(ms, [["spec_joined", spec]]);
    // ... and leaving again returns to where the reasoned leave left it: nothing.
    await untag(board, ms, spec);
    await expectPending(ms, []);
  });

  it("a Spec pending on two milestones asks on each, and the per-Spec read names both", async () => {
    tagAc(AC(9));
    const [spec, a1, b1] = await specs(3);
    const a = await milestone([spec, a1]);
    const b = await milestone([b1]);
    await untag(board, a, spec);
    // A plain join to b, not a move: the Spec left a in an earlier write.
    await tagOn(board, b, spec);
    await expectPending(a, [["spec_left", spec]]);
    await expectPending(b, [["spec_joined", spec]]);
    const forSpec = await readPendingForSpec(fx.memexId, spec.id);
    expect(forSpec.map((p) => [p.milestoneHandle, p.change.kind])).toEqual(
      [
        [a.handle, "spec_left"],
        [b.handle, "spec_joined"],
      ].sort((x, y) => x[0].localeCompare(y[0], "en", { numeric: true })),
    );
  });
});

// ── ac-10: a move asks once ──────────────────────────────────────────────────

describe("spec-593 ac-10: a re-tag move between two started milestones asks on the milestone it left only", () => {
  it("is pending on A (spec_left) and nothing on B (the paired spec_joined)", async () => {
    tagAc(AC(10));
    tagAc(AC(1));
    const [mover, a1, b1] = await specs(3);
    const a = await milestone([mover, a1]);
    const b = await milestone([b1]);
    // One tag write: the milestone tag group's one value per Spec moves it (dec-15).
    await applyTagString(agent, fx.memexId, mover.id, b.tagString, fx.actor.id);
    const [left] = await db.select().from(milestoneEvents).where(and(eq(milestoneEvents.milestoneId, a.id), eq(milestoneEvents.specId, mover.id), eq(milestoneEvents.kind, "spec_left")));
    const [joined] = await db.select().from(milestoneEvents).where(and(eq(milestoneEvents.milestoneId, b.id), eq(milestoneEvents.specId, mover.id), eq(milestoneEvents.kind, "spec_joined")));
    expect(joined.createdAt.getTime()).toBe(left.createdAt.getTime());
    await expectPending(a, [["spec_left", mover]]);
    await expectPending(b, []);
    const forSpec = await readPendingForSpec(fx.memexId, mover.id);
    expect(forSpec.map((p) => p.milestoneHandle)).toEqual([a.handle]);
  });

  it("a move out of a milestone still in Plan asks once, as the join on the started milestone it went to", async () => {
    tagAc(AC(10));
    tagAc(AC(1));
    const [mover, a1, b1] = await specs(3);
    const plan = await milestone([mover, a1], { start: false });
    const b = await milestone([b1]);
    await applyTagString(agent, fx.memexId, mover.id, b.tagString, fx.actor.id);
    const [left] = await db.select().from(milestoneEvents).where(and(eq(milestoneEvents.milestoneId, plan.id), eq(milestoneEvents.specId, mover.id), eq(milestoneEvents.kind, "spec_left")));
    const [joined] = await db.select().from(milestoneEvents).where(and(eq(milestoneEvents.milestoneId, b.id), eq(milestoneEvents.specId, mover.id), eq(milestoneEvents.kind, "spec_joined")));
    // It is a move (one tag write), but its leave is planning, so it asks nowhere on A.
    expect(joined.createdAt.getTime()).toBe(left.createdAt.getTime());
    await expectPending(plan, []);
    await expectPending(b, [["spec_joined", mover]]);
    expect((await readPendingForSpec(fx.memexId, mover.id)).map((p) => [p.milestoneHandle, p.change.kind])).toEqual([[b.handle, "spec_joined"]]);
  });

  it("a move out of a started milestone stays its ask, not B's, after A reaches Done", async () => {
    tagAc(AC(10));
    const [mover, a1, b1] = await specs(3);
    const a = await milestone([mover, a1]);
    const b = await milestone([b1]);
    await applyTagString(board, fx.memexId, mover.id, b.tagString, fx.actor.id);
    await expectPending(a, [["spec_left", mover]]);
    await markDoneDirectly(a);
    expect((await readPendingReasons(fx.memexId, [a.id])).get(a.id)).toEqual([]);
    await expectPending(b, []);
  });

  it("still asks once, on A, after the moved Spec is hard-deleted (spec_id SET NULL on both rows)", async () => {
    tagAc(AC(10));
    // Its own Memex: a hard-deleted Spec's handle can be handed out again (nextSpecHandle is max + 1).
    const del = await seedMilestoneMemex("s593pr-del");
    const delCtx: RequestCtx = { actorUserId: del.actor.id, channel: "rest_ui" };
    const [mover, a1, b1] = await Promise.all([seedSpec(del.memexId), seedSpec(del.memexId), seedSpec(del.memexId)]);
    const a = await milestone([mover, a1], { memex: del });
    const b = await milestone([b1], { memex: del });
    await applyTagString(delCtx, del.memexId, mover.id, b.tagString, del.actor.id);
    await expectPending(a, [["spec_left", mover]], del);
    await expectPending(b, [], del);

    // A hard delete (the purge paths' raw delete; nothing else in the product deletes a Spec).
    await db.delete(documents).where(eq(documents.id, mover.id));
    const rows = await db
      .select({ specId: milestoneEvents.specId })
      .from(milestoneEvents)
      .where(and(eq(milestoneEvents.memexId, del.memexId), eq(milestoneEvents.specHandle, mover.handle)));
    expect(rows.length).toBeGreaterThanOrEqual(2);
    expect(rows.every((r) => r.specId === null)).toBe(true);
    await expectPending(a, [["spec_left", mover]], del);
    await expectPending(b, [], del);
  });

  it("a move there and back again cancels on both milestones", async () => {
    tagAc(AC(10));
    tagAc(AC(9));
    const [mover, a1, b1] = await specs(3);
    const a = await milestone([mover, a1]);
    const b = await milestone([b1]);
    await applyTagStrings(board, fx.memexId, mover.id, [b.tagString], fx.actor.id);
    await applyTagStrings(board, fx.memexId, mover.id, [a.tagString], fx.actor.id);
    await expectPending(a, []);
    await expectPending(b, []);
  });
});

// ── ac-1: any route ──────────────────────────────────────────────────────────

describe("spec-593 ac-1: every route records the change as needing a reason", () => {
  it("board, REST, MCP tag writes and archive each surface as one pending change per Spec", async () => {
    tagAc(AC(1));
    const [byBoard, byMcp, byArchive, stays] = await specs(4);
    const byRest = await seedSpec(fx.memexId);
    const ms = await milestone([byBoard, byMcp, byArchive, stays]);
    await untag(board, ms, byBoard); // the board / Spec page tag picker
    await removeTagString(agent, fx.memexId, byMcp.id, ms.tagString); // MCP spec update tags
    await applyTagStrings({ actorUserId: fx.actor.id, channel: "rest_ui" }, fx.memexId, byRest.id, [ms.tagString], fx.actor.id); // REST tag route
    await archiveDoc(fx.memexId, byArchive.id, board);
    const r = await read(ms);
    expect(r.listCount).toBe(4);
    expect(new Set(r.batch.map((c) => c.specHandle))).toEqual(new Set([byBoard, byMcp, byRest, byArchive].map((s) => s.handle)));
    expect(r.batch.find((c) => c.specHandle === byMcp.handle)!.channel).toBe("mcp");
  });
});

// ── ac-22: not Drift ─────────────────────────────────────────────────────────

describe("spec-593 ac-22: a pending scope change is not a Drift item", () => {
  it("writes no doc_comments row and leaves the Drift inbox as it was", async () => {
    tagAc(AC(22));
    const [spec, other] = await specs(2);
    const ms = await milestone([spec, other]);
    const comments = async () =>
      runWithMemexId(fx.memexId, async () => (await db.select({ n: sql<number>`count(*)::int` }).from(docComments).where(eq(docComments.memexId, fx.memexId)))[0].n);
    const beforeComments = await comments();
    const beforeDrift = await listDriftInbox(fx.memexId);
    await untag(board, ms, spec);
    expect((await read(ms)).listCount).toBe(1);
    expect(await comments()).toBe(beforeComments);
    expect(await listDriftInbox(fx.memexId)).toEqual(beforeDrift);
  });
});

// ── ac-23: changing the tag group ───────────────────────────────────────────

describe("spec-593 ac-23: changing the milestone tag group asks nothing", () => {
  it("records no spec_left / spec_joined and leaves the count where it was", async () => {
    tagAc(AC(23));
    const grp = await seedMilestoneMemex("s593pr-grp");
    const grpCtx: RequestCtx = { actorUserId: grp.actor.id, channel: "rest_ui" };
    const left = await seedSpec(grp.memexId);
    const kept = await seedSpec(grp.memexId);
    const ms = await milestone([left, kept], { memex: grp });
    await removeTagFromDoc(grpCtx, grp.memexId, left.id, ms.tagId);
    const scopeRows = async () =>
      (await db.select({ id: milestoneEvents.id }).from(milestoneEvents).where(and(eq(milestoneEvents.milestoneId, ms.id), sql`${milestoneEvents.kind} IN ('spec_left', 'spec_joined')`))).length;
    const rowsBefore = await scopeRows();
    expect((await read(ms, grp)).listCount).toBe(1);

    await applyMilestoneSettings(grp.memexId, { milestoneTagGroup: "release" }, grpCtx);

    expect(await scopeRows()).toBe(rowsBefore);
    await expectPending(ms, [["spec_left", left]], grp);
    expect((await getMilestone(grp.memexId, ms.id))!.specs.map((s) => s.handle)).toEqual([kept.handle]);
  });
});

// ── ac-25: owner and assignees ───────────────────────────────────────────────

describe("spec-593 ac-25: owner and assignee changes never need a reason", () => {
  it("changing a started milestone's owner and assignees adds nothing, and needs no note", async () => {
    tagAc(AC(25));
    const [spec, other] = await specs(2);
    const ms = await milestone([spec, other]);
    await untag(board, ms, spec);
    expect((await read(ms)).listCount).toBe(1);
    const owner = await updateMilestone(agent, fx.memexId, ms.handle, { ownerUserId: fx.member.id });
    expect(owner.changed).toEqual(["owner"]);
    const people = await updateMilestone(board, fx.memexId, ms.handle, { assigneeUserIds: [fx.actor.id, fx.member.id] });
    expect(people.changed).toEqual(["assignees"]);
    await expectPending(ms, [["spec_left", spec]]);
  });
});
