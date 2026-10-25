// spec-592 t-3 — pausing and unpausing a milestone under the RESTRICTED `memex_app` role.
//
// Runs ONLY under vitest.rls.config.ts, where the Drizzle singleton connects as the
// RLS-subject role production uses. In the owner suite RLS is bypassed (std-36: ENABLE,
// never FORCE), so the explicit memex_id filters alone would pass there. Here they prove the
// acts run under the named Memex's tenant context THEMSELVES, whatever context the caller
// holds: the plain read, the locks (milestones, documents, the named Specs), the milestone's
// paused_at, its milestone_events row and each Spec's spec-589 pause (documents +
// spec_lifecycle_events). A policy that hid any of those rows would surface as a not-found
// or a missing row, and an insert outside the context as a policy violation.
//
// TAGGED with tagAc → emits to the PROD memex.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";
import { asc, eq, inArray } from "drizzle-orm";
import { db, runWithMemexId } from "../../db/connection.js";
import { documents, milestoneEvents, specLifecycleEvents } from "../../db/schema.js";
import { NotFoundError } from "../../types/errors.js";
import type { PauseCtx } from "../spec-pause.js";
import { createMilestone, getMilestone, pauseMilestone, startMilestone, unpauseMilestone } from "./index.js";
import { cleanupMilestoneFixtures, linkTag, seedMilestoneMemex, seedSpec, type FixtureSpec, type MilestoneFixtureMemex } from "./__test__/fixtures.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-592/acs/ac-${n}`;
const run = `${process.env.VITEST_POOL_ID ?? "0"}-${Date.now().toString(36)}`;

let a: MilestoneFixtureMemex;
let b: MilestoneFixtureMemex;
let ctx: PauseCtx;
let ms: { id: string; handle: string };
const specs: FixtureSpec[] = [];

beforeAll(async () => {
  a = await seedMilestoneMemex("s592pzra");
  b = await seedMilestoneMemex("s592pzrb");
  ctx = { actorUserId: a.actor.id, actorName: a.actor.name, channel: "rest_ui" };
  const created = await createMilestone(ctx, a.memexId, {
    title: "Pause under RLS",
    ownerUserId: a.actor.id,
    targetDate: "2027-02-01",
    tag: { kind: "new", value: `pause-rls-${run}` },
  });
  for (let i = 0; i < 3; i += 1) specs.push(await seedSpec(a.memexId, { status: "build" }));
  await linkTag(a.memexId, created.tag.id, specs.map((s) => s.id));
  await startMilestone(ctx, a.memexId, created.handle);
  ms = { id: created.id, handle: created.handle };
});

afterAll(async () => {
  await cleanupMilestoneFixtures();
});

async function pausedAt(ids: readonly string[]): Promise<Array<Date | null>> {
  const rows = await runWithMemexId(a.memexId, async () =>
    db.select({ id: documents.id, pausedAt: documents.pausedAt }).from(documents).where(inArray(documents.id, [...ids])),
  );
  const byId = new Map(rows.map((r) => [r.id, r.pausedAt]));
  return ids.map((id) => byId.get(id) ?? null);
}

describe("milestone pause under the restricted role (std-36)", () => {
  it("pauses the milestone and its named Specs in one transaction, every row written and read back in its Memex", async () => {
    tagAc(AC(9));
    tagAc(AC(16));
    const named = specs.slice(0, 2).map((s) => s.handle);

    // Called from ANOTHER Memex's tenant context: the service sets its own.
    const result = await runWithMemexId(b.memexId, () => pauseMilestone(a.memexId, ms.handle, { reason: "Waiting on a vendor", specs: named }, ctx));

    expect(result).toMatchObject({ specs: named, skipped: [], unpausedSpecs: [specs[2]!.handle] });
    const [milestoneAt, ...specAt] = await pausedAt([ms.id, ...specs.map((s) => s.id)]);
    expect(milestoneAt).not.toBeNull();
    expect(specAt.map((d) => d?.getTime() ?? null)).toEqual([milestoneAt!.getTime(), milestoneAt!.getTime(), null]);
    const rows = await runWithMemexId(a.memexId, async () =>
      db.select().from(milestoneEvents).where(eq(milestoneEvents.milestoneId, ms.id)).orderBy(asc(milestoneEvents.createdAt)),
    );
    expect(rows.filter((r) => r.kind === "paused")).toEqual([
      expect.objectContaining({ reason: "Waiting on a vendor", toValue: { specs: named }, channel: "rest_ui", actorUserId: a.actor.id }),
    ]);
    const journal = await runWithMemexId(a.memexId, async () =>
      db.select().from(specLifecycleEvents).where(inArray(specLifecycleEvents.briefId, specs.map((s) => s.id))),
    );
    expect(journal.map((r) => r.kind)).toEqual(["paused", "paused"]);
    // The read sees the same pause the act wrote.
    expect((await getMilestone(a.memexId, ms.id))?.paused).toMatchObject({ reason: "Waiting on a vendor", specs: named });
  });

  it("unpauses the milestone and the Specs the read offers", async () => {
    tagAc(AC(9));
    tagAc(AC(16));
    const offered = (await getMilestone(a.memexId, ms.id))!.paused!.specs;
    const result = await runWithMemexId(b.memexId, () =>
      unpauseMilestone(a.memexId, ms.handle, { reason: "The vendor shipped", specs: offered }, ctx),
    );
    expect(result).toMatchObject({ pausedAt: null, specs: offered, event: { kind: "unpaused" } });
    expect(await pausedAt([ms.id, ...specs.map((s) => s.id)])).toEqual([null, null, null, null]);
  });

  it("a milestone of another Memex is not found from this one (std-7)", async () => {
    tagAc(AC(19));
    await expect(pauseMilestone(b.memexId, ms.handle, { reason: "Not ours" }, ctx)).rejects.toBeInstanceOf(NotFoundError);
    expect(await pausedAt([ms.id])).toEqual([null]);
  });
});
