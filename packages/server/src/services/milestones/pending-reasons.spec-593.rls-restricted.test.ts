// spec-593 t-1 — what still needs a reason, under the RESTRICTED `memex_app` role.
//
// Runs ONLY under vitest.rls.config.ts, where the Drizzle singleton connects as the
// RLS-subject role production uses (std-36: ENABLE, never FORCE, so the owner suite
// bypasses RLS). It proves each entry point runs under the named Memex's tenant context
// itself: the list's count, the milestone read's entries, the batch read (t-3's history
// filter) and the one-Spec read (t-4's `spec update` hint, which runs after the tag write
// has committed, outside its transaction) each see their own Memex's changes, and none of
// them reaches another Memex's milestone or Spec.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";
import { runWithMemexId } from "../../db/connection.js";
import type { RequestCtx } from "../mutate.js";
import { removeTagFromDoc } from "../tags.js";
import { createMilestone, getMilestone, getMilestoneList, startMilestone } from "./index.js";
import { readPendingForSpec, readPendingReasons } from "./pending-reasons.js";
import { cleanupMilestoneFixtures, linkTag, seedMilestoneMemex, seedSpec, type FixtureSpec, type MilestoneFixtureMemex } from "./__test__/fixtures.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-593/acs/ac-${n}`;

let a: MilestoneFixtureMemex;
let b: MilestoneFixtureMemex;

/** A started milestone of `fx` with one member untagged after Start: one pending spec_left. */
async function withPendingLeave(fx: MilestoneFixtureMemex, value: string): Promise<{ id: string; leaver: FixtureSpec }> {
  const ctx: RequestCtx = { actorUserId: fx.actor.id, channel: "rest_ui" };
  const ms = await createMilestone(ctx, fx.memexId, {
    title: value,
    ownerUserId: fx.actor.id,
    targetDate: "2027-03-01",
    tag: { kind: "new", value },
  });
  const leaver = await seedSpec(fx.memexId);
  const stays = await seedSpec(fx.memexId);
  await linkTag(fx.memexId, ms.tag.id, [leaver.id, stays.id]);
  await startMilestone(ctx, fx.memexId, ms.handle);
  await removeTagFromDoc(ctx, fx.memexId, leaver.id, ms.tag.id);
  return { id: ms.id, leaver };
}

let own: { id: string; leaver: FixtureSpec };
let foreign: { id: string; leaver: FixtureSpec };

beforeAll(async () => {
  a = await seedMilestoneMemex("s593prrlsa");
  b = await seedMilestoneMemex("s593prrlsb");
  own = await withPendingLeave(a, `rls-own-${Date.now().toString(36)}`);
  foreign = await withPendingLeave(b, `rls-foreign-${Date.now().toString(36)}`);
});

afterAll(async () => {
  await cleanupMilestoneFixtures();
});

describe("spec-593 t-1 under memex_app", () => {
  it("the list and the milestone read count their own Memex's pending change", async () => {
    tagAc(AC(8));
    tagAc(AC(27));
    const item = (await getMilestoneList(a.memexId, {})).items.find((i) => i.id === own.id)!;
    expect(item.pendingReasonCount).toBe(1);
    const detail = (await getMilestone(a.memexId, own.id))!;
    expect(detail.pendingReasonCount).toBe(1);
    expect(detail.pendingReasons.map((p) => [p.kind, p.specHandle])).toEqual([["spec_left", own.leaver.handle]]);
  });

  it("the batch read sees its own Memex's milestone and not another's", async () => {
    tagAc(AC(8));
    const read = await readPendingReasons(a.memexId, [own.id, foreign.id]);
    expect([...read.keys()]).toEqual([own.id]);
    expect(read.get(own.id)).toHaveLength(1);
    // Whatever tenant context the caller holds, the read sets the named Memex's own (std-36).
    const inside = await runWithMemexId(b.memexId, () => readPendingReasons(a.memexId, [own.id]));
    expect(inside.get(own.id)).toHaveLength(1);
  });

  it("the one-Spec read (the spec update hint's entry point) runs under its own tenant context", async () => {
    tagAc(AC(8));
    expect((await readPendingForSpec(a.memexId, own.leaver.id)).map((p) => p.milestoneId)).toEqual([own.id]);
    expect(await readPendingForSpec(a.memexId, foreign.leaver.id)).toEqual([]);
    expect(await readPendingForSpec(b.memexId, own.leaver.id)).toEqual([]);
  });
});
