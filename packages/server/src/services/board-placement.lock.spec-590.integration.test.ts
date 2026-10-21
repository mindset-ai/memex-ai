// spec-590 t-24 — the row-lock mode of spec-455's placeSpecs (ac-49).
//
// placeSpecs writes board_key and the placed_* columns only, none of them a key column,
// so it locks the rows it writes FOR NO KEY UPDATE. Two consequences, one test each:
//   - a foreign-key KEY SHARE lock on a Spec row (createMilestone's milestone_events.spec_id
//     check takes one while it holds the tag-scope advisory lock) never makes a placement
//     wait, so "placement holds A, waits for B; the tag apply holds B, waits for the
//     advisory lock; the create holds that, waits for KEY SHARE on A" cannot form;
//   - NO KEY UPDATE still conflicts with itself, so a placement still queues behind
//     another placement or a `milestone order` (both lock this way) on the same row.
// Wait or no wait is decided by polling pg_stat_activity / pg_locks from the connection
// that holds the lock, never by a timer (the pattern of order.spec-590.integration.test.ts).

import { afterAll, describe, expect, it } from "vitest";
import { eq, inArray, sql } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { db } from "../db/connection.js";
import { documents, memexes, users } from "../db/schema.js";
import { makeTestMemex } from "./test-helpers.js";
import { upsertUserByEmail } from "./users.js";
import { placeSpecs } from "./board-placement.js";
import type { RequestCtx } from "./mutate.js";

const AC_49 = "mindset-prod/memex-building-itself/specs/spec-590/acs/ac-49";

const memexIds: string[] = [];
const userIds: string[] = [];

afterAll(async () => {
  if (memexIds.length > 0) {
    await db.delete(documents).where(inArray(documents.memexId, memexIds)).catch(() => {});
    await db.delete(memexes).where(inArray(memexes.id, memexIds)).catch(() => {});
  }
  if (userIds.length > 0) {
    await db.delete(users).where(inArray(users.id, userIds)).catch(() => {});
  }
});

interface Board {
  readonly memexId: string;
  readonly ctx: RequestCtx;
  /** handle → id for spec-1..spec-3, keyed V001V..V003V in that order. */
  readonly ids: Readonly<Record<string, string>>;
}

/** A fresh Memex (per-worker-unique slug, std-37) with three Specs in a known order. */
async function board(prefix: string): Promise<Board> {
  const memexId = await makeTestMemex(prefix);
  memexIds.push(memexId);
  const tail = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const user = await upsertUserByEmail(`s590-place-lock-${tail}@example.com`);
  userIds.push(user.id);
  await db.update(users).set({ name: `Placer ${tail}` }).where(eq(users.id, user.id));
  const rows = await db
    .insert(documents)
    .values(
      ["spec-1", "spec-2", "spec-3"].map((handle, i) => ({
        memexId,
        handle,
        title: `placement lock fixture ${handle}`,
        docType: "spec",
        boardKey: `V00${i + 1}V`,
      })),
    )
    .returning({ id: documents.id, handle: documents.handle });
  return {
    memexId,
    ctx: { actorUserId: user.id, channel: "rest_ui" },
    ids: Object.fromEntries(rows.map((r) => [r.handle, r.id])),
  };
}

async function order(memexId: string): Promise<string[]> {
  const rows = (await db.execute(sql`
    SELECT handle FROM documents
     WHERE memex_id = ${memexId}::uuid AND doc_type = 'spec'
     ORDER BY board_key, id`)) as unknown as Array<{ handle: string }>;
  return rows.map((r) => r.handle);
}

/**
 * Backends waiting on a heavyweight lock that `self` holds. The stats snapshot is
 * cleared first: pg_stat_activity is otherwise frozen for the rest of the calling
 * transaction at its first read, and a poll from inside one would never change.
 * pg_blocking_pids (read from pg_locks) narrows the count to waits on THIS holder, so
 * an unrelated test elsewhere in the database cannot be mistaken for the placement.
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

/**
 * Race `op` against a lock wait, decided by polling from `self` (the connection holding
 * the lock): "settled" when `op` finished without queueing, "waiting" as soon as a
 * backend is seen blocked by `self`.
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
    if ((await waitersOn(self)) > 0) return "waiting";
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error("the placement neither finished nor queued on a lock within 10s");
}

describe("placeSpecs — row-lock mode (spec-590 ac-49, std-39)", () => {
  it("does not wait on a KEY SHARE lock on a row it writes (the lock a milestone create's FK check takes)", async () => {
    tagAc(AC_49);
    const b = await board("s590plk");
    // Hold KEY SHARE on spec-1 — the Spec being placed — in another transaction while the
    // placement runs. FOR UPDATE would queue behind it, which is the first edge of the
    // three-way cycle with tag apply and createMilestone; FOR NO KEY UPDATE does not.
    let placement: Promise<unknown> = Promise.resolve();
    const outcome = await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT id FROM documents WHERE id = ${b.ids["spec-1"]}::uuid FOR KEY SHARE`);
      placement = placeSpecs(b.ctx, b.memexId, ["spec-1"], { after: "spec-3" });
      // Commit either way: a queued placement then finishes before the assertions and cleanup.
      return settledOrWaiting(tx, placement);
    });
    await placement;
    expect(outcome).toBe("settled");
    expect(await order(b.memexId)).toEqual(["spec-2", "spec-3", "spec-1"]);
  });

  it("still queues behind a FOR NO KEY UPDATE on a row it writes (another placement, or a milestone order)", async () => {
    tagAc(AC_49);
    const b = await board("s590plq");
    // tx A holds spec-1 the way a concurrent placement or `milestone order` does. The
    // placement must wait for it, then land once A commits: the two still serialise.
    let placement: Promise<unknown> = Promise.resolve();
    const outcome = await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT id FROM documents WHERE id = ${b.ids["spec-1"]}::uuid FOR NO KEY UPDATE`);
      placement = placeSpecs(b.ctx, b.memexId, ["spec-1"], { after: "spec-3" });
      return settledOrWaiting(tx, placement);
    });
    await placement;
    expect(outcome).toBe("waiting");
    expect(await order(b.memexId)).toEqual(["spec-2", "spec-3", "spec-1"]);
  });
});
