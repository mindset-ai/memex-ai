// spec-603 t-3 (spec-591 issue-10): `milestone order` must not close a lock cycle with a
// tag write on a member Spec and Start / Mark done.
//
// Before the fix the three paths took their locks in these orders:
//   - order:          milestone row M            → member Spec rows (S)
//   - tag write:      Spec row S                 → tag-scope advisory lock SHARED
//   - Mark done/Start: tag-scope lock EXCLUSIVE  → milestone row M
// so order waited on the tag write, the tag write on Mark done, and Mark done on order.
// The fix takes the tag-scope lock SHARED first in order, as pause.ts's lockAndReplan does.
//
// The tag write and Mark done are stood in for by transactions that take exactly their
// locks, in their order, with the module's own lock helpers; the order is the real entry
// point. Each step is released only once the previous one is seen waiting, so the test
// is deterministic.

import { afterAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { db } from "../../db/connection.js";
import type { RequestCtx } from "../mutate.js";
import { createMilestone, reorderMilestoneSpecs } from "./index.js";
import { lockTagScopeExclusive, lockTagScopeShared } from "./tag-binding.js";
import { lockMilestone } from "./write-context.js";
import { cleanupMilestoneFixtures, linkTag, seedMilestoneMemex, seedSpec } from "./__test__/fixtures.js";

const AC_2 = "mindset-prod/memex-building-itself/specs/spec-603/acs/ac-2";

afterAll(async () => {
  await cleanupMilestoneFixtures();
});

function gate() {
  let open: () => void = () => {};
  const opened = new Promise<void>((r) => {
    open = r;
  });
  return { open, opened };
}

async function lockWaiters(): Promise<number> {
  const rows = (await db.execute(sql`
    SELECT count(*)::int AS n FROM pg_stat_activity
     WHERE datname = current_database() AND wait_event_type = 'Lock' AND pid <> pg_backend_pid()
  `)) as unknown as Array<{ n: number }>;
  return rows[0]?.n ?? 0;
}

async function untilWaiters(n: number): Promise<void> {
  for (let i = 0; i < 400; i += 1) {
    if ((await lockWaiters()) >= n) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`fewer than ${n} backends waiting on a lock after 10s`);
}

// drizzle wraps the driver error: the SQLSTATE is on `cause.code`.
const sqlState = (reason: unknown): string | undefined =>
  (reason as { code?: string })?.code ?? (reason as { cause?: { code?: string } })?.cause?.code;
const isDeadlock = (r: PromiseSettledResult<unknown>) => r.status === "rejected" && sqlState(r.reason) === "40P01";

describe("milestone order vs a tag write vs Mark done (spec-603 t-3)", () => {
  it("all three complete: no deadlock, and the order lands", async () => {
    tagAc(AC_2);
    const memex = await seedMilestoneMemex("s603dl");
    const ctx: RequestCtx = { actorUserId: memex.actor.id, channel: "rest_ui" };
    const m1 = await seedSpec(memex.memexId);
    const m2 = await seedSpec(memex.memexId);
    const ms = await createMilestone(ctx, memex.memexId, {
      title: "Deadlock",
      ownerUserId: memex.actor.id,
      tag: { kind: "new", value: "deadlock-603" },
    });
    await linkTag(memex.memexId, ms.tag.id, [m1.id, m2.id]);

    const tagHeld = gate();
    const tagGo = gate();
    const doneHeld = gate();
    const doneGo = gate();

    // The tag write: Spec row first, then the tag-scope lock SHARED (services/tags.ts).
    const tagWrite = db.transaction(async (tx) => {
      await tx.execute(sql`SELECT id FROM documents WHERE id = ${m1.id}::uuid FOR NO KEY UPDATE`);
      tagHeld.open();
      await tagGo.opened;
      await lockTagScopeShared(tx, memex.memexId);
    });
    // Mark done: the tag-scope lock EXCLUSIVE first, then the milestone row (stage.ts).
    const markDone = db.transaction(async (tx) => {
      await lockTagScopeExclusive(tx, memex.memexId);
      doneHeld.open();
      await doneGo.opened;
      await lockMilestone(tx, memex.memexId, ms.handle);
    });
    await Promise.all([tagHeld.opened, doneHeld.opened]);

    // The real order: it must queue on one of the two held locks.
    const order = reorderMilestoneSpecs(ctx, memex.memexId, ms.handle, [m2.handle, m1.handle]);
    await untilWaiters(1);

    doneGo.open();
    tagGo.open();

    const results = await Promise.allSettled([order, tagWrite, markDone]);
    expect(results.filter(isDeadlock), JSON.stringify(results.map((r) => r.status))).toHaveLength(0);
    expect(results.map((r) => r.status)).toEqual(["fulfilled", "fulfilled", "fulfilled"]);
  }, 30_000);

  it("the other interleaving — the order already queued when Mark done arrives — also completes", async () => {
    tagAc(AC_2);
    const memex = await seedMilestoneMemex("s603dl2");
    const ctx: RequestCtx = { actorUserId: memex.actor.id, channel: "rest_ui" };
    const m1 = await seedSpec(memex.memexId);
    const m2 = await seedSpec(memex.memexId);
    const ms = await createMilestone(ctx, memex.memexId, {
      title: "Deadlock 2",
      ownerUserId: memex.actor.id,
      tag: { kind: "new", value: "deadlock-603-b" },
    });
    await linkTag(memex.memexId, ms.tag.id, [m1.id, m2.id]);

    const tagHeld = gate();
    const tagGo = gate();

    // The tag write holds m1's row.
    const tagWrite = db.transaction(async (tx) => {
      await tx.execute(sql`SELECT id FROM documents WHERE id = ${m1.id}::uuid FOR NO KEY UPDATE`);
      tagHeld.open();
      await tagGo.opened;
      await lockTagScopeShared(tx, memex.memexId);
    });
    await tagHeld.opened;

    // The order queues on m1's row (after the fix, holding the tag-scope lock SHARED and M).
    const order = reorderMilestoneSpecs(ctx, memex.memexId, ms.handle, [m2.handle, m1.handle]);
    await untilWaiters(1);

    // Mark done arrives and queues too (after the fix, on the shared lock the order holds).
    const markDone = db.transaction(async (tx) => {
      await lockTagScopeExclusive(tx, memex.memexId);
      await lockMilestone(tx, memex.memexId, ms.handle);
    });
    await untilWaiters(2);

    // The tag write now asks for the lock SHARED, behind Mark done's queued EXCLUSIVE.
    tagGo.open();

    const results = await Promise.allSettled([order, tagWrite, markDone]);
    expect(results.filter(isDeadlock), JSON.stringify(results.map((r) => r.status))).toHaveLength(0);
    expect(results.map((r) => r.status)).toEqual(["fulfilled", "fulfilled", "fulfilled"]);
  }, 30_000);
});
