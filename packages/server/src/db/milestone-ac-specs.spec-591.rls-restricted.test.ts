// spec-591 t-1 — milestone_ac_specs (a milestone AC's covering Specs, dec-7) under the
// RESTRICTED `memex_app` role.
//
// Runs ONLY under vitest.rls.config.ts, where the Drizzle singleton connects as the
// RLS-subject role production uses. In the owner suite RLS is bypassed (std-36: ENABLE,
// never FORCE). Here the policy itself must keep a link inside its Memex: written and read
// only under that Memex's tenant context, invisible to another tenant, and refused when
// written context-less or stamped with another Memex.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { db, runWithMemexId } from "./connection.js";
import { milestoneAcSpecs } from "./schema.js";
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
  a = await seedMilestoneMemex("acspecrlsa");
  b = await seedMilestoneMemex("acspecrlsb");
  fa = await seedMilestoneAcAndSpec(a, "rls-a");
});

afterAll(async () => {
  await cleanupMilestoneFixtures();
});

describe("spec-591: milestone_ac_specs under memex_app", () => {
  it("a link written under its Memex's context reads back there, and never under another tenant's", async () => {
    tagAc(AC_15);
    const [row] = await runWithMemexId(a.memexId, async () =>
      db
        .insert(milestoneAcSpecs)
        .values({
          memexId: a.memexId,
          milestoneAcId: fa.milestoneAcId,
          specId: fa.specId,
          actorUserId: fa.actorUserId,
          actorName: fa.actorName,
          channel: "rest_ui",
        })
        .returning({ id: milestoneAcSpecs.id }),
    );
    const own = await runWithMemexId(a.memexId, async () =>
      db.select().from(milestoneAcSpecs).where(eq(milestoneAcSpecs.id, row.id)),
    );
    expect(own).toHaveLength(1);
    const foreign = await runWithMemexId(b.memexId, async () =>
      db.select().from(milestoneAcSpecs).where(eq(milestoneAcSpecs.id, row.id)),
    );
    expect(foreign).toEqual([]);
  });

  it("refuses a link stamped with another Memex than the tenant context", async () => {
    tagAc(AC_15);
    const err = await failure(
      runWithMemexId(a.memexId, async () =>
        db
          .insert(milestoneAcSpecs)
          .values({ memexId: b.memexId, milestoneAcId: fa.milestoneAcId, specId: fa.specId, channel: "rest_ui" }),
      ),
    );
    expect(err).not.toBeNull();
    expect(String(err?.cause?.message ?? err?.message)).toMatch(/row-level security/);
  });

  it("refuses a context-less write", async () => {
    tagAc(AC_15);
    const err = await failure(
      db
        .insert(milestoneAcSpecs)
        .values({ memexId: a.memexId, milestoneAcId: fa.milestoneAcId, specId: fa.specId, channel: "rest_ui" }),
    );
    expect(err).not.toBeNull();
    expect(String(err?.cause?.message ?? err?.message)).toMatch(/row-level security/);
  });
});
