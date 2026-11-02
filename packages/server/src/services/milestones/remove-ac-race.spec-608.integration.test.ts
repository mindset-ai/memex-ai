// spec-608 t-3 (dec-1) — the Start race. removeMilestoneAc decides its hoisted refusals from
// an UNLOCKED stage read (readMilestoneStage, std-53), then re-checks the same rules under the
// milestone's row lock. This proves the re-check is what closes the race: the milestone moves
// to In progress between the unlocked read and the transaction, and a removal the read
// allowed (an agent's, or a person's without a reason) is still refused, writing nothing.
//
// The seam is the module boundary the service already has: write-context.ts is mocked to
// run the real readMilestoneStage and THEN apply the move, so no export is widened for the
// test (std-51). In its own file because vi.mock applies to the whole file.
//
// TAGGED with tagAc → emits to the PROD memex.

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { AC_REMOVAL_NEEDS_REASON_CODE } from "@memex/shared";
import { db } from "../../db/connection.js";
import { milestoneAcs, milestoneEvents, milestones } from "../../db/schema.js";
import { ValidationError } from "../../types/errors.js";
import type { RequestCtx } from "../mutate.js";
import { removeMilestoneAc } from "./remove-ac.js";
import { cleanupMilestoneFixtures, seedMilestoneMemex, type MilestoneFixtureMemex } from "./__test__/fixtures.js";
import { seedAcceptanceMilestone, type AcceptanceFixture } from "./__test__/acceptance-fixtures.js";

const race = vi.hoisted(() => ({ after: null as null | (() => Promise<void>) }));

vi.mock("./write-context.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("./write-context.js")>();
  return {
    ...real,
    // The real unlocked read, then whatever lands before the transaction opens.
    readMilestoneStage: async (...args: Parameters<typeof real.readMilestoneStage>) => {
      const seen = await real.readMilestoneStage(...args);
      const between = race.after;
      race.after = null;
      if (between) await between();
      return seen;
    },
  };
});

const AC_13 = "mindset-prod/memex-building-itself/specs/spec-608/acs/ac-13";

let fx: MilestoneFixtureMemex;

beforeAll(async () => {
  fx = await seedMilestoneMemex("s608rmrace");
});

afterAll(async () => {
  await cleanupMilestoneFixtures();
});

/** A Start landing between the unlocked read and the lock: the stage alone, as a direct write. */
const startsInBetween = (ms: AcceptanceFixture) => async () => {
  await db.update(milestones).set({ stage: "in_progress" }).where(eq(milestones.documentId, ms.milestoneId));
};

async function stateOf(ms: AcceptanceFixture) {
  const [ac] = await db.select().from(milestoneAcs).where(eq(milestoneAcs.id, ms.acId));
  const events = await db
    .select()
    .from(milestoneEvents)
    .where(and(eq(milestoneEvents.milestoneId, ms.milestoneId), eq(milestoneEvents.kind, "ac_removed")));
  return { status: ac.status, removals: events.length };
}

async function refusal(op: Promise<unknown>): Promise<Error & { code?: string }> {
  const err = await op.then(
    () => null,
    (e: unknown) => e as Error & { code?: string },
  );
  expect(err, "expected the removal to be refused").not.toBeNull();
  return err as Error & { code?: string };
}

describe("removeMilestoneAc re-checks the stage under the lock", () => {
  it("with no Start in between, an agent's reason-less removal in Plan goes through", async () => {
    tagAc(AC_13);
    const ms = await seedAcceptanceMilestone(fx, "race-control");
    const agent: RequestCtx = { actorUserId: fx.member.id, channel: "mcp" };
    await removeMilestoneAc(agent, fx.memexId, ms.handle, ms.seq, {});
    expect(await stateOf(ms)).toEqual({ status: "removed", removals: 1 });
  });

  it("an agent's removal the Plan read allowed is refused once Start lands before the lock", async () => {
    tagAc(AC_13);
    const ms = await seedAcceptanceMilestone(fx, "race-agent");
    race.after = startsInBetween(ms);
    const agent: RequestCtx = { actorUserId: fx.member.id, channel: "mcp" };
    const err = await refusal(removeMilestoneAc(agent, fx.memexId, ms.handle, ms.seq, {}));
    expect(race.after).toBeNull();
    expect(err).toBeInstanceOf(ValidationError);
    expect(err.message).toMatch(/is done by a person, on the milestone page/);
    expect(await stateOf(ms)).toEqual({ status: "active", removals: 0 });
  });

  it("a person's reason-less removal the Plan read allowed is refused once Start lands before the lock", async () => {
    tagAc(AC_13);
    const ms = await seedAcceptanceMilestone(fx, "race-person");
    race.after = startsInBetween(ms);
    const person: RequestCtx = { actorUserId: fx.actor.id, channel: "rest_ui" };
    const err = await refusal(removeMilestoneAc(person, fx.memexId, ms.handle, ms.seq, {}));
    expect(race.after).toBeNull();
    expect(err).toBeInstanceOf(ValidationError);
    expect(err.code).toBe(AC_REMOVAL_NEEDS_REASON_CODE);
    expect(await stateOf(ms)).toEqual({ status: "active", removals: 0 });
  });
});
