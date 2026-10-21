// spec-590 t-10 — the Milestones settings check and apply under the RESTRICTED
// `memex_app` role (std-36).
//
// Runs ONLY under vitest.rls.config.ts. In the owner suite RLS is bypassed (ENABLE, never
// FORCE), so the explicit memex_id filters alone would pass there. Here they prove the
// check and the apply run under the named Memex's tenant context THEMSELVES — memex_app
// with no app.memex_id sees no tags, milestones or links — and that a neighbouring
// Memex's bound tag in the same group is neither read nor renamed.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { db, runWithMemexId } from "../db/connection.js";
import { tags } from "../db/schema.js";
import type { RequestCtx } from "./mutate.js";
import { applyMilestoneSettings, checkMilestoneSettings } from "./memexes.js";
import { createMilestone } from "./milestones/index.js";
import {
  cleanupMilestoneFixtures,
  linkTag,
  seedMilestoneMemex,
  seedSpec,
  seedTag,
  type MilestoneFixtureMemex,
} from "./milestones/__test__/fixtures.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-590/acs/ac-${n}`;

let a: MilestoneFixtureMemex;
let b: MilestoneFixtureMemex;
let ctxA: RequestCtx;
let alphaA: string;
let alphaB: string;

async function scopeOf(memexId: string, tagId: string): Promise<string | null> {
  const [row] = await runWithMemexId(memexId, async () => db.select().from(tags).where(eq(tags.id, tagId)));
  return row.scope;
}

beforeAll(async () => {
  a = await seedMilestoneMemex("msetrlsa");
  b = await seedMilestoneMemex("msetrlsb");
  ctxA = { actorUserId: a.actor.id, channel: "rest_ui" };
  for (const fx of [a, b]) {
    const spec = await seedSpec(fx.memexId);
    const tagId = await seedTag(fx.memexId, "alpha");
    await linkTag(fx.memexId, tagId, [spec.id]);
    await createMilestone({ actorUserId: fx.actor.id, channel: "rest_ui" }, fx.memexId, {
      title: "Alpha",
      ownerUserId: fx.actor.id,
      tag: { kind: "existing", tagId },
    });
    if (fx === a) alphaA = tagId;
    else alphaB = tagId;
  }
});

afterAll(async () => {
  await cleanupMilestoneFixtures();
});

describe("Milestones settings under memex_app (std-36)", () => {
  it("the check sees this Memex's bound tags and Specs only", async () => {
    tagAc(AC(31));
    const check = await checkMilestoneSettings(a.memexId, { milestoneTagGroup: "release" });
    expect(check).toMatchObject({ ok: true, summary: "Renames 1 tag (used on 1 Spec)" });
  });

  it("switching on reads this Memex's doubles", async () => {
    tagAc(AC(33));
    const spec = await seedSpec(a.memexId);
    const one = await seedTag(a.memexId, "dbl-one");
    const two = await seedTag(a.memexId, "dbl-two");
    await linkTag(a.memexId, one, [spec.id]);
    await linkTag(a.memexId, two, [spec.id]);
    const check = await checkMilestoneSettings(a.memexId, { milestonesEnabled: true });
    expect(check.clashes.map((c) => c.specs[0].handle)).toEqual([spec.handle]);
    expect((await checkMilestoneSettings(b.memexId, { milestonesEnabled: true })).ok).toBe(true);
  });

  it("the apply renames this Memex's bound tag and leaves the neighbour's alone", async () => {
    tagAc(AC(31));
    await applyMilestoneSettings(a.memexId, { milestoneTagGroup: "release" }, ctxA);
    expect(await scopeOf(a.memexId, alphaA)).toBe("release");
    expect(await scopeOf(b.memexId, alphaB)).toBe("milestone");
  });
});
