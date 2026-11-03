// spec-591 t-3 — acceptance and evidence under the RESTRICTED `memex_app` role.
//
// Runs ONLY under vitest.rls.config.ts, where the Drizzle singleton connects as the
// RLS-subject role production uses. In the owner suite RLS is bypassed (std-36: ENABLE,
// never FORCE), so the explicit memex_id filters alone would pass there. Here they prove
// setMilestoneAcAcceptance and editMilestoneAcEvidence run under the named Memex's tenant
// context THEMSELVES (memex_app with no app.memex_id sees no rows), that the rows they
// write to milestone_acs, milestone_ac_specs, milestone_ac_evidence and milestone_events
// land in that Memex, and that another Memex's milestone, Spec and note are not found.
//
// TAGGED with tagAc → emits to the PROD memex.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { db, runWithMemexId } from "../../db/connection.js";
import { milestoneAcEvidence, milestoneAcSpecs, milestoneAcs, milestoneEvents } from "../../db/schema.js";
import type { RequestCtx } from "../mutate.js";
import { NotFoundError } from "../../types/errors.js";
import { setMilestoneAcAcceptance } from "./acceptance.js";
import { editMilestoneAcEvidence } from "./evidence.js";
import { cleanupMilestoneFixtures, seedMilestoneMemex, seedSpec, type MilestoneFixtureMemex } from "./__test__/fixtures.js";
import { seedAcceptanceMilestone, startAcceptanceMilestone, type AcceptanceFixture } from "./__test__/acceptance-fixtures.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-591/acs/ac-${n}`;

let a: MilestoneFixtureMemex;
let b: MilestoneFixtureMemex;
let ctxA: RequestCtx;
let msA: AcceptanceFixture;
let msB: AcceptanceFixture;

/** Everything t-3 writes, for one Memex, read under that Memex's own context. */
async function rowsOf(memexId: string) {
  return runWithMemexId(memexId, async () => {
    const acs = await db.select().from(milestoneAcs).where(eq(milestoneAcs.memexId, memexId));
    const specs = await db.select().from(milestoneAcSpecs).where(eq(milestoneAcSpecs.memexId, memexId));
    const notes = await db.select().from(milestoneAcEvidence).where(eq(milestoneAcEvidence.memexId, memexId));
    const events = await db.select().from(milestoneEvents).where(eq(milestoneEvents.memexId, memexId));
    return { acs, specs, notes, events };
  });
}

async function refusal(op: Promise<unknown>): Promise<Error> {
  const err = await op.then(
    () => null,
    (e: unknown) => e as Error,
  );
  expect(err, "expected the write to be refused").not.toBeNull();
  return err as Error;
}

beforeAll(async () => {
  a = await seedMilestoneMemex("s591accrlsa");
  b = await seedMilestoneMemex("s591accrlsb");
  ctxA = { actorUserId: a.actor.id, channel: "rest_ui" };
  msA = await seedAcceptanceMilestone(a, "rls-a");
  // spec-608 t-1: ACs are accepted once the milestone has started.
  await startAcceptanceMilestone(a, msA);
  // b gets two milestones, so msB's handle (ms-2) names nothing in a (which has ms-1 only).
  await seedAcceptanceMilestone(b, "rls-b0");
  msB = await seedAcceptanceMilestone(b, "rls-b");
});

afterAll(async () => {
  await cleanupMilestoneFixtures();
});

describe("acceptance and evidence under memex_app", () => {
  it("accept, withdraw, covers, add and remove run under their own tenant context", async () => {
    tagAc(AC(4));
    tagAc(AC(18));
    tagAc(AC(30));
    tagAc(AC(34));
    const bBefore = JSON.stringify(await rowsOf(b.memexId));

    await setMilestoneAcAcceptance(ctxA, a.memexId, msA.handle, msA.seq, { kind: "accept", exception: "Cards only" });
    let rows = await rowsOf(a.memexId);
    expect(rows.acs.find((r) => r.id === msA.acId)).toMatchObject({ acceptedBy: a.actor.name, exception: "Cards only" });
    await setMilestoneAcAcceptance(ctxA, a.memexId, msA.handle, msA.seq, { kind: "withdraw" });

    const edited = await editMilestoneAcEvidence(ctxA, a.memexId, msA.handle, msA.seq, {
      covers: [msA.member.handle],
      add: "Seen on staging",
    });
    expect(edited.covers?.added).toEqual([msA.member.handle]);
    await editMilestoneAcEvidence(ctxA, a.memexId, msA.handle, msA.seq, { remove: edited.added?.id as string });

    rows = await rowsOf(a.memexId);
    expect(rows.acs.find((r) => r.id === msA.acId)?.acceptedAt).toBeNull();
    expect(rows.specs.map((s) => s.specId)).toEqual([msA.member.id]);
    expect(rows.notes).toHaveLength(1);
    expect(rows.notes[0].removedAt).toBeInstanceOf(Date);
    const kinds = rows.events.filter((e) => e.milestoneId === msA.milestoneId).map((e) => e.kind);
    expect(kinds).toEqual(expect.arrayContaining(["ac_accepted", "ac_acceptance_withdrawn"]));

    expect(JSON.stringify(await rowsOf(b.memexId))).toBe(bBefore);
  });

  it("targets the named Memex even when the caller runs under another tenant", async () => {
    tagAc(AC(13));
    const bBefore = JSON.stringify(await rowsOf(b.memexId));
    await runWithMemexId(b.memexId, () =>
      editMilestoneAcEvidence(ctxA, a.memexId, msA.handle, msA.seq, { add: "Written from b's context" }),
    );
    const rows = await rowsOf(a.memexId);
    expect(rows.notes.map((n) => n.body)).toContain("Written from b's context");
    expect(JSON.stringify(await rowsOf(b.memexId))).toBe(bBefore);
  });

  it("another Memex's milestone, Spec and note are not found, and nothing is written (std-7)", async () => {
    tagAc(AC(13));
    tagAc(AC(30));
    const bBefore = JSON.stringify(await rowsOf(b.memexId));
    const aBefore = JSON.stringify(await rowsOf(a.memexId));
    const theirSpec = await seedSpec(b.memexId);
    const theirNote = await editMilestoneAcEvidence(
      { actorUserId: b.actor.id, channel: "rest_ui" },
      b.memexId,
      msB.handle,
      msB.seq,
      { add: "b's note" },
    );
    expect(msB.handle).not.toBe(msA.handle);
    const bAfterSetup = JSON.stringify(await rowsOf(b.memexId));
    expect(bAfterSetup).not.toBe(bBefore);

    // Thunks, run one at a time: a refusal started early would reject unobserved.
    const refusals: Array<() => Promise<unknown>> = [
      () => setMilestoneAcAcceptance(ctxA, a.memexId, msB.handle, msB.seq, { kind: "accept" }),
      () => editMilestoneAcEvidence(ctxA, a.memexId, msA.handle, msA.seq, { covers: [theirSpec.handle] }),
      () => editMilestoneAcEvidence(ctxA, a.memexId, msA.handle, msA.seq, { remove: theirNote.added?.id as string }),
    ];
    for (const op of refusals) expect(await refusal(op())).toBeInstanceOf(NotFoundError);
    expect(JSON.stringify(await rowsOf(a.memexId))).toBe(aBefore);
    expect(JSON.stringify(await rowsOf(b.memexId))).toBe(bAfterSetup);
  });
});
