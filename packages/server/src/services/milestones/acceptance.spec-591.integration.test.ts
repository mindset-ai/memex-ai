// spec-591 t-3 — accepting a milestone AC, accepting it with an exception, and
// withdrawing an acceptance (dec-7, dec-8, dec-9; dec-5: any Memex member, no owner
// check). Each act's columns, its milestone_events row (std-32 attribution) and its bus
// key are asserted through acceptance.ts's one entry point, as are its refusals: Done
// (assertNotDone), a missing or another Memex's milestone (std-7), and invalid input
// refused before anything is written (std-53).
//
// TAGGED with tagAc → emits to the PROD memex.

import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { and, asc, eq } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import {
  AC_ALREADY_ACCEPTED_CODE,
  AC_NOT_ACCEPTED_CODE,
  MILESTONE_AC_EXCEPTION_MAX,
  MILESTONE_DONE_CODE,
  type DoneRecord,
  type MilestoneStage,
} from "@memex/shared";
import { db, runWithMemexId } from "../../db/connection.js";
import { memexes, milestoneAcs, milestoneEvents, milestones } from "../../db/schema.js";
import { bus, type ChangeEvent } from "../bus.js";
import type { RequestCtx } from "../mutate.js";
import { ConflictError, NotFoundError, ValidationError } from "../../types/errors.js";
import { setMilestoneAcAcceptance } from "./acceptance.js";
import { editMilestoneAcEvidence } from "./evidence.js";
import { MILESTONES_DISABLED_MESSAGE } from "./switch.js";
import { cleanupMilestoneFixtures, seedMilestoneMemex, type MilestoneFixtureMemex } from "./__test__/fixtures.js";
import { seedAcceptanceMilestone, type AcceptanceFixture } from "./__test__/acceptance-fixtures.js";

// Stands in for t-2's stage machine (built in parallel): puts the milestone in `stage`
// with the columns that stage's CHECKs demand, and nothing else. Raw, so it lives in the
// test file (the std-8 static scan skips *.test.ts), not in the shared fixtures.
const PLAN_TARGET = "2026-12-01";
const EMPTY_RECORD: DoneRecord = {
  doneAt: "2026-11-20T10:00:00.000Z",
  originalPlan: { targetDate: PLAN_TARGET, specs: [], acs: [] },
  delivered: [],
  wontDo: [],
  moved: [],
  archivedElsewhere: [],
  issues: { settled: [], open: [] },
  acs: [],
  owner: null,
  assignees: [],
  targetDate: PLAN_TARGET,
  time: { elapsedDays: 0, activeDays: 0, reopenCount: 0 },
};
async function setStage(memexId: string, milestoneId: string, stage: MilestoneStage): Promise<void> {
  const started = stage !== "plan";
  await runWithMemexId(memexId, async () =>
    db
      .update(milestones)
      .set({
        stage,
        startedAt: started ? new Date() : null,
        originalPlan: started ? { targetDate: PLAN_TARGET, specs: [], acs: [] } : null,
        targetDate: PLAN_TARGET,
        doneAt: stage === "done" ? new Date() : null,
        doneRecord: stage === "done" ? EMPTY_RECORD : null,
      })
      .where(eq(milestones.documentId, milestoneId)),
  );
}

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-591/acs/ac-${n}`;

let fx: MilestoneFixtureMemex;
let other: MilestoneFixtureMemex;
let ownerCtx: RequestCtx;
let memberCtx: RequestCtx;
let captured: ChangeEvent[] = [];
let unsubscribe: () => void = () => {};

beforeAll(async () => {
  fx = await seedMilestoneMemex("s591acc");
  other = await seedMilestoneMemex("s591acc-other");
  ownerCtx = { actorUserId: fx.actor.id, channel: "rest_ui" };
  memberCtx = { actorUserId: fx.member.id, channel: "rest_ui" };
  unsubscribe = bus.subscribe({ memexId: fx.memexId }, (e) => captured.push(e));
});

afterEach(() => {
  captured = [];
});

afterAll(async () => {
  unsubscribe();
  await cleanupMilestoneFixtures();
});

async function acRow(ms: AcceptanceFixture) {
  const [row] = await db.select().from(milestoneAcs).where(eq(milestoneAcs.id, ms.acId));
  return row;
}

async function acceptanceEvents(ms: AcceptanceFixture) {
  const rows = await db
    .select()
    .from(milestoneEvents)
    .where(eq(milestoneEvents.milestoneId, ms.milestoneId))
    .orderBy(asc(milestoneEvents.createdAt), asc(milestoneEvents.id));
  return rows.filter((r) => r.kind === "ac_accepted" || r.kind === "ac_acceptance_withdrawn");
}

/** The acceptance bus keys only (the fixture's AC add emits milestone_ac/created). */
const acceptanceKeys = () =>
  captured.filter((e) => e.entity === "milestone_ac" && (e.action === "accepted" || e.action === "acceptance_withdrawn"));

async function refusal(op: Promise<unknown>): Promise<Error & { code?: string }> {
  const err = await op.then(
    () => null,
    (e: unknown) => e as Error,
  );
  expect(err, "expected the write to be refused").not.toBeNull();
  return err as Error & { code?: string };
}

describe("accept", () => {
  it("sets accepted_by, accepted_at and the note, and writes ac_accepted with them", async () => {
    tagAc(AC(4));
    tagAc(AC(18));
    tagAc(AC(31));
    const ms = await seedAcceptanceMilestone(fx, "plain");
    await setStage(fx.memexId, ms.milestoneId, "sign_off");

    const result = await setMilestoneAcAcceptance(ownerCtx, fx.memexId, ms.handle, ms.seq, {
      kind: "accept",
      note: "  Checked with the finance team.  ",
    });
    expect(result).toMatchObject({ milestoneHandle: ms.handle, handle: `ac-${ms.seq}` });
    expect(result.acceptance).toMatchObject({ by: fx.actor.name, exception: null, note: "Checked with the finance team." });

    const row = await acRow(ms);
    expect(row.acceptedBy).toBe(fx.actor.name);
    expect(row.acceptedAt).toBeInstanceOf(Date);
    expect(row.exception).toBeNull();
    expect(row.note).toBe("Checked with the finance team.");
    expect(row).toMatchObject({ actorUserId: fx.actor.id, actorName: fx.actor.name, channel: "rest_ui" });

    const events = await acceptanceEvents(ms);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      kind: "ac_accepted",
      milestoneHandle: ms.handle,
      actorUserId: fx.actor.id,
      actorName: fx.actor.name,
      channel: "rest_ui",
      fromValue: null,
      toValue: {
        ac: `ac-${ms.seq}`,
        seq: ms.seq,
        statement: "Customers can pay by card",
        acceptedBy: fx.actor.name,
        acceptedAt: (row.acceptedAt as Date).toISOString(),
        exception: null,
        note: "Checked with the finance team.",
      },
    });

    const keys = acceptanceKeys();
    expect(keys).toHaveLength(1);
    expect(keys[0]).toMatchObject({ docId: ms.milestoneId, entity: "milestone_ac", action: "accepted" });
  });

  it("accepts with an exception that stays on the row and in history", async () => {
    tagAc(AC(4));
    tagAc(AC(18));
    const ms = await seedAcceptanceMilestone(fx, "exception");
    const result = await setMilestoneAcAcceptance(ownerCtx, fx.memexId, ms.handle, ms.seq, {
      kind: "accept",
      exception: "Refunds over £500 still go through support",
    });
    expect(result.acceptance?.exception).toBe("Refunds over £500 still go through support");
    const row = await acRow(ms);
    expect(row.exception).toBe("Refunds over £500 still go through support");
    expect(row.note).toBeNull();
    const [event] = await acceptanceEvents(ms);
    expect(event.toValue).toMatchObject({ exception: "Refunds over £500 still go through support", note: null });
  });

  it("a member who is not the owner accepts, and the record names that member (dec-5)", async () => {
    tagAc(AC(13));
    tagAc(AC(18));
    const ms = await seedAcceptanceMilestone(fx, "member");
    await setMilestoneAcAcceptance(memberCtx, fx.memexId, ms.handle, ms.seq, { kind: "accept" });
    const row = await acRow(ms);
    expect(row.acceptedBy).toBe(fx.member.name);
    expect(row.actorUserId).toBe(fx.member.id);
    const [event] = await acceptanceEvents(ms);
    expect(event).toMatchObject({ actorUserId: fx.member.id, actorName: fx.member.name, channel: "rest_ui" });
  });

  it("is people-only: an agent channel (mcp, in_app_agent) is refused before anything is written (dec-7)", async () => {
    tagAc(AC(4));
    tagAc(AC(18));
    const ms = await seedAcceptanceMilestone(fx, "channel");
    for (const channel of ["mcp", "in_app_agent", "server"] as const) {
      const err = await refusal(
        setMilestoneAcAcceptance({ actorUserId: fx.actor.id, channel }, fx.memexId, ms.handle, ms.seq, { kind: "accept" }),
      );
      expect(err, channel).toBeInstanceOf(ValidationError);
      expect(err.message).toMatch(/person, on the milestone page/);
    }
    expect((await acRow(ms)).acceptedAt).toBeNull();
    await setMilestoneAcAcceptance(ownerCtx, fx.memexId, ms.handle, ms.seq, { kind: "accept" });
    const w = await refusal(
      setMilestoneAcAcceptance({ actorUserId: fx.actor.id, channel: "mcp" }, fx.memexId, ms.handle, ms.seq, {
        kind: "withdraw",
      }),
    );
    expect(w).toBeInstanceOf(ValidationError);
    expect((await acRow(ms)).acceptedAt).not.toBeNull();
    expect(await acceptanceEvents(ms)).toHaveLength(1);
    expect(acceptanceKeys()).toHaveLength(1);
  });

  it("refuses an AC that is already accepted, naming who accepted it, and writes nothing", async () => {
    tagAc(AC(4));
    const ms = await seedAcceptanceMilestone(fx, "twice");
    await setMilestoneAcAcceptance(ownerCtx, fx.memexId, ms.handle, ms.seq, { kind: "accept" });
    const before = await acRow(ms);
    const err = await refusal(setMilestoneAcAcceptance(memberCtx, fx.memexId, ms.handle, ms.seq, { kind: "accept" }));
    expect(err).toBeInstanceOf(ConflictError);
    expect(err.code).toBe(AC_ALREADY_ACCEPTED_CODE);
    expect(err.message).toContain(fx.actor.name);
    expect(await acRow(ms)).toEqual(before);
    expect(await acceptanceEvents(ms)).toHaveLength(1);
  });
});

describe("withdraw", () => {
  it("copies the accepter, time, exception and note into from_value, then clears them", async () => {
    tagAc(AC(18));
    tagAc(AC(31));
    tagAc(AC(13));
    const ms = await seedAcceptanceMilestone(fx, "withdraw");
    await setStage(fx.memexId, ms.milestoneId, "in_progress");
    await setMilestoneAcAcceptance(ownerCtx, fx.memexId, ms.handle, ms.seq, {
      kind: "accept",
      exception: "Only cards, not wallets",
      note: "Signed off in the review",
    });
    const accepted = await acRow(ms);

    const result = await setMilestoneAcAcceptance(memberCtx, fx.memexId, ms.handle, ms.seq, { kind: "withdraw" });
    expect(result.acceptance).toBeNull();

    const row = await acRow(ms);
    expect(row).toMatchObject({ acceptedBy: null, acceptedAt: null, exception: null, note: null });
    expect(row).toMatchObject({ actorUserId: fx.member.id, channel: "rest_ui" });

    const events = await acceptanceEvents(ms);
    expect(events.map((e) => e.kind)).toEqual(["ac_accepted", "ac_acceptance_withdrawn"]);
    expect(events[1]).toMatchObject({
      actorUserId: fx.member.id,
      actorName: fx.member.name,
      channel: "rest_ui",
      toValue: null,
      fromValue: {
        ac: `ac-${ms.seq}`,
        seq: ms.seq,
        statement: "Customers can pay by card",
        acceptedBy: fx.actor.name,
        acceptedAt: (accepted.acceptedAt as Date).toISOString(),
        exception: "Only cards, not wallets",
        note: "Signed off in the review",
      },
    });
    expect(acceptanceKeys().map((e) => e.action)).toEqual([
      "accepted",
      "acceptance_withdrawn",
    ]);
  });

  it("re-accepted by someone else, both acceptances stay in the history", async () => {
    tagAc(AC(31));
    tagAc(AC(18));
    const ms = await seedAcceptanceMilestone(fx, "reaccept");
    await setMilestoneAcAcceptance(ownerCtx, fx.memexId, ms.handle, ms.seq, { kind: "accept", note: "first" });
    await setMilestoneAcAcceptance(ownerCtx, fx.memexId, ms.handle, ms.seq, { kind: "withdraw" });
    await setMilestoneAcAcceptance(memberCtx, fx.memexId, ms.handle, ms.seq, { kind: "accept", note: "second" });

    const events = await acceptanceEvents(ms);
    expect(events.map((e) => e.kind)).toEqual(["ac_accepted", "ac_acceptance_withdrawn", "ac_accepted"]);
    expect(events[0].toValue).toMatchObject({ acceptedBy: fx.actor.name, note: "first" });
    expect(events[1].fromValue).toMatchObject({ acceptedBy: fx.actor.name, note: "first" });
    expect(events[2].toValue).toMatchObject({ acceptedBy: fx.member.name, note: "second" });
    expect((await acRow(ms)).acceptedBy).toBe(fx.member.name);
  });

  it("refuses withdrawing an AC that is not accepted, and writes nothing", async () => {
    tagAc(AC(4));
    const ms = await seedAcceptanceMilestone(fx, "notaccepted");
    const err = await refusal(setMilestoneAcAcceptance(ownerCtx, fx.memexId, ms.handle, ms.seq, { kind: "withdraw" }));
    expect(err).toBeInstanceOf(ConflictError);
    expect(err.code).toBe(AC_NOT_ACCEPTED_CODE);
    expect(await acceptanceEvents(ms)).toHaveLength(0);
  });
});

describe("refusals", () => {
  it("refuses accepting and withdrawing while Done, with MILESTONE_DONE_CODE, and writes nothing", async () => {
    tagAc(AC(4));
    tagAc(AC(13));
    const open = await seedAcceptanceMilestone(fx, "done-accept");
    await setStage(fx.memexId, open.milestoneId, "done");
    const err = await refusal(setMilestoneAcAcceptance(ownerCtx, fx.memexId, open.handle, open.seq, { kind: "accept" }));
    expect(err).toBeInstanceOf(ConflictError);
    expect(err.code).toBe(MILESTONE_DONE_CODE);
    expect(err.message).toMatch(/Reopen the milestone to change this/);
    expect((await acRow(open)).acceptedAt).toBeNull();

    const accepted = await seedAcceptanceMilestone(fx, "done-withdraw");
    await setMilestoneAcAcceptance(ownerCtx, fx.memexId, accepted.handle, accepted.seq, { kind: "accept" });
    await setStage(fx.memexId, accepted.milestoneId, "done");
    const before = await acRow(accepted);
    const w = await refusal(
      setMilestoneAcAcceptance(ownerCtx, fx.memexId, accepted.handle, accepted.seq, { kind: "withdraw" }),
    );
    expect(w.code).toBe(MILESTONE_DONE_CODE);
    expect(await acRow(accepted)).toEqual(before);
    expect(await acceptanceEvents(accepted)).toHaveLength(1);
  });

  it("another Memex's milestone, an absent handle and an absent AC are the same not-found (std-7)", async () => {
    tagAc(AC(13));
    const ms = await seedAcceptanceMilestone(fx, "notfound");
    const outsiderCtx: RequestCtx = { actorUserId: other.actor.id, channel: "rest_ui" };
    // The outsider's own Memex: the handle names nothing there.
    const cross = await refusal(setMilestoneAcAcceptance(outsiderCtx, other.memexId, ms.handle, ms.seq, { kind: "accept" }));
    const absent = await refusal(setMilestoneAcAcceptance(ownerCtx, fx.memexId, "ms-999999", 1, { kind: "accept" }));
    expect(cross).toBeInstanceOf(NotFoundError);
    expect(absent).toBeInstanceOf(NotFoundError);
    expect(cross.message).toBe(`Milestone ${ms.handle} not found`);
    const noAc = await refusal(setMilestoneAcAcceptance(ownerCtx, fx.memexId, ms.handle, 999, { kind: "accept" }));
    expect(noAc).toBeInstanceOf(NotFoundError);
    expect((await acRow(ms)).acceptedAt).toBeNull();
  });

  it("refuses invalid input before writing: a blank exception, an over-cap note, control characters, a bad seq", async () => {
    tagAc(AC(4));
    const ms = await seedAcceptanceMilestone(fx, "invalid");
    const cases: Array<Parameters<typeof setMilestoneAcAcceptance>[4]> = [
      { kind: "accept", exception: "   " },
      { kind: "accept", note: "x".repeat(MILESTONE_AC_EXCEPTION_MAX + 1) },
      { kind: "accept", exception: "x".repeat(MILESTONE_AC_EXCEPTION_MAX + 1) },
      { kind: "accept", note: "bad\u0000byte" },
      { kind: "accept", note: 42 as unknown as string },
      { kind: "nope" } as unknown as Parameters<typeof setMilestoneAcAcceptance>[4],
      { kind: "withdraw", note: "why" } as unknown as Parameters<typeof setMilestoneAcAcceptance>[4],
      { kind: "accept", reason: "x" } as unknown as Parameters<typeof setMilestoneAcAcceptance>[4],
    ];
    for (const change of cases) {
      const err = await refusal(setMilestoneAcAcceptance(ownerCtx, fx.memexId, ms.handle, ms.seq, change));
      expect(err, JSON.stringify(change)).toBeInstanceOf(ValidationError);
    }
    for (const seq of [0, -1, 1.5, Number.NaN]) {
      expect(await refusal(setMilestoneAcAcceptance(ownerCtx, fx.memexId, ms.handle, seq, { kind: "accept" }))).toBeInstanceOf(
        ValidationError,
      );
    }
    const ok = await setMilestoneAcAcceptance(ownerCtx, fx.memexId, ms.handle, ms.seq, {
      kind: "accept",
      note: "x".repeat(MILESTONE_AC_EXCEPTION_MAX),
    });
    expect(ok.acceptance?.note).toHaveLength(MILESTONE_AC_EXCEPTION_MAX);
    expect(acceptanceKeys()).toHaveLength(1);
  });

  it("with Milestones switched off, accepting and evidence are refused with the fixed message", async () => {
    tagAc(AC(4));
    const off = await seedMilestoneMemex("s591acc-off");
    const ms = await seedAcceptanceMilestone(off, "switched-off");
    await db.update(memexes).set({ milestonesEnabled: false }).where(eq(memexes.id, off.memexId));
    const ctx: RequestCtx = { actorUserId: off.actor.id, channel: "rest_ui" };
    const accept = await refusal(setMilestoneAcAcceptance(ctx, off.memexId, ms.handle, ms.seq, { kind: "accept" }));
    const evidence = await refusal(editMilestoneAcEvidence(ctx, off.memexId, ms.handle, ms.seq, { add: "x" }));
    expect(accept.message).toBe(MILESTONES_DISABLED_MESSAGE);
    expect(evidence.message).toBe(MILESTONES_DISABLED_MESSAGE);
    const [row] = await db.select().from(milestoneAcs).where(eq(milestoneAcs.id, ms.acId));
    expect(row.acceptedAt).toBeNull();
  });

  it("refuses an unattributed or channel-less write: an acceptance names a person (std-32)", async () => {
    tagAc(AC(18));
    const ms = await seedAcceptanceMilestone(fx, "unattributed");
    const noUser = await refusal(setMilestoneAcAcceptance({ channel: "server" }, fx.memexId, ms.handle, ms.seq, { kind: "accept" }));
    expect(noUser).toBeInstanceOf(ValidationError);
    await expect(
      setMilestoneAcAcceptance({ actorUserId: fx.actor.id }, fx.memexId, ms.handle, ms.seq, { kind: "accept" }),
    ).rejects.toThrow(/channel/);
    const rows = await db
      .select()
      .from(milestoneAcs)
      .where(and(eq(milestoneAcs.id, ms.acId), eq(milestoneAcs.memexId, fx.memexId)));
    expect(rows[0].acceptedAt).toBeNull();
  });
});
