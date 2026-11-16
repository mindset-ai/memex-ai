// spec-591 t-2 — tag-binding.ts's two helpers for paths outside the tag service:
// bindingsOfSpec (which milestones a Spec belongs to now, read through the caller's
// transaction; the archive / restore history hook finds its milestone this way) and the
// tag-scope lock helpers, on the same key services/tags.ts locks (the spec-590 test pins
// the two literals together; this one pins the helpers' behaviour on that key).

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { db, runWithMemexId } from "../../db/connection.js";
import type { RequestCtx } from "../mutate.js";
import { archiveMilestone, createMilestone, findMilestone } from "./index.js";
import { bindingsOfSpec, lockTagScopeExclusive, lockTagScopeShared } from "./tag-binding.js";
import {
  cleanupMilestoneFixtures,
  linkTag,
  seedMilestoneMemex,
  seedSpec,
  seedTag,
  type MilestoneFixtureMemex,
} from "./__test__/fixtures.js";

const AC_19 = "mindset-prod/memex-building-itself/specs/spec-591/acs/ac-19";

let fx: MilestoneFixtureMemex;
let ctx: RequestCtx;

beforeAll(async () => {
  fx = await seedMilestoneMemex("msbind");
  ctx = { actorUserId: fx.actor.id, channel: "rest_ui" };
});

afterAll(async () => {
  await cleanupMilestoneFixtures();
});

describe("bindingsOfSpec", () => {
  it("returns the milestones whose bound tags the Spec carries, archived ones included, and nothing for a plain tag", async () => {
    tagAc(AC_19);
    const live = await createMilestone(ctx, fx.memexId, { title: "Live", ownerUserId: fx.actor.id, tag: { kind: "new", value: "bind-live" } });
    const gone = await createMilestone(ctx, fx.memexId, { title: "Gone", ownerUserId: fx.actor.id, tag: { kind: "new", value: "bind-gone" } });
    const liveTag = (await findMilestone(fx.memexId, live.handle)).tag.id;
    const goneTag = (await findMilestone(fx.memexId, gone.handle)).tag.id;
    await archiveMilestone(ctx, fx.memexId, gone.handle, "Archived in a test");
    const plain = await seedTag(fx.memexId, "plain", "area");
    const spec = await seedSpec(fx.memexId);
    const loner = await seedSpec(fx.memexId);
    await linkTag(fx.memexId, liveTag, [spec.id]);
    await linkTag(fx.memexId, goneTag, [spec.id]);
    await linkTag(fx.memexId, plain, [spec.id, loner.id]);

    const found = await runWithMemexId(fx.memexId, () => db.transaction((tx) => bindingsOfSpec(tx, fx.memexId, spec.id)));
    expect([...found].sort((a, b) => a.handle.localeCompare(b.handle))).toEqual(
      [
        // spec-590 t-37: a binding also carries the milestone's title (the tag catalogue names it),
        // and since spec-598 dec-3 its stage (a Spec's orientation read names it).
        { tagId: liveTag, milestoneId: live.id, handle: live.handle, title: "Live", archived: false, stage: "plan" },
        { tagId: goneTag, milestoneId: gone.id, handle: gone.handle, title: "Gone", archived: true, stage: "plan" },
      ].sort((a, b) => a.handle.localeCompare(b.handle)),
    );
    expect(await runWithMemexId(fx.memexId, () => bindingsOfSpec(db, fx.memexId, loner.id))).toEqual([]);
    // Another Memex's id finds nothing for this Spec.
    const other = await seedMilestoneMemex("msbind2");
    expect(await runWithMemexId(other.memexId, () => bindingsOfSpec(db, other.memexId, spec.id))).toEqual([]);
  });
});

describe("the tag-scope lock helpers", () => {
  /** Try the raw advisory lock on the literal key from a second connection, without waiting. */
  async function tryRaw(mode: "shared" | "exclusive"): Promise<boolean> {
    const fn = mode === "shared" ? sql`pg_try_advisory_xact_lock_shared` : sql`pg_try_advisory_xact_lock`;
    return db.transaction(async (tx) => {
      const [row] = (await tx.execute(
        sql`SELECT ${fn}(hashtextextended(${`memex-tag-scope:${fx.memexId}`}, 0)) AS got`,
      )) as unknown as Array<{ got: boolean }>;
      return row.got;
    });
  }

  /** Run `probe` while `hold` keeps the lock in an open transaction. */
  async function whileHeld<T>(hold: (tx: Parameters<Parameters<typeof db.transaction>[0]>[0]) => Promise<void>, probe: () => Promise<T>) {
    let release: () => void = () => {};
    const released = new Promise<void>((r) => (release = r));
    let locked: () => void = () => {};
    const isLocked = new Promise<void>((r) => (locked = r));
    const holder = db.transaction(async (tx) => {
      await hold(tx);
      locked();
      await released;
    });
    await isLocked;
    try {
      return await probe();
    } finally {
      release();
      await holder;
    }
  }

  it("lockTagScopeShared takes the shared lock on the tag-scope key: an exclusive taker is kept out, a shared one is not", async () => {
    tagAc(AC_19);
    const [exclusive, shared] = await whileHeld(
      (tx) => lockTagScopeShared(tx, fx.memexId),
      async () => [await tryRaw("exclusive"), await tryRaw("shared")],
    );
    expect(exclusive).toBe(false);
    expect(shared).toBe(true);
  });

  it("lockTagScopeExclusive takes the same key exclusively: even a shared taker is kept out", async () => {
    tagAc(AC_19);
    const shared = await whileHeld((tx) => lockTagScopeExclusive(tx, fx.memexId), () => tryRaw("shared"));
    expect(shared).toBe(false);
    expect(await tryRaw("exclusive")).toBe(true);
  });
});
