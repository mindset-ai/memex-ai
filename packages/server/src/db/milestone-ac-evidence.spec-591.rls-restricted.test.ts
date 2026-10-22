// spec-591 t-1 — milestone_ac_evidence (a milestone AC's evidence notes, dec-7) under the
// RESTRICTED `memex_app` role.
//
// Runs ONLY under vitest.rls.config.ts, where the Drizzle singleton connects as the
// RLS-subject role production uses. In the owner suite RLS is bypassed (std-36: ENABLE,
// never FORCE). Here the policy itself must keep a note inside its Memex: written, read and
// soft-deleted only under that Memex's tenant context, invisible to another tenant, and
// refused when written context-less or stamped with another Memex.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { db, runWithMemexId } from "./connection.js";
import { milestoneAcEvidence } from "./schema.js";
import {
  cleanupMilestoneFixtures,
  seedMilestoneMemex,
  type MilestoneFixtureMemex,
} from "../services/milestones/__test__/fixtures.js";
import { seedMilestoneAcAndSpec, type SignoffFixture } from "../services/milestones/__test__/signoff-fixtures.js";

const AC_15 = "mindset-prod/memex-building-itself/specs/spec-591/acs/ac-15";

let a: MilestoneFixtureMemex;
let b: MilestoneFixtureMemex;
let fa: SignoffFixture;

const failure = (op: Promise<unknown>) =>
  op.then(
    () => null,
    (e: unknown) => e as { cause?: { message?: string }; message?: string },
  );

beforeAll(async () => {
  a = await seedMilestoneMemex("acevidrlsa");
  b = await seedMilestoneMemex("acevidrlsb");
  fa = await seedMilestoneAcAndSpec(a, "rls-a");
});

afterAll(async () => {
  await cleanupMilestoneFixtures();
});

describe("spec-591: milestone_ac_evidence under memex_app", () => {
  it("a note written and soft-deleted under its Memex's context reads back there, and never under another tenant's", async () => {
    tagAc(AC_15);
    const [row] = await runWithMemexId(a.memexId, async () =>
      db
        .insert(milestoneAcEvidence)
        .values({
          memexId: a.memexId,
          milestoneAcId: fa.milestoneAcId,
          body: "Shipped in PR #12: https://example.test/pr/12",
          actorUserId: fa.actorUserId,
          actorName: fa.actorName,
          channel: "rest_ui",
        })
        .returning({ id: milestoneAcEvidence.id }),
    );
    const where = eq(milestoneAcEvidence.id, row.id);
    // Another tenant's soft delete matches nothing; the author's lands.
    const foreignRemove = await runWithMemexId(b.memexId, async () =>
      db
        .update(milestoneAcEvidence)
        .set({ removedAt: new Date(), removedByUserId: b.actor.id, removedByName: b.actor.name })
        .where(where)
        .returning({ id: milestoneAcEvidence.id }),
    );
    expect(foreignRemove).toEqual([]);
    await runWithMemexId(a.memexId, async () =>
      db
        .update(milestoneAcEvidence)
        .set({ removedAt: new Date(), removedByUserId: fa.actorUserId, removedByName: fa.actorName })
        .where(where),
    );
    const [own] = await runWithMemexId(a.memexId, async () => db.select().from(milestoneAcEvidence).where(where));
    expect(own).toMatchObject({ removedByUserId: fa.actorUserId, removedByName: fa.actorName });
    const foreign = await runWithMemexId(b.memexId, async () => db.select().from(milestoneAcEvidence).where(where));
    expect(foreign).toEqual([]);
  });

  it("refuses a note stamped with another Memex than the tenant context", async () => {
    tagAc(AC_15);
    const err = await failure(
      runWithMemexId(a.memexId, async () =>
        db
          .insert(milestoneAcEvidence)
          .values({ memexId: b.memexId, milestoneAcId: fa.milestoneAcId, body: "x", channel: "rest_ui" }),
      ),
    );
    expect(err).not.toBeNull();
    expect(String(err?.cause?.message ?? err?.message)).toMatch(/row-level security/);
  });

  it("refuses a context-less write", async () => {
    tagAc(AC_15);
    const err = await failure(
      db.insert(milestoneAcEvidence).values({ memexId: a.memexId, milestoneAcId: fa.milestoneAcId, body: "x", channel: "rest_ui" }),
    );
    expect(err).not.toBeNull();
    expect(String(err?.cause?.message ?? err?.message)).toMatch(/row-level security/);
  });
});
