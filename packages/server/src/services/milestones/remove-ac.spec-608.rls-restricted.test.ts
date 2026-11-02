// spec-608 t-3 — removing a milestone AC, and reading the removed ones, under the
// RESTRICTED `memex_app` role.
//
// Runs ONLY under vitest.rls.config.ts, where the Drizzle singleton connects as the
// RLS-subject role production uses. In the owner suite RLS is bypassed (std-36: ENABLE,
// never FORCE), so the explicit memex_id filters alone would pass there. Here they prove
// removeMilestoneAc runs under the named Memex's tenant context ITSELF (memex_app with no
// app.memex_id sees no rows), that the milestone_acs UPDATE and the ac_removed event land in
// that Memex, that getMilestone reads the removed AC apart, and that another Memex's
// milestone is not found.
//
// TAGGED with tagAc → emits to the PROD memex.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { db, runWithMemexId } from "../../db/connection.js";
import { milestoneAcs, milestoneEvents } from "../../db/schema.js";
import type { RequestCtx } from "../mutate.js";
import { NotFoundError } from "../../types/errors.js";
import { getMilestone } from "./reads.js";
import { removeMilestoneAc } from "./remove-ac.js";
import { cleanupMilestoneFixtures, seedMilestoneMemex, type MilestoneFixtureMemex } from "./__test__/fixtures.js";
import {
  seedAcceptanceMilestone,
  startAcceptanceMilestone,
  type AcceptanceFixture,
} from "./__test__/acceptance-fixtures.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-608/acs/ac-${n}`;

let a: MilestoneFixtureMemex;
let b: MilestoneFixtureMemex;
let ctxA: RequestCtx;
let msA: AcceptanceFixture;
let msB: AcceptanceFixture;

/** The rows a removal writes, for one Memex, read under that Memex's own context. */
async function rowsOf(memexId: string) {
  return runWithMemexId(memexId, async () => {
    const acs = await db.select().from(milestoneAcs).where(eq(milestoneAcs.memexId, memexId));
    const events = await db.select().from(milestoneEvents).where(eq(milestoneEvents.memexId, memexId));
    return { acs, events };
  });
}

beforeAll(async () => {
  a = await seedMilestoneMemex("s608rmrlsa");
  b = await seedMilestoneMemex("s608rmrlsb");
  ctxA = { actorUserId: a.actor.id, channel: "rest_ui" };
  msA = await seedAcceptanceMilestone(a, "rls-a");
  await startAcceptanceMilestone(a, msA);
  // b gets two milestones, so msB's handle (ms-2) names nothing in a (which has ms-1 only).
  await seedAcceptanceMilestone(b, "rls-b0");
  msB = await seedAcceptanceMilestone(b, "rls-b");
});

afterAll(async () => {
  await cleanupMilestoneFixtures();
});

describe("removeMilestoneAc under memex_app", () => {
  it("removes under its own tenant context, even when the caller runs under another, and reads it apart", async () => {
    tagAc(AC(13));
    tagAc(AC(15));
    tagAc(AC(16));
    const bBefore = JSON.stringify(await rowsOf(b.memexId));

    await runWithMemexId(b.memexId, () =>
      removeMilestoneAc(ctxA, a.memexId, msA.handle, msA.seq, { reason: "Removed under b's context" }),
    );

    const rows = await rowsOf(a.memexId);
    expect(rows.acs.find((r) => r.id === msA.acId)).toMatchObject({
      status: "removed",
      removedByName: a.actor.name,
      removalReason: "Removed under b's context",
    });
    const removal = rows.events.filter((e) => e.milestoneId === msA.milestoneId && e.kind === "ac_removed");
    expect(removal).toHaveLength(1);
    expect(removal[0]).toMatchObject({ memexId: a.memexId, actorUserId: a.actor.id, channel: "rest_ui" });

    const detail = await getMilestone(a.memexId, msA.milestoneId);
    expect(detail?.acs).toEqual([]);
    expect(detail?.facts.acsAccepted).toMatchObject({ accepted: 0, total: 0 });
    expect(detail?.removedAcs.map((r) => r.seq)).toEqual([msA.seq]);

    expect(JSON.stringify(await rowsOf(b.memexId))).toBe(bBefore);
  });

  it("another Memex's milestone is not found, and nothing is written (std-7)", async () => {
    tagAc(AC(13));
    const aBefore = JSON.stringify(await rowsOf(a.memexId));
    const bBefore = JSON.stringify(await rowsOf(b.memexId));
    const err = await removeMilestoneAc(ctxA, a.memexId, msB.handle, msB.seq, {}).then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(NotFoundError);
    expect(JSON.stringify(await rowsOf(a.memexId))).toBe(aBefore);
    expect(JSON.stringify(await rowsOf(b.memexId))).toBe(bBefore);
  });
});
