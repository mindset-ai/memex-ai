// spec-591 t-20 (dec-16 B; issue-2; ac-39, ac-40) — a Spec moved to another Memex leaves
// its milestone with a history row, and arrives untagged.
//
// Before t-20, move_doc re-homed the Spec's document_tags rows (UPDATE … SET memex_id) and
// kept their tag_ids, which belong to the source Memex. Every milestone read scopes links
// by document_tags.memex_id, so the Spec silently left its milestone: no spec_left row,
// gone from Sign off's Specs left, in no bucket of the Done record; and in the target the
// dangling links to the source's tags survived. Now the move removes the Spec's tags through
// the tag service in the move's own transaction (std-55 cl-2, cl-4), which records spec_left
// with the reason "moved to another Memex" and the mover's actor and channel (std-32), and
// 0174's move_doc deletes any link it still meets instead of re-homing it.
//
// Driven through the real move path (moveDoc → move_doc); the milestones are made and
// moved through the milestone services a person uses. Tags are linked with the fixture
// helper (setup, not the code under test).
//
// TAGGED with tagAc → emits to the PROD memex.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { and, eq, sql } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import type { DoneRecord } from "@memex/shared";
import { db, runWithMemexId } from "../db/connection.js";
import { documentTags, documents, memexes, milestoneEvents, orgMemberships, tags } from "../db/schema.js";
import type { RequestCtx } from "./mutate.js";
import { moveDoc } from "./doc-move.js";
import { updateDocStatus } from "./documents.js";
import { applyTagString } from "./tags.js";
import { bus, type ChangeEvent } from "./bus.js";
import {
  addMilestoneAc,
  changeMilestoneStage,
  createMilestone,
  getMarkDoneCheck,
  setMilestoneAcAcceptance,
  startMilestone,
} from "./milestones/index.js";
import { getMilestone, type MilestoneDetail } from "./milestones/reads.js";
import {
  cleanupMilestoneFixtures,
  linkTag,
  seedMilestoneMemex,
  seedSpec,
  seedTag,
  type FixtureSpec,
  type MilestoneFixtureMemex,
} from "./milestones/__test__/fixtures.js";
import { NotFoundError } from "../types/errors.js";

const AC39 = "mindset-prod/memex-building-itself/specs/spec-591/acs/ac-39";
const AC40 = "mindset-prod/memex-building-itself/specs/spec-591/acs/ac-40";
const REASON = "moved to another Memex";
const TARGET = "2027-03-01";

let source: MilestoneFixtureMemex;
let target: MilestoneFixtureMemex;
/** The owner: creates, starts and marks done. */
let ownerCtx: RequestCtx;
/** The mover: a second member, on MCP, so who and how are told apart from the owner's. */
let moverCtx: RequestCtx;

beforeAll(async () => {
  source = await seedMilestoneMemex("s591t20mv");
  target = await seedMilestoneMemex("s591t20mv-to");
  // The mover must be a member of BOTH Memexes (move_doc's own check).
  await db.insert(orgMemberships).values({ userId: source.member.id, orgId: target.orgId, role: "member" });
  ownerCtx = { actorUserId: source.actor.id, channel: "rest_ui" };
  moverCtx = { actorUserId: source.member.id, channel: "mcp" };
});

afterAll(async () => {
  await cleanupMilestoneFixtures();
});

let valueSeq = 0;

async function newMilestone(fx: MilestoneFixtureMemex, label: string, specs: readonly FixtureSpec[]) {
  valueSeq += 1;
  const ms = await createMilestone(ownerCtx, fx.memexId, {
    title: `Move ${label} ${valueSeq}`,
    ownerUserId: fx.actor.id,
    targetDate: TARGET,
    tag: { kind: "new", value: `t20-${label}-${valueSeq}` },
  });
  await linkTag(fx.memexId, ms.tag.id, specs.map((s) => s.id));
  await addMilestoneAc(ownerCtx, fx.memexId, ms.handle, "Orders ship the same day");
  return { id: ms.id, handle: ms.handle, tagId: ms.tag.id };
}

const specLeftRows = (milestoneId: string, specId: string) =>
  db
    .select()
    .from(milestoneEvents)
    .where(
      and(
        eq(milestoneEvents.milestoneId, milestoneId),
        eq(milestoneEvents.specId, specId),
        eq(milestoneEvents.kind, "spec_left"),
      ),
    );

async function read(fx: MilestoneFixtureMemex, id: string): Promise<MilestoneDetail> {
  const m = await getMilestone(fx.memexId, id);
  expect(m).not.toBeNull();
  return m as MilestoneDetail;
}

async function finish(fx: MilestoneFixtureMemex, spec: FixtureSpec) {
  await updateDocStatus(fx.memexId, spec.id, "verify", { ctx: ownerCtx });
  await updateDocStatus(fx.memexId, spec.id, "done", { ctx: ownerCtx });
}

/** The one spec_left row a move must write, attributed to the mover. */
function expectMoveRow(rows: Array<typeof milestoneEvents.$inferSelect>, spec: FixtureSpec, memexId: string) {
  expect(rows).toHaveLength(1);
  expect(rows[0]).toEqual(
    expect.objectContaining({
      memexId,
      specId: spec.id,
      specHandle: spec.handle,
      kind: "spec_left",
      reason: REASON,
      actorUserId: source.member.id,
      actorName: source.member.name,
      channel: "mcp",
    }),
  );
}

describe("moving a milestone's member Spec to another Memex records it leaving (ac-39)", () => {
  it.each(["plan", "in_progress"] as const)(
    "a milestone in %s: one spec_left row with the reason and the mover's actor and channel",
    async (stage) => {
      tagAc(AC39);
      const kept = await seedSpec(source.memexId, { status: "build" });
      const leaving = await seedSpec(source.memexId, { status: "build" });
      const ms = await newMilestone(source, stage, [kept, leaving]);
      if (stage === "in_progress") await startMilestone(ownerCtx, source.memexId, ms.handle);

      await moveDoc(source.memexId, leaving.id, target.memexId, moverCtx);

      expectMoveRow(await specLeftRows(ms.id, leaving.id), leaving, source.memexId);
      const members = (await read(source, ms.id)).specs.map((s) => s.handle);
      expect(members).toEqual([kept.handle]);
    },
  );

  it("a milestone in Sign off: gone from Specs left, no longer holds Mark done, and the Done record lists it as removed", async () => {
    tagAc(AC39);
    const kept = await seedSpec(source.memexId, { status: "build" });
    const leaving = await seedSpec(source.memexId, { status: "build" });
    const ms = await newMilestone(source, "signoff", [kept, leaving]);
    await startMilestone(ownerCtx, source.memexId, ms.handle);
    await finish(source, kept);
    await changeMilestoneStage(ownerCtx, source.memexId, ms.handle, "sign_off");
    await setMilestoneAcAcceptance(ownerCtx, source.memexId, ms.handle, 1, { kind: "accept" });

    // Before: the not-Done Spec is a leftover and holds Mark done.
    expect((await read(source, ms.id)).signOff!.leftovers.map((s) => s.handle)).toEqual([leaving.handle]);
    const before = await getMarkDoneCheck(source.memexId, ms.handle);
    expect(before.specsNotDone.map((s) => s.handle)).toEqual([leaving.handle]);
    expect(before.ready).toBe(false);

    await moveDoc(source.memexId, leaving.id, target.memexId, moverCtx);

    expectMoveRow(await specLeftRows(ms.id, leaving.id), leaving, source.memexId);
    const signOff = (await read(source, ms.id)).signOff!;
    expect(signOff.leftovers).toEqual([]);
    expect(signOff.outOfScope.map((o) => ({ handle: o.handle, title: o.title, kind: o.kind, reason: o.reason }))).toEqual([
      { handle: leaving.handle, title: `fixture ${leaving.handle}`, kind: "removed", reason: REASON },
    ]);
    const after = await getMarkDoneCheck(source.memexId, ms.handle);
    expect(after.specsNotDone).toEqual([]);
    expect(after.ready).toBe(true);

    const res = await changeMilestoneStage(ownerCtx, source.memexId, ms.handle, "done");
    const record = res.doneRecord as DoneRecord;
    expect(record.removed).toEqual([
      // Its documents row is the target's now: named by what the spec_left row recorded.
      { id: leaving.id, handle: leaving.handle, title: `fixture ${leaving.handle}`, reason: REASON, by: source.member.name },
    ]);
    expect(record.delivered.map((d) => d.handle)).toEqual([kept.handle]);
  });

  it("a Spec Done before Start that joined after Start and then moved away is in no bucket (spec-590 dec-2)", async () => {
    tagAc(AC39);
    const kept = await seedSpec(source.memexId, { status: "build" });
    const ms = await newMilestone(source, "dbs", [kept]);
    await startMilestone(ownerCtx, source.memexId, ms.handle);
    // Done long before Start, joined after it: shown, never counted, never "removed".
    const early = await seedSpec(source.memexId, { status: "done", doneAt: new Date("2020-01-01T00:00:00Z") });
    await applyTagString(ownerCtx, source.memexId, early.id, `milestone::t20-dbs-${valueSeq}`);
    await moveDoc(source.memexId, early.id, target.memexId, moverCtx);
    await finish(source, kept);
    await changeMilestoneStage(ownerCtx, source.memexId, ms.handle, "sign_off");

    expect((await read(source, ms.id)).signOff!.outOfScope).toEqual([]);
    await setMilestoneAcAcceptance(ownerCtx, source.memexId, ms.handle, 1, { kind: "accept" });
    const record = (await changeMilestoneStage(ownerCtx, source.memexId, ms.handle, "done")).doneRecord as DoneRecord;
    expect(record.removed).toEqual([]);
    expect(record.delivered.map((d) => d.handle)).toEqual([kept.handle]);
  });

  it("emits milestone/spec_left on the SOURCE Memex, naming the Spec by its old handle (std-8)", async () => {
    tagAc(AC39);
    const leaving = await seedSpec(source.memexId, { status: "build" });
    const ms = await newMilestone(source, "bus", [leaving]);
    const seen: ChangeEvent[] = [];
    const unsubscribe = bus.subscribe({}, (event) => {
      if (event.entity === "milestone" && event.docId === ms.id) seen.push(event);
    });
    try {
      await moveDoc(source.memexId, leaving.id, target.memexId, moverCtx);
    } finally {
      unsubscribe();
    }
    expect(seen).toEqual([
      expect.objectContaining({
        memexId: source.memexId,
        action: "spec_left",
        payload: { milestone: ms.handle, specId: leaving.id, spec: leaving.handle },
        channel: "mcp",
        actorUserId: source.member.id,
      }),
    ]);
  });

  it("writes the row with Milestones switched off, as archive does (dec-8)", async () => {
    tagAc(AC39);
    const off = await seedMilestoneMemex("s591t20off");
    await db.insert(orgMemberships).values({ userId: off.member.id, orgId: target.orgId, role: "member" });
    const leaving = await seedSpec(off.memexId, { status: "build" });
    const ms = await createMilestone({ actorUserId: off.actor.id, channel: "rest_ui" }, off.memexId, {
      title: "Switched off",
      ownerUserId: off.actor.id,
      tag: { kind: "new", value: "t20-off" },
    });
    await linkTag(off.memexId, ms.tag.id, [leaving.id]);
    await db.update(memexes).set({ milestonesEnabled: false }).where(eq(memexes.id, off.memexId));

    await moveDoc(off.memexId, leaving.id, target.memexId, { actorUserId: off.member.id, channel: "mcp" });

    const rows = await specLeftRows(ms.id, leaving.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toEqual(
      expect.objectContaining({ reason: REASON, actorUserId: off.member.id, actorName: off.member.name, channel: "mcp" }),
    );
  });

  it("a move move_doc refuses leaves no spec_left row and the tag in place (one transaction)", async () => {
    tagAc(AC39);
    const leaving = await seedSpec(source.memexId, { status: "build" });
    const ms = await newMilestone(source, "refused", [leaving]);
    // The owner is not a member of the target's org: move_doc refuses (MX002 → 404, std-7).
    await expect(moveDoc(source.memexId, leaving.id, target.memexId, ownerCtx)).rejects.toBeInstanceOf(NotFoundError);

    expect(await specLeftRows(ms.id, leaving.id)).toEqual([]);
    const links = await db.select().from(documentTags).where(eq(documentTags.docId, leaving.id));
    expect(links.map((l) => ({ tagId: l.tagId, memexId: l.memexId }))).toEqual([
      { tagId: ms.tagId, memexId: source.memexId },
    ]);
    const [doc] = await db.select({ memexId: documents.memexId }).from(documents).where(eq(documents.id, leaving.id));
    expect(doc.memexId).toBe(source.memexId);
  });
});

/**
 * Backends waiting on a heavyweight lock that `self` holds (board-placement.lock.spec-590's
 * pattern): the stats snapshot is cleared first, and pg_blocking_pids narrows the count to
 * waits on THIS holder, so an unrelated test in the same database is never mistaken for it.
 */
async function waitersOn(self: Pick<typeof db, "execute">): Promise<number> {
  await self.execute(sql`SELECT pg_stat_clear_snapshot()`);
  const rows = (await self.execute(sql`
    SELECT count(*)::int AS n FROM pg_stat_activity
     WHERE datname = current_database()
       AND wait_event_type = 'Lock'
       AND pg_backend_pid() = ANY (pg_blocking_pids(pid))
  `)) as unknown as Array<{ n: number }>;
  return rows[0]?.n ?? 0;
}

/** Poll from `self` until a backend queues behind it; fail if `op` settles first or 10s pass. */
async function untilQueuedBehind(self: Pick<typeof db, "execute">, op: Promise<unknown>): Promise<void> {
  let settled = false;
  op.then(
    () => {
      settled = true;
    },
    () => {
      settled = true;
    },
  );
  for (let i = 0; i < 400; i += 1) {
    if (settled) throw new Error("the move finished without queueing behind the KEY SHARE holder");
    if ((await waitersOn(self)) > 0) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error("the move did not queue on a lock within 10s");
}

describe("the move's row lock (std-39)", () => {
  it("does not deadlock with cutVersion's shape: KEY SHARE on the Spec (an FK insert), then an UPDATE of its row", async () => {
    tagAc(AC39);
    const spec = await seedSpec(source.memexId, { status: "build" });
    await newMilestone(source, "lock", [spec]);
    // The other transaction takes what cutVersion takes, in its order: KEY SHARE on the Spec
    // row (document_versions' FK check), then, once the move is queued behind it, an UPDATE
    // of that row (documents.version). Had the move taken the row FOR NO KEY UPDATE and only
    // then asked for FOR UPDATE (move_doc's lock), each would wait on the other: a deadlock
    // Postgres breaks by aborting one of them.
    let move: Promise<unknown> = Promise.resolve();
    let moveError: unknown = null;
    await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT id FROM documents WHERE id = ${spec.id}::uuid FOR KEY SHARE`);
      move = moveDoc(source.memexId, spec.id, target.memexId, moverCtx).catch((err: unknown) => {
        moveError = err;
      });
      await untilQueuedBehind(tx, move);
      await tx.execute(sql`UPDATE documents SET version = version + 1 WHERE id = ${spec.id}::uuid`);
    });
    await move;
    expect(moveError).toBeNull();
    const [doc] = await db.select({ memexId: documents.memexId }).from(documents).where(eq(documents.id, spec.id));
    expect(doc.memexId).toBe(target.memexId);
  });
});

/** A flat tag (no scope): multi-valued, never a milestone's. */
async function seedFlatTag(memexId: string, value: string): Promise<string> {
  const [row] = await runWithMemexId(memexId, () =>
    db.insert(tags).values({ memexId, scope: null, value }).returning({ id: tags.id }),
  );
  return row.id;
}

/** document_tags rows in either fixture Memex whose memex_id is not their tag's. */
async function crossMemexLinks(memexIds: readonly string[]) {
  return (await db.execute(sql`
    SELECT dt.document_id, dt.memex_id AS link_memex, t.memex_id AS tag_memex
      FROM document_tags dt
      JOIN tags t ON t.id = dt.tag_id
     WHERE dt.memex_id <> t.memex_id
       AND (dt.memex_id IN (${sql.join(memexIds.map((m) => sql`${m}::uuid`), sql`, `)})
            OR t.memex_id IN (${sql.join(memexIds.map((m) => sql`${m}::uuid`), sql`, `)}))`)) as unknown as unknown[];
}

describe("a Spec moved to another Memex arrives untagged (ac-40)", () => {
  it("a Spec carrying ordinary tags and a milestone tag has no document_tags rows after the move", async () => {
    tagAc(AC40);
    const spec = await seedSpec(source.memexId, { status: "build" });
    const ms = await newMilestone(source, "untag", [spec]);
    const flat = await seedFlatTag(source.memexId, `label-${valueSeq}`);
    const scoped = await seedTag(source.memexId, `team-${valueSeq}`, "team");
    await linkTag(source.memexId, flat, [spec.id]);
    await linkTag(source.memexId, scoped, [spec.id]);
    expect(await db.select().from(documentTags).where(eq(documentTags.docId, spec.id))).toHaveLength(3);

    await moveDoc(source.memexId, spec.id, target.memexId, moverCtx);

    expect(await db.select().from(documentTags).where(eq(documentTags.docId, spec.id))).toEqual([]);
    expect(await crossMemexLinks([source.memexId, target.memexId])).toEqual([]);
    // The milestone it left still reads it as gone (ac-39 covers the history row).
    expect((await read(source, ms.id)).specs).toEqual([]);
  });

  it("move_doc itself (0174) deletes a document's tag links rather than re-homing them", async () => {
    tagAc(AC40);
    // A plain document with an ordinary tag, moved by the function directly: 0174's DELETE is
    // the database's own guarantee for any caller of move_doc, not only moveDoc.
    const doc = await seedSpec(source.memexId, { status: "build" });
    const flat = await seedTag(source.memexId, `direct-${valueSeq}`, "area");
    await linkTag(source.memexId, flat, [doc.id]);

    await db.execute(sql`
      SELECT new_handle FROM move_doc(${doc.id}::uuid, ${source.memexId}::uuid, ${target.memexId}::uuid,
                                      ${source.member.id}::uuid)`);

    expect(await db.select().from(documentTags).where(eq(documentTags.docId, doc.id))).toEqual([]);
    expect(await crossMemexLinks([source.memexId, target.memexId])).toEqual([]);
    // The tag itself stays in the source Memex's catalogue.
    const [tag] = await db.select({ memexId: tags.memexId }).from(tags).where(eq(tags.id, flat));
    expect(tag.memexId).toBe(source.memexId);
  });
});

// The body that ships is pinned, so a later edit to 0174 (or its revert) cannot drift from
// 0173's move_doc unnoticed: doc-move-covering-links.spec-591's pattern.
describe("0174's move_doc body (dec-16)", () => {
  const STANZA_START = "  -- spec-591 dec-16 (ac-40):";
  const DELETE_LINE = "  DELETE FROM document_tags WHERE document_id = p_doc_id;\n";
  const UPDATE_LINE = "  UPDATE document_tags SET memex_id = p_to_memex_id WHERE document_id   = p_doc_id;\n";
  const MIGRATION_0173 = "../../drizzle/0173_spec591_move_doc_covering_links.sql";
  const MIGRATION_0174 = "../../drizzle/0174_spec591_move_doc_drops_tags.sql";
  const REVERT_0174 = "../../drizzle/reverts/0174_spec591_move_doc_drops_tags.revert.sql";

  const moveDocBlock = (path: string) => {
    const text = readFileSync(resolve(__dirname, path), "utf8").replace(/\r\n/g, "\n");
    const start = text.indexOf("CREATE OR REPLACE FUNCTION move_doc(");
    const terminator = "\n$" + "$;"; // the dollar-quote close, spelled so no tool collapses "$$"
    const end = text.indexOf(terminator, start);
    expect(start, path).toBeGreaterThanOrEqual(0);
    expect(end, path).toBeGreaterThan(start);
    return text.slice(start, end + terminator.length);
  };

  it("the revert restores 0173's move_doc exactly", () => {
    tagAc(AC40);
    expect(moveDocBlock(REVERT_0174)).toBe(moveDocBlock(MIGRATION_0173));
  });

  it("0174's move_doc is 0173's with the document_tags UPDATE swapped for a DELETE, plus the dec-16 stanza", () => {
    tagAc(AC40);
    const block = moveDocBlock(MIGRATION_0174);
    const start = block.indexOf(STANZA_START);
    const end = block.indexOf(DELETE_LINE);
    expect(start).toBeGreaterThan(0);
    expect(end).toBeGreaterThan(start);
    expect(block).not.toContain("UPDATE document_tags");
    const without = block.slice(0, start) + UPDATE_LINE + block.slice(end + DELETE_LINE.length);
    expect(without).toBe(moveDocBlock(MIGRATION_0173));
  });

  it("the revert runs, and puts back the UPDATE (in a rolled-back transaction)", async () => {
    tagAc(AC40);
    const revert = readFileSync(resolve(__dirname, REVERT_0174), "utf8")
      .replace(/^\s*BEGIN\s*;/im, "")
      .replace(/COMMIT\s*;\s*$/im, "");
    class Rollback extends Error {}
    let reverted = "";
    await db
      .transaction(async (tx) => {
        await tx.execute(sql.raw(revert));
        const [fn] = (await tx.execute(sql`SELECT prosrc FROM pg_proc WHERE proname = 'move_doc'`)) as unknown as Array<{
          prosrc: string;
        }>;
        reverted = fn.prosrc;
        throw new Rollback();
      })
      .catch((err) => {
        if (!(err instanceof Rollback)) throw err;
      });
    expect(reverted).toContain("UPDATE document_tags SET memex_id = p_to_memex_id");
    expect(reverted).not.toContain("DELETE FROM document_tags");
  });

  it("the live move_doc deletes the links and no longer re-homes them", async () => {
    tagAc(AC40);
    const [fn] = (await db.execute(sql`SELECT prosrc FROM pg_proc WHERE proname = 'move_doc'`)) as unknown as Array<{
      prosrc: string;
    }>;
    expect(fn.prosrc).toContain("DELETE FROM document_tags WHERE document_id = p_doc_id");
    expect(fn.prosrc).not.toContain("UPDATE document_tags");
  });
});
