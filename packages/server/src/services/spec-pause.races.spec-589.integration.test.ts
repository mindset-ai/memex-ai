// spec-589 t-1 review (MEDIUM-1, LOW-1) — racing pause acts on one Spec, forced
// deterministically with a second connection.
//
// The record must read in the order the acts COMMITTED. A journal stamped with now()
// (the transaction's start) can disagree with that order: an act that began first but
// took the Spec row second is written as the earlier one, so a proceed could survive a
// re-pause that committed after it, or paused_at could be set while the journal reads
// closed. Each act therefore takes the Spec row lock first and stamps ONE time after
// it (clock_timestamp()), used for both paused_at and the journal row.
//
// How the races are forced (no timing guesses): a side connection holds the Spec row
// FOR UPDATE, or holds `documents` in SHARE ROW EXCLUSIVE mode (which lets a row lock
// through but stops the UPDATE behind it); the acts are seen queued via
// pg_blocking_pids before it lets go. Fixtures follow std-37: a fresh Memex for the
// file, one Spec per case, the side connection closed in afterAll.
//
// TAGGED with tagAc → emits to the PROD memex.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { asc, eq } from "drizzle-orm";
import postgres from "postgres";
import { tagAc } from "@memex-ai-ac/vitest";
import { db } from "../db/connection.js";
import { documents, specLifecycleEvents } from "../db/schema.js";
import { bus, type ChangeEvent } from "./bus.js";
import {
  hasPauseOverride,
  pauseSpec,
  proceedPausedSpec,
  unpauseSpec,
  type PauseActResult,
  type PauseCtx,
} from "./spec-pause.js";
import {
  cleanupMilestoneFixtures,
  seedMilestoneMemex,
  seedSpec,
  type MilestoneFixtureMemex,
} from "./milestones/__test__/fixtures.js";

const AC_12 = "mindset-prod/memex-building-itself/specs/spec-589/acs/ac-12";

// The independent connection the lock holder and the probes run on (never the pool).
const side = postgres(process.env.DATABASE_URL as string, { max: 3, idle_timeout: 5 });

let fx: MilestoneFixtureMemex;
let actorCtx: PauseCtx;
let memberCtx: PauseCtx;

beforeAll(async () => {
  fx = await seedMilestoneMemex("pauserace", { enabled: false });
  actorCtx = { actorUserId: fx.actor.id, channel: "mcp" };
  memberCtx = { actorUserId: fx.member.id, channel: "rest_ui" };
});

afterAll(async () => {
  await side.end({ timeout: 5 }).catch(() => {});
  await cleanupMilestoneFixtures();
});

interface Held {
  readonly pid: number;
  readonly conn: postgres.ReservedSql;
  readonly release: () => Promise<void>;
}

/** A side transaction that has run `lockSql` and holds what it took until release. */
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

const holdSpecRow = (specId: string) =>
  hold((c) => c`SELECT id FROM documents WHERE id = ${specId}::uuid FOR UPDATE`);

/** Wait until `n` backends are queued, directly or transitively, behind `holderPid`. */
async function waitForBlocked(holderPid: number, n: number, timeoutMs = 10_000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const rows = await side<{ pid: number; blockers: number[] }[]>`
      SELECT pid, pg_blocking_pids(pid) AS blockers
        FROM pg_stat_activity
       WHERE datname = current_database() AND wait_event_type = 'Lock'
    `;
    const behind = new Set<number>([holderPid]);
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
    if (behind.size - 1 >= n) return;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error(`waitForBlocked: fewer than ${n} backends blocked behind ${holderPid} after ${timeoutMs}ms`);
}

async function journal(docId: string) {
  return db
    .select()
    .from(specLifecycleEvents)
    .where(eq(specLifecycleEvents.briefId, docId))
    .orderBy(asc(specLifecycleEvents.createdAt));
}

async function pausedAtOf(docId: string): Promise<Date | null> {
  const [row] = await db.select({ pausedAt: documents.pausedAt }).from(documents).where(eq(documents.id, docId));
  return row?.pausedAt ?? null;
}

/** Start `act`, and push `label` onto `order` when it commits (resolves). */
function tracked(order: string[], label: string, act: Promise<PauseActResult>): Promise<PauseActResult> {
  const p = act.then((r) => {
    order.push(label);
    return r;
  });
  p.catch(() => {});
  return p;
}

describe("spec-589 t-1 — each act is stamped after it holds the Spec row", () => {
  const acts: Array<{ name: string; paused: boolean; run: (id: string) => Promise<PauseActResult> }> = [
    { name: "pause", paused: false, run: (id) => pauseSpec(fx.memexId, id, "stamped after the lock", actorCtx) },
    { name: "proceed", paused: true, run: (id) => proceedPausedSpec(fx.memexId, id, "stamped after the lock", actorCtx) },
    { name: "unpause", paused: true, run: (id) => unpauseSpec(fx.memexId, id, "stamped after the lock", actorCtx) },
  ];

  for (const act of acts) {
    it(`${act.name}: its journal row is no earlier than the moment the row lock was released`, async () => {
      tagAc(AC_12);
      const spec = await seedSpec(fx.memexId);
      if (act.paused) await pauseSpec(fx.memexId, spec.id, "parked", actorCtx);

      const holder = await holdSpecRow(spec.id);
      let pending: Promise<PauseActResult> | undefined;
      let releasedAt: Date;
      try {
        pending = act.run(spec.id);
        pending.catch(() => {});
        await waitForBlocked(holder.pid, 1);
        // The act's transaction has begun and is waiting; let real time pass so a
        // transaction-start stamp would be visibly earlier than the release.
        await new Promise((r) => setTimeout(r, 60));
        [{ t: releasedAt }] = await side<{ t: Date }[]>`SELECT clock_timestamp() AS t`;
      } finally {
        await holder.release();
      }
      const out = (await pending)!;

      expect(out.event!.createdAt.getTime()).toBeGreaterThanOrEqual(releasedAt!.getTime());
      if (act.name === "pause") {
        // ONE stamp: the first pause's paused_at IS its journal row's time.
        expect((await pausedAtOf(spec.id))?.getTime()).toBe(out.event!.createdAt.getTime());
      }
    });
  }
});

describe("spec-589 t-1 — racing acts are journaled in commit order", () => {
  it("a re-pause that began first is journaled in the order it commits, and the override follows that order", async () => {
    tagAc(AC_12);
    const spec = await seedSpec(fx.memexId);
    await pauseSpec(fx.memexId, spec.id, "parked", actorCtx);

    // SHARE ROW EXCLUSIVE on documents admits a row lock (ROW SHARE) but stops an
    // UPDATE (ROW EXCLUSIVE). The re-pause begins first and stops behind it; the
    // proceed begins later. Had the re-pause taken its UPDATE as its first lock and
    // been stamped at transaction start, the proceed would slip past it, commit first,
    // and still read as the LATER act — an override surviving a re-pause that
    // committed after it. Whatever order the locks allow, the journal must match it.
    const holder = await hold((c) => c`LOCK TABLE documents IN SHARE ROW EXCLUSIVE MODE`);
    const order: string[] = [];
    let repause: Promise<PauseActResult> | undefined;
    let proceed: Promise<PauseActResult> | undefined;
    try {
      repause = tracked(order, "paused", pauseSpec(fx.memexId, spec.id, "parked again", memberCtx));
      await waitForBlocked(holder.pid, 1);
      await new Promise((r) => setTimeout(r, 30));
      proceed = tracked(order, "pause_overridden", proceedPausedSpec(fx.memexId, spec.id, "carry on", actorCtx));
      // Either the proceed queues behind the re-pause's row lock, or it gets through.
      const queued = waitForBlocked(holder.pid, 2);
      queued.catch(() => {});
      await Promise.race([queued, proceed!.then(() => undefined)]);
    } finally {
      await holder.release();
    }
    await Promise.all([repause, proceed]);

    const rows = (await journal(spec.id)).slice(1);
    expect(rows.map((r) => r.kind), "journal order must be commit order").toEqual(order);
    // The override holds exactly when the proceed committed after the re-pause.
    expect(await hasPauseOverride(fx.memexId, spec.id, fx.actor.id)).toBe(order.at(-1) === "pause_overridden");
  });

  it("a proceed that commits before a re-pause does not survive it", async () => {
    tagAc(AC_12);
    const spec = await seedSpec(fx.memexId);
    await pauseSpec(fx.memexId, spec.id, "parked", actorCtx);

    const holder = await holdSpecRow(spec.id);
    const order: string[] = [];
    let proceed: Promise<PauseActResult> | undefined;
    let repause: Promise<PauseActResult> | undefined;
    try {
      proceed = tracked(order, "pause_overridden", proceedPausedSpec(fx.memexId, spec.id, "carry on", actorCtx));
      await waitForBlocked(holder.pid, 1);
      repause = tracked(order, "paused", pauseSpec(fx.memexId, spec.id, "parked again", memberCtx));
      await waitForBlocked(holder.pid, 2);
    } finally {
      await holder.release();
    }
    await Promise.all([proceed, repause]);

    expect(order).toEqual(["pause_overridden", "paused"]);
    expect((await journal(spec.id)).slice(1).map((r) => r.kind)).toEqual(order);
    expect(await hasPauseOverride(fx.memexId, spec.id, fx.actor.id)).toBe(false);
  });

  it("an unpause and a pause racing leave paused_at agreeing with the journal", async () => {
    tagAc(AC_12);
    const spec = await seedSpec(fx.memexId);
    await pauseSpec(fx.memexId, spec.id, "parked", actorCtx);

    const holder = await holdSpecRow(spec.id);
    const order: string[] = [];
    let unpause: Promise<PauseActResult> | undefined;
    let pause: Promise<PauseActResult> | undefined;
    try {
      unpause = tracked(order, "unpaused", unpauseSpec(fx.memexId, spec.id, "back on", actorCtx));
      await waitForBlocked(holder.pid, 1);
      pause = tracked(order, "paused", pauseSpec(fx.memexId, spec.id, "and off again", memberCtx));
      await waitForBlocked(holder.pid, 2);
    } finally {
      await holder.release();
    }
    await Promise.all([unpause, pause]);

    const rows = await journal(spec.id);
    expect(rows.map((r) => r.kind)).toEqual(["paused", ...order]);
    // The open pause began at the latest 'paused' row that followed an unpause.
    const last = rows.at(-1)!;
    expect(last.kind).toBe("paused");
    expect((await pausedAtOf(spec.id))?.getTime()).toBe(last.createdAt.getTime());
  });
});

describe("spec-589 t-1 — an unpause that loses the race is a silent no-op (LOW-1)", () => {
  it("writes no row and emits nothing when the pause ended while it waited", async () => {
    tagAc(AC_12);
    const spec = await seedSpec(fx.memexId);
    await pauseSpec(fx.memexId, spec.id, "parked", actorCtx);

    const events: ChangeEvent[] = [];
    const off = bus.subscribe({ memexId: fx.memexId }, (e) => events.push(e));
    try {
      const holder = await holdSpecRow(spec.id);
      let unpause: Promise<PauseActResult> | undefined;
      try {
        // Its pre-check saw the Spec paused; then the pause ends under the row lock
        // (a competing unpause committing first), before it can act.
        unpause = unpauseSpec(fx.memexId, spec.id, "back on", actorCtx);
        unpause.catch(() => {});
        await waitForBlocked(holder.pid, 1);
        await holder.conn`UPDATE documents SET paused_at = NULL WHERE id = ${spec.id}::uuid`;
      } finally {
        await holder.release();
      }
      const out = (await unpause)!;
      expect(out.event).toBeNull();
      expect(out.doc.pausedAt).toBeNull();
    } finally {
      off();
    }
    expect((await journal(spec.id)).map((r) => r.kind)).toEqual(["paused"]);
    expect(events.filter((e) => e.docId === spec.id), "the act that changed nothing must not emit").toEqual([]);
  });
});
