// spec-590 t-9 — `milestone order`: a milestone's not-Done Specs re-ordered within the
// board places they already hold. Asserted through the module's public entry point:
// the exact-list refusal (with the current list), keys re-used and never minted,
// outsiders and Done members untouched, placed_* stamped only on the Specs that moved,
// one spec_placement event per call (none for a no-op), the switch and tenancy
// not-founds, and the row-lock mode that keeps this path out of a lock cycle.

import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { boardSeedKey, compareBoardOrder } from "@memex/shared";
import { db } from "../../db/connection.js";
import { documents, memexes } from "../../db/schema.js";
import { bus, type ChangeEvent } from "../bus.js";
import type { RequestCtx } from "../mutate.js";
import { NotFoundError, ValidationError } from "../../types/errors.js";
import { MILESTONES_DISABLED_MESSAGE, archiveMilestone, createMilestone, reorderMilestoneSpecs } from "./index.js";
import {
  cleanupMilestoneFixtures,
  linkTag,
  seedMilestoneMemex,
  seedSpec,
  type FixtureSpec,
  type MilestoneFixtureMemex,
} from "./__test__/fixtures.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-590/acs/ac-${n}`;

let fx: MilestoneFixtureMemex;
let ctx: RequestCtx;
let captured: ChangeEvent[] = [];
let unsubscribe: () => void = () => {};

beforeAll(async () => {
  fx = await seedMilestoneMemex("msord");
  ctx = { actorUserId: fx.actor.id, channel: "rest_ui" };
  unsubscribe = bus.subscribe({ memexId: fx.memexId }, (e) => captured.push(e));
});

afterEach(() => {
  captured = [];
});

afterAll(async () => {
  unsubscribe();
  await cleanupMilestoneFixtures();
});

let valueSeq = 0;

async function refusal(op: Promise<unknown>): Promise<Error> {
  const err = await op.then(
    () => null,
    (e: unknown) => e as Error,
  );
  expect(err, "expected the order to be refused").not.toBeNull();
  return err as Error;
}

interface BoardRow {
  readonly id: string;
  readonly handle: string;
  readonly boardKey: string;
  readonly placedByUserId: string | null;
  readonly placedByName: string | null;
  readonly placedAt: Date | null;
  readonly placedChannel: string | null;
}

/** Every Spec of the Memex in board order (key, then id, by bytes). */
async function board(memexId: string): Promise<BoardRow[]> {
  const rows = await db
    .select({
      id: documents.id,
      handle: documents.handle,
      boardKey: documents.boardKey,
      placedByUserId: documents.placedByUserId,
      placedByName: documents.placedByName,
      placedAt: documents.placedAt,
      placedChannel: documents.placedChannel,
    })
    .from(documents)
    .where(sql`${documents.memexId} = ${memexId} AND ${documents.docType} = 'spec'`);
  return rows.map((r) => ({ ...r, boardKey: r.boardKey as string })).sort(compareBoardOrder);
}

const keysOf = (rows: readonly BoardRow[]) => rows.map((r) => r.boardKey).sort();
const byHandle = (rows: readonly BoardRow[]) => new Map(rows.map((r) => [r.handle, r]));
const handles = (specs: readonly FixtureSpec[]) => specs.map((s) => s.handle);

/**
 * A milestone in its own Memex with, in board order: an outsider, members m1 and m2, an
 * interleaved outsider, a Done member, members m3 and m4, and a trailing outsider.
 */
async function scenario(prefix: string) {
  const memex = await seedMilestoneMemex(prefix);
  const mctx: RequestCtx = { actorUserId: memex.actor.id, channel: "rest_ui" };
  const before = await seedSpec(memex.memexId);
  const m1 = await seedSpec(memex.memexId);
  const m2 = await seedSpec(memex.memexId, { status: "specify" });
  const between = await seedSpec(memex.memexId);
  const done = await seedSpec(memex.memexId, { status: "done", doneAt: new Date("2026-01-05T00:00:00Z") });
  const m3 = await seedSpec(memex.memexId, { status: "specify" });
  const m4 = await seedSpec(memex.memexId);
  const after = await seedSpec(memex.memexId);
  const ms = await createMilestone(mctx, memex.memexId, {
    title: "Order of work",
    ownerUserId: memex.actor.id,
    tag: { kind: "new", value: `order-${++valueSeq}` },
  });
  await linkTag(memex.memexId, ms.tag.id, [m1.id, m2.id, done.id, m3.id, m4.id]);
  return { memex, mctx, ms, before, m1, m2, between, done, m3, m4, after };
}

describe("reorderMilestoneSpecs — a multi-Spec move", () => {
  it("re-assigns the held keys in the new order, stamping and announcing only the Specs that moved", async () => {
    tagAc(AC(5));
    tagAc(AC(34));
    const s = await scenario("msordm");
    const seen: ChangeEvent[] = [];
    const off = bus.subscribe({ memexId: s.memex.memexId }, (e) => seen.push(e));
    const was = await board(s.memex.memexId);
    const wasKey = byHandle(was);
    const held = [s.m1, s.m2, s.m3, s.m4].map((m) => wasKey.get(m.handle)?.boardKey as string);

    const result = await reorderMilestoneSpecs(s.mctx, s.memex.memexId, s.ms.handle, handles([s.m4, s.m1, s.m3, s.m2]));
    off();

    expect(result.handle).toBe(s.ms.handle);
    expect(result.order).toEqual(handles([s.m4, s.m1, s.m3, s.m2]));
    expect(result.moved).toEqual(handles([s.m4, s.m1, s.m2]));

    const now = await board(s.memex.memexId);
    const nowKey = byHandle(now);
    // The held keys, in the new order: m4 takes m1's slot, m1 m2's, m3 keeps its own, m2 m4's.
    expect([s.m4, s.m1, s.m3, s.m2].map((m) => nowKey.get(m.handle)?.boardKey)).toEqual(held);
    // No key minted: the Memex holds exactly the keys it held before.
    expect(keysOf(now)).toEqual(keysOf(was));
    // Outsiders (the interleaved one included) and the Done member keep their keys and slots.
    for (const other of [s.before, s.between, s.done, s.after]) {
      expect(nowKey.get(other.handle)?.boardKey).toBe(wasKey.get(other.handle)?.boardKey);
    }
    expect(now.map((r) => r.handle)).toEqual(handles([s.before, s.m4, s.m1, s.between, s.done, s.m3, s.m2, s.after]));

    // placed_* stamped (std-32) on the moved Specs only.
    for (const moved of [s.m4, s.m1, s.m2]) {
      const row = nowKey.get(moved.handle);
      expect(row?.placedByUserId).toBe(s.memex.actor.id);
      expect(row?.placedByName).toBe(s.memex.actor.name);
      expect(row?.placedChannel).toBe("rest_ui");
      expect(row?.placedAt).toBeInstanceOf(Date);
    }
    for (const still of [s.m3, s.before, s.between, s.done, s.after]) {
      const row = nowKey.get(still.handle);
      expect([row?.placedByUserId, row?.placedByName, row?.placedAt, row?.placedChannel]).toEqual([null, null, null, null]);
    }

    // Exactly one bus event for the whole move: Memex-scoped, no docId, the moved handles.
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({
      memexId: s.memex.memexId,
      entity: "spec_placement",
      action: "updated",
      payload: { handles: handles([s.m4, s.m1, s.m2]) },
      channel: "rest_ui",
    });
    expect(seen[0].docId).toBeUndefined();
  });

  it("is last-write-wins: a second order over the first applies with no version check", async () => {
    tagAc(AC(34));
    const s = await scenario("msordl");
    await reorderMilestoneSpecs(s.mctx, s.memex.memexId, s.ms.handle, handles([s.m4, s.m3, s.m2, s.m1]));
    const second = await reorderMilestoneSpecs(s.mctx, s.memex.memexId, s.ms.handle, handles([s.m2, s.m4, s.m1, s.m3]));
    expect(second.order).toEqual(handles([s.m2, s.m4, s.m1, s.m3]));
    const now = (await board(s.memex.memexId)).map((r) => r.handle);
    expect(now).toEqual(handles([s.before, s.m2, s.m4, s.between, s.done, s.m1, s.m3, s.after]));
  });

  it("writes and emits nothing when the list is already the order", async () => {
    tagAc(AC(34));
    const s = await scenario("msordn");
    const seen: ChangeEvent[] = [];
    const off = bus.subscribe({ memexId: s.memex.memexId }, (e) => seen.push(e));
    const was = await board(s.memex.memexId);

    const result = await reorderMilestoneSpecs(s.mctx, s.memex.memexId, s.ms.handle, handles([s.m1, s.m2, s.m3, s.m4]));
    off();

    expect(result.moved).toEqual([]);
    expect(result.order).toEqual(handles([s.m1, s.m2, s.m3, s.m4]));
    expect(await board(s.memex.memexId)).toEqual(was);
    expect(seen).toEqual([]);
  });

  it("a milestone with no Specs to order accepts the empty list as a no-op", async () => {
    tagAc(AC(34));
    const ms = await createMilestone(ctx, fx.memexId, {
      title: "Empty",
      ownerUserId: fx.actor.id,
      tag: { kind: "new", value: `order-${++valueSeq}` },
    });
    captured = [];
    const result = await reorderMilestoneSpecs(ctx, fx.memexId, ms.handle, []);
    expect(result).toMatchObject({ handle: ms.handle, order: [], moved: [] });
    expect(captured.filter((e) => e.entity === "spec_placement")).toEqual([]);
  });
});

describe("reorderMilestoneSpecs — the exact-list check", () => {
  it("refuses a missing, extra, duplicate or Done Spec, showing the current list, and writes nothing", async () => {
    tagAc(AC(5));
    tagAc(AC(34));
    const s = await scenario("msordx");
    const seen: ChangeEvent[] = [];
    const off = bus.subscribe({ memexId: s.memex.memexId }, (e) => seen.push(e));
    const was = await board(s.memex.memexId);
    const current = `Current order: ${handles([s.m1, s.m2, s.m3, s.m4]).join(", ")}`;

    const lists: Array<readonly string[]> = [
      handles([s.m2, s.m1, s.m3]), // missing m4
      handles([s.m2, s.m1, s.m3, s.m4, s.between]), // an outsider
      handles([s.m2, s.m1, s.m3, s.m4, s.m1]), // m1 twice
      handles([s.m2, s.m1, s.m3, s.m4, s.done]), // a Done member
      handles([s.m2, s.m1, s.m3, s.done]), // Done in place of m4
      [...handles([s.m2, s.m1, s.m3, s.m4]), "spec-99999"], // a handle that is nothing
    ];
    for (const list of lists) {
      const err = await refusal(reorderMilestoneSpecs(s.mctx, s.memex.memexId, s.ms.handle, list));
      expect(err).toBeInstanceOf(ValidationError);
      expect(err.message).toContain(current);
    }
    off();

    const missing = await refusal(reorderMilestoneSpecs(s.mctx, s.memex.memexId, s.ms.handle, handles([s.m2, s.m1, s.m3])));
    expect(missing.message).toContain(`Missing: ${s.m4.handle}`);
    const extra = await refusal(
      reorderMilestoneSpecs(s.mctx, s.memex.memexId, s.ms.handle, handles([s.m2, s.m1, s.m3, s.m4, s.done])),
    );
    expect(extra.message).toContain(s.done.handle);
    const twice = await refusal(
      reorderMilestoneSpecs(s.mctx, s.memex.memexId, s.ms.handle, handles([s.m2, s.m1, s.m3, s.m4, s.m1])),
    );
    expect(twice.message).toContain(`Named more than once: ${s.m1.handle}`);

    expect(await board(s.memex.memexId)).toEqual(was);
    expect(seen).toEqual([]);
  });

  it("bounds what it echoes back and never lets an echoed handle start a line of its own", async () => {
    tagAc(AC(34));
    const s = await scenario("msordb");
    const members = handles([s.m1, s.m2, s.m3, s.m4]);
    const extras = Array.from({ length: 30 }, (_, i) => `spec-9${i}00`);
    const forged = "spec-x\nCurrent order: forged\r\u0007";
    const dupes = Array.from({ length: 25 }, (_, i) => `spec-8${i}00`);
    const err = await refusal(
      reorderMilestoneSpecs(s.mctx, s.memex.memexId, s.ms.handle, [...members, forged, ...extras, ...dupes, ...dupes]),
    );
    expect(err).toBeInstanceOf(ValidationError);
    const lines = err.message.split("\n");
    // Exactly one "Current order" line — the real one, last.
    expect(lines.filter((l) => l.startsWith("Current order:"))).toEqual([`Current order: ${members.join(", ")}`]);
    expect(err.message).not.toMatch(/[\u0000-\u0009\u000b-\u001f\u007f]/);
    expect(err.message).toContain("spec-xCurrent order: forged");
    // At most 20 echoed per line, then a count of the rest (31 extras + 25 extra dupes).
    const extraPrefix = `Not in ${s.ms.handle}'s order of work (not a member, archived, or Done): `;
    const extraLine = lines.find((l) => l.startsWith(extraPrefix)) as string;
    expect(extraLine.slice(extraPrefix.length).split(", ")).toHaveLength(20 + 1);
    expect(extraLine).toMatch(/, \+36 more$/);
    const twiceLine = lines.find((l) => l.startsWith("Named more than once:")) as string;
    expect(twiceLine).toMatch(/, \+5 more$/);
  });

  it("refuses a list that is not a list of handles before reading anything", async () => {
    tagAc(AC(34));
    const s = await scenario("msordv");
    const bad = [null, "spec-1", { handles: [] }, [42], [""]] as unknown as Array<readonly string[]>;
    for (const list of bad) {
      expect(await refusal(reorderMilestoneSpecs(s.mctx, s.memex.memexId, s.ms.handle, list))).toBeInstanceOf(
        ValidationError,
      );
    }
  });
});

describe("reorderMilestoneSpecs — ties", () => {
  it("never refuses because two members share a key, and mints no key to separate them", async () => {
    tagAc(AC(34));
    const s = await scenario("msordt");
    // Two members tied on one key, as concurrent placements can leave them (spec-455 dec-1).
    const tied = (await board(s.memex.memexId)).find((r) => r.handle === s.m3.handle)?.boardKey as string;
    await db.update(documents).set({ boardKey: tied }).where(eq(documents.id, s.m4.id));
    const was = await board(s.memex.memexId);
    const [first, second] = [s.m3, s.m4].sort((x, y) => (x.id < y.id ? -1 : 1));

    // Swapping the tied pair: both keep the shared key, so the board still orders them
    // by id — the result reports the order the board now shows.
    const result = await reorderMilestoneSpecs(
      s.mctx,
      s.memex.memexId,
      s.ms.handle,
      handles([s.m2, s.m1, second, first]),
    );
    expect(result.order).toEqual(handles([s.m2, s.m1, first, second]));
    expect(result.moved).toEqual(handles([s.m2, s.m1]));
    expect(keysOf(await board(s.memex.memexId))).toEqual(keysOf(was));
  });
});

describe("reorderMilestoneSpecs — not found", () => {
  it("an absent, archived or other Memex's milestone is the same not-found", async () => {
    tagAc(AC(34));
    const s = await scenario("msordf");
    const other = await scenario("msordo");
    const list = handles([s.m1, s.m2, s.m3, s.m4]);

    const absent = await refusal(reorderMilestoneSpecs(s.mctx, s.memex.memexId, "ms-9999", list));
    expect(absent).toBeInstanceOf(NotFoundError);
    expect(absent.message).toBe("Milestone ms-9999 not found");

    // `other` holds a milestone with the same handle; asking for it from s's Memex with
    // other's Specs reaches only s's own milestone — and from a Memex with none, nothing.
    expect(other.ms.handle).toBe(s.ms.handle);
    const otherList = handles([other.m2, other.m1, other.m3, other.m4]);
    const sameHandle = await refusal(reorderMilestoneSpecs(s.mctx, s.memex.memexId, other.ms.handle, otherList));
    expect(sameHandle).toBeInstanceOf(ValidationError);
    expect(sameHandle.message).toContain(`Current order: ${list.join(", ")}`);
    const empty = await seedMilestoneMemex("msorde");
    const emptyCtx: RequestCtx = { actorUserId: empty.actor.id, channel: "rest_ui" };
    const cross = await refusal(
      reorderMilestoneSpecs(emptyCtx, empty.memexId, other.ms.handle, otherList),
    );
    expect(cross).toBeInstanceOf(NotFoundError);
    expect(cross.message).toBe(`Milestone ${other.ms.handle} not found`);
    expect((await board(other.memex.memexId)).map((r) => r.handle)).toEqual(
      handles([other.before, other.m1, other.m2, other.between, other.done, other.m3, other.m4, other.after]),
    );

    await archiveMilestone(s.mctx, s.memex.memexId, s.ms.handle, "Archived in a test");
    // spec-599 ac-17: the caller can read this Memex, so an archived milestone says so.
    const archived = await refusal(reorderMilestoneSpecs(s.mctx, s.memex.memexId, s.ms.handle, list));
    expect(archived).toMatchObject({ code: "milestone_archived", message: `${s.ms.handle} is archived. Restore it to change it.` });
  });

  it("is refused with the Milestones-off sentence while the switch is off, writing nothing", async () => {
    tagAc(AC(34));
    const s = await scenario("msords");
    await db.update(memexes).set({ milestonesEnabled: false }).where(eq(memexes.id, s.memex.memexId));
    const was = await board(s.memex.memexId);
    const err = await refusal(
      reorderMilestoneSpecs(s.mctx, s.memex.memexId, s.ms.handle, handles([s.m4, s.m3, s.m2, s.m1])),
    );
    expect(err).toBeInstanceOf(NotFoundError);
    expect(err.message).toBe(MILESTONES_DISABLED_MESSAGE);
    expect(await board(s.memex.memexId)).toEqual(was);
  });
});

/**
 * Backends other than `self` waiting on a heavyweight lock in this database. The stats
 * snapshot is cleared first: pg_stat_activity is otherwise frozen for the rest of the
 * calling transaction at its first read, and a poll from inside one would never change.
 */
async function lockWaiters(self: Pick<typeof db, "execute">): Promise<number> {
  await self.execute(sql`SELECT pg_stat_clear_snapshot()`);
  const rows = (await self.execute(sql`
    SELECT count(*)::int AS n FROM pg_stat_activity
     WHERE datname = current_database() AND wait_event_type = 'Lock' AND pid <> pg_backend_pid()
  `)) as unknown as Array<{ n: number }>;
  return rows[0]?.n ?? 0;
}

/**
 * Race `op` against a lock wait, decided by polling pg_stat_activity from `self` (the
 * connection holding the lock), not by a timer: "settled" when `op` finished without
 * queueing, "waiting" as soon as another backend is seen waiting on a lock.
 */
async function settledOrWaiting(self: Pick<typeof db, "execute">, op: Promise<unknown>): Promise<"settled" | "waiting"> {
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
    if (settled) return "settled";
    if ((await lockWaiters(self)) > 0) return "waiting";
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error("the order neither finished nor queued on a lock within 10s");
}

describe("reorderMilestoneSpecs — locks (std-39)", () => {
  it("does not wait on a KEY SHARE lock on a member row (the lock a milestone create's FK checks take)", async () => {
    tagAc(AC(34));
    const s = await scenario("msordk");
    // Hold KEY SHARE on a member in another transaction while the order runs. FOR UPDATE
    // would queue behind it (and could close a cycle through createMilestone, which holds
    // the tag-scope lock while its FK checks take KEY SHARE on Specs); FOR NO KEY UPDATE
    // does not.
    let order: Promise<unknown> = Promise.resolve();
    const outcome = await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT id FROM documents WHERE id = ${s.m1.id}::uuid FOR KEY SHARE`);
      order = reorderMilestoneSpecs(s.mctx, s.memex.memexId, s.ms.handle, handles([s.m2, s.m1, s.m3, s.m4]));
      // Commit either way: a queued order then finishes before the assertions and cleanup.
      return settledOrWaiting(tx, order);
    });
    await order;
    expect(outcome).toBe("settled");
    expect((await board(s.memex.memexId)).map((r) => r.handle)).toEqual(
      handles([s.before, s.m2, s.m1, s.between, s.done, s.m3, s.m4, s.after]),
    );
  });

  it("queues behind the tag path's row lock and re-checks the list once it has it", async () => {
    tagAc(AC(34));
    const s = await scenario("msordr");
    // tx A stands in for a tag write: it holds m1's row FOR NO KEY UPDATE (lockSpecRow),
    // and while it holds it m1 leaves the order of work (here, by going Done). The order,
    // started meanwhile, must wait for that row, then see the change and refuse with the
    // list as it now stands — not write a key onto a Spec that is no longer in its order.
    let order: Promise<unknown> = Promise.resolve();
    await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT id FROM documents WHERE id = ${s.m1.id}::uuid FOR NO KEY UPDATE`);
      order = reorderMilestoneSpecs(s.mctx, s.memex.memexId, s.ms.handle, handles([s.m2, s.m1, s.m3, s.m4]));
      expect(await settledOrWaiting(tx, order)).toBe("waiting");
      await tx.execute(
        sql`UPDATE documents SET status = 'done', status_changed_at = now() WHERE id = ${s.m1.id}::uuid`,
      );
    });
    const err = await refusal(order);
    expect(err).toBeInstanceOf(ValidationError);
    expect(err.message).toContain(`Current order: ${handles([s.m2, s.m3, s.m4]).join(", ")}`);
    const now = byHandle(await board(s.memex.memexId));
    expect(now.get(s.m1.handle)?.placedAt).toBeNull();
    expect(now.get(s.m2.handle)?.placedAt).toBeNull();
  });

  it("rolls back when the UPDATE does not land on every Spec it planned to move", async () => {
    tagAc(AC(34));
    const s = await scenario("msordu");
    const was = await board(s.memex.memexId);
    // Fault injection: a trigger that silently skips m1's update, so the write lands on
    // fewer rows than planned. Scoped to one row id, and dropped before the test ends.
    const fn = `ms_order_skip_${s.m1.id.replace(/-/g, "")}`;
    await db.execute(
      sql.raw(`CREATE FUNCTION ${fn}() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN IF OLD.id = '${s.m1.id}'::uuid THEN RETURN NULL; END IF; RETURN NEW; END $$`),
    );
    await db.execute(sql.raw(`CREATE TRIGGER ${fn} BEFORE UPDATE ON documents FOR EACH ROW EXECUTE FUNCTION ${fn}()`));
    try {
      const err = await refusal(
        reorderMilestoneSpecs(s.mctx, s.memex.memexId, s.ms.handle, handles([s.m2, s.m1, s.m3, s.m4])),
      );
      expect(err.message).toContain("rolled back");
    } finally {
      await db.execute(sql.raw(`DROP TRIGGER IF EXISTS ${fn} ON documents`));
      await db.execute(sql.raw(`DROP FUNCTION IF EXISTS ${fn}()`));
    }
    // Nothing landed: m2 (which the trigger let through) was rolled back with the rest.
    expect(await board(s.memex.memexId)).toEqual(was);
  });

  it("a compaction that commits while the order waits is the one it re-orders: no pre-compaction key is written (spec-455 t-9)", async () => {
    tagAc(AC(34));
    const s = await scenario("msordc");
    // tx A is a compacting Spec insert, stood in for by what 0165's trigger does: the
    // Memex's advisory lock EXCLUSIVE, then board_key_compact, which locks every Spec row
    // in id order and rewrites every key to a short seed, the board order unchanged. The
    // order starts meanwhile: its preview reads the OLD keys, then it must wait for the
    // rows and plan from the keys the compaction left — never write an old key back
    // among the new ones (the race spec-455 t-9 closed for placeSpecs).
    let op: Promise<unknown> = Promise.resolve();
    const rewritten = await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(board_key_lock_id(${s.memex.memexId}::uuid))`);
      const [row] = (await tx.execute(
        sql`SELECT board_key_compact(${s.memex.memexId}::uuid) AS n`,
      )) as unknown as Array<{ n: number }>;
      op = reorderMilestoneSpecs(s.mctx, s.memex.memexId, s.ms.handle, handles([s.m4, s.m3, s.m2, s.m1]));
      expect(await settledOrWaiting(tx, op)).toBe("waiting");
      return row.n;
    });
    await op;
    // Precondition: the compaction really did replace keys the order had already read.
    expect(rewritten).toBeGreaterThan(0);
    const now = await board(s.memex.memexId);
    // Exactly the compacted keys (positions 1..8 as seeds): nothing minted, nothing stale.
    expect(keysOf(now)).toEqual([1, 2, 3, 4, 5, 6, 7, 8].map((n) => boardSeedKey(n)).sort());
    expect(now.map((r) => r.handle)).toEqual(
      handles([s.before, s.m4, s.m3, s.between, s.done, s.m2, s.m1, s.after]),
    );
  });
});
