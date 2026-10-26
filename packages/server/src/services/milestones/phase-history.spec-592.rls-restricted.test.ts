// spec-592 t-2 (dec-4; ac-12) — a member Spec's phase history, under the RESTRICTED
// `memex_app` role.
//
// Runs ONLY under vitest.rls.config.ts, where the Drizzle singleton connects as the
// RLS-subject role production uses (std-36: ENABLE, never FORCE, so the owner suite
// bypasses RLS). It proves, with the caller's tenant context in force as every route
// sets it:
//   - the membership lookup (document_tags → milestones → the switch) and the
//     spec_phase_changed insert both pass RLS, so a member Spec's phase change is recorded;
//   - the lookup stays in the Spec's own Memex: a stray link to another Memex's bound tag
//     records nothing on that Memex's milestone.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { db, runWithMemexId } from "../../db/connection.js";
import { documentTags, milestoneEvents } from "../../db/schema.js";
import type { RequestCtx } from "../mutate.js";
import { updateDocStatus } from "../documents.js";
import { setTagOnDoc } from "../tags.js";
import { createMilestone, findMilestone } from "./index.js";
import { cleanupMilestoneFixtures, seedMilestoneMemex, seedSpec, type MilestoneFixtureMemex } from "./__test__/fixtures.js";

const AC12 = "mindset-prod/memex-building-itself/specs/spec-592/acs/ac-12";

let a: MilestoneFixtureMemex;
let b: MilestoneFixtureMemex;

/** A milestone of `fx` and a Spec that carries its tag (through the tag service). */
async function member(fx: MilestoneFixtureMemex, value: string) {
  const ctx: RequestCtx = { actorUserId: fx.actor.id, channel: "rest_ui" };
  const ms = await createMilestone(ctx, fx.memexId, { title: value, ownerUserId: fx.actor.id, tag: { kind: "new", value } });
  const spec = await seedSpec(fx.memexId, { status: "build" });
  const head = await runWithMemexId(fx.memexId, () => findMilestone(fx.memexId, ms.handle));
  await setTagOnDoc(ctx, fx.memexId, spec.id, head.tag, fx.actor.id);
  return { ms, spec, ctx, tagId: head.tag.id };
}

const phaseRows = async (fx: MilestoneFixtureMemex, milestoneId: string) =>
  (
    await runWithMemexId(fx.memexId, async () =>
      db.select().from(milestoneEvents).where(eq(milestoneEvents.milestoneId, milestoneId)),
    )
  )
    .filter((r) => r.kind === "spec_phase_changed")
    .map((r) => [r.specId, r.fromValue, r.toValue, r.actorName, r.channel]);

beforeAll(async () => {
  a = await seedMilestoneMemex("s592phrlsa");
  b = await seedMilestoneMemex("s592phrlsb");
});

afterAll(async () => {
  await cleanupMilestoneFixtures();
});

describe("spec-592 t-2 under memex_app", () => {
  it("records a member Spec's phase change in its own Memex only", async () => {
    tagAc(AC12);
    const own = await member(a, "rls-phase");
    const foreign = await member(b, "rls-phase");
    // A stray link from A's Spec to B's bound tag (single-column FKs allow it).
    await runWithMemexId(a.memexId, async () =>
      db.insert(documentTags).values({ memexId: a.memexId, docId: own.spec.id, tagId: foreign.tagId }),
    );

    await runWithMemexId(a.memexId, () => updateDocStatus(a.memexId, own.spec.id, "verify", { ctx: own.ctx }));

    expect(await phaseRows(a, own.ms.id)).toEqual([
      [own.spec.id, { phase: "build" }, { phase: "verify" }, a.actor.name, "rest_ui"],
    ]);
    expect(await phaseRows(b, foreign.ms.id)).toEqual([]);
  });
});
