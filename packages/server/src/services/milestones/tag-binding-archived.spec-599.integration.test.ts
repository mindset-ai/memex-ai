// spec-599 (ac-17, dec-1) — the backstop in recordScopeChange: no Spec joins an ARCHIVED
// milestone, whatever route tagged it.
//
// The tag service refuses applying an archived tag, and archiving a milestone archives its
// tag. But a milestone archived before this release kept a live tag (migration 0178
// backfills those), so the join refusal is also enforced where every join is recorded.
// This file builds that pre-release shape directly (the milestone's documents row archived,
// its tag left live) and drives the real tag write: the join is refused with the archived
// sentence and nothing is written; a member Spec still LEAVES it (dec-1).
//
// TAGGED with tagAc → emits to the PROD memex.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { MILESTONE_ARCHIVED_CODE } from "@memex/shared";
import { db, runWithMemexId } from "../../db/connection.js";
import { documentTags, documents, milestoneEvents } from "../../db/schema.js";
import type { RequestCtx } from "../mutate.js";
import { removeTagFromDoc, setTagOnDoc } from "../tags.js";
import { createMilestone, startMilestone } from "./index.js";
import { cleanupMilestoneFixtures, linkTag, seedMilestoneMemex, seedSpec, type MilestoneFixtureMemex } from "./__test__/fixtures.js";

const AC_17 = "mindset-prod/memex-building-itself/specs/spec-599/acs/ac-17";

let fx: MilestoneFixtureMemex;
let ctx: RequestCtx;
let n = 0;

/** A started milestone archived the pre-release way: its documents row only, its tag live. */
async function archivedTheOldWay() {
  n += 1;
  const ms = await createMilestone(ctx, fx.memexId, {
    title: `Old archive ${n}`,
    ownerUserId: fx.actor.id,
    targetDate: "2027-03-01",
    tag: { kind: "new", value: `old-archive-${n}-${Date.now().toString(36)}` },
  });
  const member = await seedSpec(fx.memexId);
  await linkTag(fx.memexId, ms.tag.id, [member.id]);
  await startMilestone(ctx, fx.memexId, ms.handle);
  // Fixture write: the shape a milestone archived before spec-599 has (tag left live).
  await db
    .update(documents)
    .set({ archivedAt: new Date(), archiveReason: "Shelved", archivedByName: fx.actor.name })
    .where(eq(documents.id, ms.id));
  return { ms, member };
}

const eventsOf = async (milestoneId: string, kind: "spec_joined" | "spec_left") =>
  runWithMemexId(fx.memexId, async () =>
    db
      .select({ specId: milestoneEvents.specId })
      .from(milestoneEvents)
      .where(and(eq(milestoneEvents.milestoneId, milestoneId), eq(milestoneEvents.kind, kind))),
  );

beforeAll(async () => {
  fx = await seedMilestoneMemex("s599join");
  ctx = { actorUserId: fx.actor.id, channel: "rest_ui" };
});

afterAll(async () => {
  await cleanupMilestoneFixtures();
});

describe("spec-599 ac-17: no Spec joins an archived milestone, even through a still-live tag", () => {
  it("tagging a Spec with the archived milestone's live tag is refused with the archived sentence; nothing is written", async () => {
    tagAc(AC_17);
    const { ms } = await archivedTheOldWay();
    const newcomer = await seedSpec(fx.memexId);
    const err = await runWithMemexId(fx.memexId, () =>
      setTagOnDoc(ctx, fx.memexId, newcomer.id, { id: ms.tag.id, scope: ms.tag.scope, value: ms.tag.value } as never),
    ).catch((e: unknown) => e);
    expect(err).toMatchObject({ code: MILESTONE_ARCHIVED_CODE, message: `${ms.handle} is archived. Restore it to change it.` });
    const links = await db
      .select()
      .from(documentTags)
      .where(and(eq(documentTags.docId, newcomer.id), eq(documentTags.tagId, ms.tag.id)));
    expect(links).toEqual([]);
    expect((await eventsOf(ms.id, "spec_joined")).map((r) => r.specId)).not.toContain(newcomer.id);
  });

  it("a member Spec still leaves the archived milestone, recorded in its history", async () => {
    tagAc(AC_17);
    const { ms, member } = await archivedTheOldWay();
    await runWithMemexId(fx.memexId, () => removeTagFromDoc(ctx, fx.memexId, member.id, ms.tag.id));
    expect((await eventsOf(ms.id, "spec_left")).map((r) => r.specId)).toContain(member.id);
  });
});
