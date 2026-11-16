// spec-592 t-3 review — the milestone pause's lock order (std-39 cl-2) and its re-plan loop,
// forced deterministically with side connections (spec-pause.races.spec-589's pattern).
//
// The order every pause takes: the Memex's tag-scope advisory lock SHARED first (as a tag
// apply and the archive history hook do), then the milestones row FOR NO KEY UPDATE, then
// the documents rows — the milestone's and the named Specs' — FOR UPDATE in id order (as
// placeSpecs, `milestone order` and 0165 lock documents). Two cases prove it:
//   - the three-way cycle: a tag apply holds a Spec row and waits for the tag-scope lock
//     SHARED; Start holds that lock EXCLUSIVE and waits for the milestones row; a pause that
//     took the milestones row before the tag-scope lock would wait for the Spec row — a
//     deadlock Postgres breaks by killing one of the three;
//   - id order: a pause naming two Specs never holds the higher-id row while it waits for
//     the lower-id one.
// And the re-plan loop: a Spec paused while the pause waited for its locks is skipped, not
// paused twice; a plan overtaken three times gives up with a 409, having written nothing.
//
// Waits are seen through pg_blocking_pids, never guessed with a timer. Fixtures follow
// std-37: a fresh Memex for the file, a milestone per case, the side connection closed in
// afterAll. Made-up names only (std-31).
//
// TAGGED with tagAc → emits to the PROD memex.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, asc, eq } from "drizzle-orm";
import postgres from "postgres";
import { tagAc } from "@memex-ai-ac/vitest";
import { db } from "../../db/connection.js";
import { documents, milestoneEvents, specLifecycleEvents } from "../../db/schema.js";
import { bus, type ChangeEvent } from "../bus.js";
import { ConflictError } from "../../types/errors.js";
import { pauseSpec, type PauseCtx } from "../spec-pause.js";
import { createMilestone, pauseMilestone, startMilestone } from "./index.js";
import { cleanupMilestoneFixtures, linkTag, seedMilestoneMemex, seedSpec, type FixtureSpec, type MilestoneFixtureMemex } from "./__test__/fixtures.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-592/acs/ac-${n}`;
const DEADLOCK = "40P01";

// The independent connections the lock holders and the probes run on (never the pool).
const side = postgres(process.env.DATABASE_URL as string, { max: 4, idle_timeout: 5 });

let fx: MilestoneFixtureMemex;
let ctx: PauseCtx;
let msSeq = 0;
const run = `${process.env.VITEST_POOL_ID ?? "0"}-${Date.now().toString(36)}`;

beforeAll(async () => {
  fx = await seedMilestoneMemex("s592pzlk");
  ctx = { actorUserId: fx.actor.id, actorName: fx.actor.name, channel: "rest_ui" };
});

afterAll(async () => {
  await side.end({ timeout: 5 }).catch(() => {});
  await cleanupMilestoneFixtures();
});

async function milestoneWith(specs: readonly FixtureSpec[]): Promise<{ id: string; handle: string }> {
  msSeq += 1;
  const created = await createMilestone(ctx, fx.memexId, {
    title: `Pause locks ${msSeq}`,
    ownerUserId: fx.actor.id,
    targetDate: "2027-02-01",
    tag: { kind: "new", value: `pause-locks-${run}-${msSeq}` },
  });
  await linkTag(fx.memexId, created.tag.id, specs.map((s) => s.id));
  await startMilestone(ctx, fx.memexId, created.handle);
  return { id: created.id, handle: created.handle };
}

interface Held {
  readonly pid: number;
  readonly conn: postgres.ReservedSql;
  /** COMMIT (a transaction a deadlock aborted rolls back) and hand the connection back. */
  readonly release: () => Promise<void>;
}

/** A side transaction that has run `lock` and holds what it took until release. */
async function hold(lock: (conn: postgres.ReservedSql) => Promise<unknown>): Promise<Held> {
  const conn = await side.reserve();
  await conn`BEGIN`;
  await lock(conn);
  const [{ pid }] = await conn<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
  return {
    pid,
    conn,
    release: async () => {
      try {
        await conn`COMMIT`;
      } finally {
        conn.release();
      }
    },
  };
}

/** The tag-scope advisory lock's key, exactly as tag-binding.ts and tags.ts derive it. */
const tagScopeKey = (memexId: string) => `memex-tag-scope:${memexId}`;

/** Backends queued, directly or transitively, behind any of `holders`. */
async function blockedBehind(holders: readonly number[]): Promise<number> {
  const rows = await side<{ pid: number; blockers: number[] }[]>`
    SELECT pid, pg_blocking_pids(pid) AS blockers
      FROM pg_stat_activity
     WHERE datname = current_database() AND wait_event_type = 'Lock'
  `;
  const behind = new Set<number>(holders);
  let grew = true;
  while (grew) {
    grew = false;
    for (const r of rows) {
      if (!behind.has(r.pid) && r.blockers.some((b) => behind.has(b))) {
        behind.add(r.pid);
        grew = true;
      }
    }
  }
  return behind.size - holders.length;
}

async function waitForBlocked(holders: readonly number[], n = 1, timeoutMs = 10_000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if ((await blockedBehind(holders)) >= n) return;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error(`fewer than ${n} backends queued behind ${holders.join(", ")} after ${timeoutMs}ms`);
}

/** Whether `pid` is waiting on a lock right now. */
async function isWaiting(pid: number): Promise<boolean> {
  const [row] = await side<{ waiting: boolean }[]>`
    SELECT wait_event_type = 'Lock' AS waiting FROM pg_stat_activity WHERE pid = ${pid}`;
  return row?.waiting === true;
}

interface Outcome {
  readonly ok: boolean;
  readonly code?: string;
}

/** `p` as an outcome that never rejects, plus whether it has settled yet. */
function settle(p: Promise<unknown>): { readonly done: Promise<Outcome>; settled: () => boolean } {
  let finished = false;
  const done = p.then(
    (): Outcome => ({ ok: true }),
    (err: unknown): Outcome => {
      const e = err as { code?: string; cause?: { code?: string } };
      return { ok: false, code: e?.cause?.code ?? e?.code };
    },
  );
  void done.then(() => {
    finished = true;
  });
  return { done, settled: () => finished };
}

/** Until `op` has settled or `pid` is queued on a lock, polled. */
async function settledOrWaiting(op: ReturnType<typeof settle>, pid: number): Promise<void> {
  for (let i = 0; i < 500; i += 1) {
    if (op.settled() || (await isWaiting(pid))) return;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error("the side statement neither finished nor queued within 10s");
}

/**
 * Let each side transaction go once its pending statement has settled, until both have:
 * whichever order the locks resolve in (a deadlock victim, or a plain wait), nothing is left
 * holding a lock another one waits on.
 */
async function unwind(sides: ReadonlyArray<{ readonly held: Held; readonly op: ReturnType<typeof settle> }>): Promise<Outcome[]> {
  const outcomes = new Map<Held, Outcome>();
  let open = [...sides];
  while (open.length > 0) {
    await Promise.race(open.map((s) => s.op.done));
    for (const s of open.filter((x) => x.op.settled())) {
      outcomes.set(s.held, await s.op.done);
      await s.held.release();
    }
    open = open.filter((x) => !outcomes.has(x.held));
  }
  return sides.map((s) => outcomes.get(s.held)!);
}

async function pausedAtOf(docId: string): Promise<Date | null> {
  const [row] = await db.select({ pausedAt: documents.pausedAt }).from(documents).where(eq(documents.id, docId));
  return row?.pausedAt ?? null;
}

describe("the milestone pause's lock order (std-39 cl-2)", () => {
  it("forms no deadlock with a tag apply (Spec row, then the tag-scope lock) and Start (that lock, then the milestones row)", async () => {
    tagAc(AC(16));
    tagAc(AC(9));
    const spec = await seedSpec(fx.memexId, { status: "build" });
    const ms = await milestoneWith([spec]);
    const key = tagScopeKey(fx.memexId);

    // The tag apply's first lock: the Spec row, FOR NO KEY UPDATE (tags.ts lockSpecRow).
    const apply = await hold((c) => c`SELECT id FROM documents WHERE id = ${spec.id}::uuid FOR NO KEY UPDATE`);
    // Start's first lock: the tag-scope lock, EXCLUSIVE (lifecycle.ts startMilestone).
    const start = await hold((c) => c`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`);

    const pause = settle(pauseMilestone(fx.memexId, ms.handle, { reason: "Holding for review", specs: [spec.handle] }, ctx));
    await waitForBlocked([apply.pid, start.pid]);

    // Start's second lock: the milestones row (lockMilestone).
    const startTakesMilestone = settle(
      start.conn`SELECT document_id FROM milestones WHERE document_id = ${ms.id}::uuid FOR NO KEY UPDATE`,
    );
    await settledOrWaiting(startTakesMilestone, start.pid);
    // The tag apply's second lock: the tag-scope lock, SHARED (tags.ts lockTagScope).
    const applyTakesScope = settle(apply.conn`SELECT pg_advisory_xact_lock_shared(hashtextextended(${key}, 0))`);

    const [startOutcome, applyOutcome] = await unwind([
      { held: start, op: startTakesMilestone },
      { held: apply, op: applyTakesScope },
    ]);
    const pauseOutcome = await pause.done;

    expect([startOutcome, applyOutcome, pauseOutcome].map((o) => o.code ?? "ok")).not.toContain(DEADLOCK);
    expect([startOutcome, applyOutcome, pauseOutcome]).toEqual([{ ok: true }, { ok: true }, { ok: true }]);
    expect(await pausedAtOf(spec.id)).not.toBeNull();
    expect(await pausedAtOf(ms.id)).not.toBeNull();
  });

  it("locks the named Specs in id order: waiting on the lower id, it holds nothing on the higher", async () => {
    tagAc(AC(16));
    // Two Specs whose handle order is the reverse of their id order, so handle order and id
    // order disagree about which to lock first.
    const pool: FixtureSpec[] = [];
    let pair: [FixtureSpec, FixtureSpec] | null = null;
    while (!pair) {
      pool.push(await seedSpec(fx.memexId, { status: "build" }));
      for (const a of pool) {
        for (const b of pool) {
          const handleFirst = Number(a.handle.slice(5)) < Number(b.handle.slice(5));
          if (handleFirst && a.id > b.id) pair = [a, b]; // a: lower handle, higher id
        }
      }
    }
    const [lowHandle, lowId] = pair;
    const ms = await milestoneWith([lowHandle, lowId]);

    const holder = await hold((c) => c`SELECT id FROM documents WHERE id = ${lowId.id}::uuid FOR UPDATE`);
    const pause = settle(
      pauseMilestone(fx.memexId, ms.handle, { reason: "Holding both", specs: [lowHandle.handle, lowId.handle] }, ctx),
    );
    await waitForBlocked([holder.pid]);

    // The higher-id row is free: the pause has not reached it while it waits on the lower.
    const probe = await side.reserve();
    let higherFree: boolean;
    try {
      await probe`BEGIN`;
      higherFree = await probe`SELECT id FROM documents WHERE id = ${lowHandle.id}::uuid FOR UPDATE NOWAIT`.then(
        () => true,
        () => false,
      );
      await probe`ROLLBACK`;
    } finally {
      probe.release();
    }
    await holder.release();

    expect(await pause.done).toEqual({ ok: true });
    expect(higherFree).toBe(true);
  });
});

describe("the re-plan loop", () => {
  it("skips a Spec paused while the pause waited for its locks: no second journal row, not on the milestone's row", async () => {
    tagAc(AC(16));
    tagAc(AC(9));
    const [s1, s2] = [await seedSpec(fx.memexId, { status: "build" }), await seedSpec(fx.memexId, { status: "build" })];
    const ms = await milestoneWith([s1!, s2!]);
    const events: ChangeEvent[] = [];
    const unsubscribe = bus.subscribe({ memexId: fx.memexId }, (e) => events.push(e));
    try {
      // Hold the milestones row as a concurrent milestone write would: the pause makes its
      // plan (both Specs) from the plain read, then queues for the row.
      const holder = await hold((c) => c`SELECT document_id FROM milestones WHERE document_id = ${ms.id}::uuid FOR NO KEY UPDATE`);
      const pause = pauseMilestone(fx.memexId, ms.handle, { reason: "Pausing both", specs: [s1!.handle, s2!.handle] }, ctx);
      await waitForBlocked([holder.pid]);
      await pauseSpec(fx.memexId, s1!.id, "Paused on its own meanwhile", ctx);
      await holder.release();

      const result = await pause;

      expect(result).toMatchObject({ specs: [s2!.handle], skipped: [s1!.handle] });
      const s1Journal = await db
        .select({ reason: specLifecycleEvents.reason })
        .from(specLifecycleEvents)
        .where(eq(specLifecycleEvents.briefId, s1!.id))
        .orderBy(asc(specLifecycleEvents.createdAt));
      expect(s1Journal).toEqual([{ reason: "Paused on its own meanwhile" }]);
      const [row] = await db
        .select({ toValue: milestoneEvents.toValue })
        .from(milestoneEvents)
        .where(and(eq(milestoneEvents.milestoneId, ms.id), eq(milestoneEvents.kind, "paused")))
        .orderBy(asc(milestoneEvents.createdAt));
      expect(row?.toValue).toEqual({ specs: [s2!.handle] });
      // The pause's bus keys name exactly what it changed: s2, never s1 a second time.
      const pauseKeys = events.filter((e) => e.narrative?.endsWith(`with ${ms.handle}`));
      expect(pauseKeys.map((e) => e.docId)).toEqual([s2!.id]);
    } finally {
      unsubscribe();
    }
  });
});

describe("the re-plan loop's limit", () => {
  it("gives up after three overtaken plans, with a 409 that says nothing was written", async () => {
    tagAc(AC(16));
    const [s1, s2] = [await seedSpec(fx.memexId, { status: "build" }), await seedSpec(fx.memexId, { status: "build" })];
    const ms = await milestoneWith([s1!, s2!]);
    const lockS1 = (c: postgres.ReservedSql) => c`SELECT id FROM documents WHERE id = ${s1!.id}::uuid FOR UPDATE`;

    // Each round: a holder has s1's row, the pause queues on it with its plan made; the next
    // holder queues behind the pause; the holder flips s1's pause and lets go. The pause then
    // sees a plan that is not the one it made, rolls back, plans again, and queues behind
    // the next holder. Three rounds exhaust its attempts.
    let holder = await hold(lockS1);
    const pause = pauseMilestone(fx.memexId, ms.handle, { reason: "Pausing both", specs: [s1!.handle, s2!.handle] }, ctx).catch(
      (e: unknown) => e,
    );
    for (let round = 1; round <= 3; round += 1) {
      await waitForBlocked([holder.pid], 1);
      const next = hold(lockS1);
      await waitForBlocked([holder.pid], 2);
      await holder.conn`UPDATE documents SET paused_at = CASE WHEN paused_at IS NULL THEN clock_timestamp() ELSE NULL END
                         WHERE id = ${s1!.id}::uuid`;
      await holder.release();
      holder = await next;
    }
    const err = await pause;
    await holder.release();

    expect(err).toBeInstanceOf(ConflictError);
    expect((err as Error).message).toContain(`${ms.handle} kept changing`);
    expect((err as Error).message).toContain("nothing was written");
    expect(await pausedAtOf(ms.id)).toBeNull();
    expect(await pausedAtOf(s2!.id)).toBeNull();
    const rows = await db
      .select({ kind: milestoneEvents.kind })
      .from(milestoneEvents)
      .where(and(eq(milestoneEvents.milestoneId, ms.id), eq(milestoneEvents.kind, "paused")));
    expect(rows).toEqual([]);
  });
});
