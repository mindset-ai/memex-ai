// ENTERPRISE EDITION — Memex Enterprise License (see LICENSE_EE.md).
//
// spec-692 t-2 — the accept path, the drain and the reads under the RESTRICTED `memex_app`
// role production uses (vitest.rls.config.ts) [per std-36 cl-25]. The owner suite bypasses
// RLS, so only here does it show that every write and read runs inside its Memex's tenant
// context, that the drain finds its work through outcome_events_backlog() as the runtime
// role, and that one Memex's reads never return another's numbers.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { db, runWithMemexId } from "../../../db/connection.js";
import { milestoneAcs } from "../../../db/schema.js";
import { outcomeEvents } from "../../../db/.ee/outcomes/schema.js";
import { acceptOutcomeEvents } from "./accept.js";
import { drainAllOutcomePending } from "./drain.js";
import { readMeasuredBehaviours, readOutcomeHealth } from "./counts.js";
import { mintOutcomeSendingKey } from "./sending-keys.js";
import { OutcomeRateLimiter } from "./rate-limit.js";
import {
  cleanupMilestoneFixtures,
  seedMilestoneMemex,
  type MilestoneFixtureMemex,
} from "../../milestones/__test__/fixtures.js";
import { seedMilestoneAcAndSpec, type SignoffFixture } from "../../milestones/__test__/signoff-fixtures.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-692/acs/ac-${n}`;

let a: MilestoneFixtureMemex;
let b: MilestoneFixtureMemex;
let fa: SignoffFixture;
let fb: SignoffFixture;
let outcomeA: string;
let outcomeB: string;

const measure = (m: MilestoneFixtureMemex, acId: string, key: string) =>
  runWithMemexId(m.memexId, async () => {
    await db
      .update(milestoneAcs)
      .set({ measureEventKey: key, measureTarget: 10, measureWindowDays: 7 })
      .where(eq(milestoneAcs.id, acId));
    const [row] = await db.select({ m: milestoneAcs.milestoneId }).from(milestoneAcs).where(eq(milestoneAcs.id, acId));
    return row.m;
  });

beforeAll(async () => {
  a = await seedMilestoneMemex("oerlsa");
  b = await seedMilestoneMemex("oerlsb");
  fa = await seedMilestoneAcAndSpec(a, "oerls-a");
  fb = await seedMilestoneAcAndSpec(b, "oerls-b");
  outcomeA = await measure(a, fa.milestoneAcId, "rls.step");
  outcomeB = await measure(b, fb.milestoneAcId, "rls.step");
});

afterAll(async () => {
  for (const m of [a, b]) {
    await runWithMemexId(m.memexId, () => db.delete(outcomeEvents).where(eq(outcomeEvents.memexId, m.memexId)));
  }
  await cleanupMilestoneFixtures();
});

describe("spec-692 t-2 under memex_app: accept, drain and read stay inside their Memex", () => {
  it("accepts, counts and reads back as the runtime role, and B's numbers never appear in A's read", async () => {
    tagAc(AC(4));
    tagAc(AC(2));
    tagAc(AC(8));
    const limiter = new OutcomeRateLimiter();
    const keyA = await mintOutcomeSendingKey(a.memexId, "rls-a", a.actor.id);
    const keyB = await mintOutcomeSendingKey(b.memexId, "rls-b", b.actor.id);
    const at = new Date(Date.now() - 60_000).toISOString();
    const mk = (i: number, subject: string) => ({ event_id: `rls-${i}`, event_key: "rls.step", subject, occurred_at: at });

    const ra = await acceptOutcomeEvents(keyA.row, [mk(1, "x"), mk(2, "y"), mk(3, "x"), { event_key: "bad" }], { limiter });
    expect(ra).toMatchObject({ accepted: 3, refused: 1 });
    const rb = await acceptOutcomeEvents(keyB.row, [mk(1, "p"), mk(2, "q"), mk(3, "r"), mk(4, "s"), mk(5, "t")], { limiter });
    expect(rb).toMatchObject({ accepted: 5 });

    await drainAllOutcomePending();

    const [stepA] = await readMeasuredBehaviours(a.memexId, outcomeA);
    expect(stepA).toMatchObject({ eventKey: "rls.step", target: 10, windowDays: 7, count: 2 });
    expect(stepA.dailySeries.at(-1)?.count).toBe(2);
    expect(stepA.lastEventAt).not.toBeNull();
    const [stepB] = await readMeasuredBehaviours(b.memexId, outcomeB);
    expect(stepB.count).toBe(5);

    // Asking A's context for B's Outcome finds nothing: RLS hides B's behaviours.
    expect(await readMeasuredBehaviours(a.memexId, outcomeB)).toEqual([]);

    const healthA = await readOutcomeHealth(a.memexId, [stepA]);
    expect(healthA.refusalsLast24h).toBe(1);
    expect(healthA.recentRefusals.map((r) => r.reason)).toEqual(["invalid_event"]);
    const healthB = await readOutcomeHealth(b.memexId, [stepB]);
    expect(healthB.refusalsLast24h).toBe(0);
  });
});
