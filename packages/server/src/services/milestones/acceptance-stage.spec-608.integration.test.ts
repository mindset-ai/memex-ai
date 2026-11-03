// spec-608 t-1 (issue-1, dec-1) — when a milestone AC can be accepted, and its acceptance
// withdrawn, by stage, through acceptance.ts's one entry point:
//
//   Plan         refused (MILESTONE_NOT_STARTED_CODE, a 409), nothing written
//   In progress  accept and withdraw both go through (the issue-1 bug: it was Sign off only on the page)
//   Sign off     accept and withdraw both go through
//   Done         refused (MILESTONE_DONE_CODE), as before
//
// Acceptance stays a person's act on the page (assertFromMilestonePage): that is
// acceptance.spec-591's to pin and is unchanged.
//
// TAGGED with tagAc → emits to the PROD memex.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { asc, eq, sql } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { MILESTONE_DONE_CODE, MILESTONE_NOT_STARTED_CODE } from "@memex/shared";
import { db } from "../../db/connection.js";
import { documentTags, documents, milestoneAcs, milestoneEvents } from "../../db/schema.js";
import type { RequestCtx } from "../mutate.js";
import { ConflictError } from "../../types/errors.js";
import { setMilestoneAcAcceptance } from "./acceptance.js";
import { addMilestoneAc } from "./acs.js";
import { removeMilestoneAc } from "./remove-ac.js";
import { changeMilestoneStage } from "./stage.js";
import { cleanupMilestoneFixtures, seedMilestoneMemex, type MilestoneFixtureMemex } from "./__test__/fixtures.js";
import {
  markDoneThroughStageMachine,
  seedAcceptanceMilestone,
  signOffAcceptanceMilestone,
  startAcceptanceMilestone,
  type AcceptanceFixture,
} from "./__test__/acceptance-fixtures.js";

const AC19 = "mindset-prod/memex-building-itself/specs/spec-608/acs/ac-19";

let fx: MilestoneFixtureMemex;
let ctx: RequestCtx;

beforeAll(async () => {
  fx = await seedMilestoneMemex("s608acc");
  ctx = { actorUserId: fx.actor.id, channel: "rest_ui" };
});

afterAll(async () => {
  await cleanupMilestoneFixtures();
});

async function acRow(ms: AcceptanceFixture) {
  const [row] = await db.select().from(milestoneAcs).where(eq(milestoneAcs.id, ms.acId));
  return row;
}

async function acceptanceKinds(ms: AcceptanceFixture): Promise<string[]> {
  const rows = await db
    .select({ kind: milestoneEvents.kind })
    .from(milestoneEvents)
    .where(eq(milestoneEvents.milestoneId, ms.milestoneId))
    .orderBy(asc(milestoneEvents.createdAt), asc(milestoneEvents.id));
  return rows.map((r) => r.kind).filter((k) => k === "ac_accepted" || k === "ac_acceptance_withdrawn");
}

async function refusal(op: Promise<unknown>): Promise<Error & { code?: string }> {
  const err = await op.then(
    () => null,
    (e: unknown) => e as Error,
  );
  expect(err, "expected the write to be refused").not.toBeNull();
  return err as Error & { code?: string };
}

/** Accept, then withdraw, and check each landed on the row and in history. */
async function acceptThenWithdraw(ms: AcceptanceFixture): Promise<void> {
  const accepted = await setMilestoneAcAcceptance(ctx, fx.memexId, ms.handle, ms.seq, { kind: "accept" });
  expect(accepted.acceptance).toMatchObject({ by: fx.actor.name });
  expect((await acRow(ms)).acceptedAt).toBeInstanceOf(Date);
  const withdrawn = await setMilestoneAcAcceptance(ctx, fx.memexId, ms.handle, ms.seq, { kind: "withdraw" });
  expect(withdrawn.acceptance).toBeNull();
  expect((await acRow(ms)).acceptedAt).toBeNull();
  expect(await acceptanceKinds(ms)).toEqual(["ac_accepted", "ac_acceptance_withdrawn"]);
}

describe("accepting a milestone AC, by stage (issue-1)", () => {
  it("refuses accepting and withdrawing in Plan, and writes nothing", async () => {
    tagAc(AC19);
    const ms = await seedAcceptanceMilestone(fx, "plan");
    const before = await acRow(ms);
    for (const change of [{ kind: "accept" }, { kind: "withdraw" }] as const) {
      const err = await refusal(setMilestoneAcAcceptance(ctx, fx.memexId, ms.handle, ms.seq, change));
      expect(err, change.kind).toBeInstanceOf(ConflictError);
      expect(err.code).toBe(MILESTONE_NOT_STARTED_CODE);
      expect(err.message).toBe(
        `${ms.handle} hasn't started, so its ACs can't be accepted yet. ACs are accepted once the milestone is In progress.`,
      );
    }
    expect(await acRow(ms)).toEqual(before);
    expect(await acceptanceKinds(ms)).toEqual([]);
  });

  it("accepts and withdraws in In progress", async () => {
    tagAc(AC19);
    const ms = await seedAcceptanceMilestone(fx, "progress");
    await startAcceptanceMilestone(fx, ms);
    await acceptThenWithdraw(ms);
  });

  it("accepts and withdraws in Sign off", async () => {
    tagAc(AC19);
    const ms = await seedAcceptanceMilestone(fx, "signoff");
    await signOffAcceptanceMilestone(fx, ms);
    await acceptThenWithdraw(ms);
  });

  it("refuses both on a Done milestone", async () => {
    tagAc(AC19);
    const ms = await seedAcceptanceMilestone(fx, "done");
    await signOffAcceptanceMilestone(fx, ms);
    await db
      .update(documents)
      .set({ status: "done", statusChangedAt: new Date() })
      .where(sql`${documents.id} IN (SELECT ${documentTags.docId} FROM ${documentTags} WHERE ${documentTags.tagId} = ${ms.tagId})`);
    await markDoneThroughStageMachine(fx, ms);
    for (const change of [{ kind: "withdraw" }, { kind: "accept" }] as const) {
      const err = await refusal(setMilestoneAcAcceptance(ctx, fx.memexId, ms.handle, ms.seq, change));
      expect(err, change.kind).toBeInstanceOf(ConflictError);
      expect(err.code).toBe(MILESTONE_DONE_CODE);
    }
  });

  it("refuses a REMOVED AC on a Done milestone as Done, as remove-ac does (Done is checked first)", async () => {
    tagAc(AC19);
    const ms = await seedAcceptanceMilestone(fx, "done-removed");
    const extra = await addMilestoneAc(ctx, fx.memexId, ms.handle, "Refunds arrive in a day");
    await startAcceptanceMilestone(fx, ms);
    await removeMilestoneAc(ctx, fx.memexId, ms.handle, extra.seq, { reason: "Out of scope" });
    await changeMilestoneStage(ctx, fx.memexId, ms.handle, "sign_off");
    await db
      .update(documents)
      .set({ status: "done", statusChangedAt: new Date() })
      .where(sql`${documents.id} IN (SELECT ${documentTags.docId} FROM ${documentTags} WHERE ${documentTags.tagId} = ${ms.tagId})`);
    await markDoneThroughStageMachine(fx, ms);
    const err = await refusal(setMilestoneAcAcceptance(ctx, fx.memexId, ms.handle, extra.seq, { kind: "accept" }));
    expect(err.code).toBe(MILESTONE_DONE_CODE);
  });
});
