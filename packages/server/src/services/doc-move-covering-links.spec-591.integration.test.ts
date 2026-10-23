// spec-591 t-19 (dec-13, ac-37) — moving a Spec that covers a milestone AC to another
// Memex. milestone_ac_specs' composite FK (spec_id, memex_id) → documents(id, memex_id)
// keeps a covering link inside one Memex, so before 0173 move_doc's documents UPDATE
// violated it and the move 500'd. 0173's move_doc deletes the moving Spec's covering
// links first (the spec-293 precedent for links that would cross the tenant wall), and
// the move goes ahead. Driven through the real move path (moveDoc → move_doc), with the
// link and the acceptance made through the milestone services a person uses.
//
// TAGGED with tagAc → emits to the PROD memex.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { db } from "../db/connection.js";
import { documents, milestoneAcSpecs, milestoneAcs, orgMemberships } from "../db/schema.js";
import type { RequestCtx } from "./mutate.js";
import { moveDoc } from "./doc-move.js";
import { editMilestoneAcEvidence, setMilestoneAcAcceptance } from "./milestones/index.js";
import {
  cleanupMilestoneFixtures,
  seedMilestoneMemex,
  type MilestoneFixtureMemex,
} from "./milestones/__test__/fixtures.js";
import { seedAcceptanceMilestone } from "./milestones/__test__/acceptance-fixtures.js";

const AC37 = "mindset-prod/memex-building-itself/specs/spec-591/acs/ac-37";

let source: MilestoneFixtureMemex;
let target: MilestoneFixtureMemex;
let pageCtx: RequestCtx;

beforeAll(async () => {
  source = await seedMilestoneMemex("s591t19mv");
  target = await seedMilestoneMemex("s591t19mv-to");
  // The mover must be a member of BOTH Memexes (move_doc's own check).
  await db.insert(orgMemberships).values({ userId: source.actor.id, orgId: target.orgId, role: "member" });
  pageCtx = { actorUserId: source.actor.id, channel: "rest_ui" };
});

afterAll(async () => {
  await cleanupMilestoneFixtures();
});

describe("moving a covering Spec to another Memex (dec-13)", () => {
  it("succeeds, deletes the Spec's covering links, and leaves the milestone AC and its acceptance unchanged", async () => {
    tagAc(AC37);
    const ms = await seedAcceptanceMilestone(source, "move");
    await editMilestoneAcEvidence(pageCtx, source.memexId, ms.handle, ms.seq, { covers: [ms.member.handle] });
    await setMilestoneAcAcceptance(pageCtx, source.memexId, ms.handle, ms.seq, {
      kind: "accept",
      exception: "Amex lands next quarter",
    });
    const links = await db.select().from(milestoneAcSpecs).where(eq(milestoneAcSpecs.specId, ms.member.id));
    expect(links).toHaveLength(1);
    const [acBefore] = await db.select().from(milestoneAcs).where(eq(milestoneAcs.id, ms.acId));

    const moved = await moveDoc(source.memexId, ms.member.id, target.memexId, pageCtx);

    expect(moved.toMemexId).toBe(target.memexId);
    const [doc] = await db.select({ memexId: documents.memexId }).from(documents).where(eq(documents.id, ms.member.id));
    expect(doc.memexId).toBe(target.memexId);

    // No covering link names the Spec, in either Memex.
    expect(await db.select().from(milestoneAcSpecs).where(eq(milestoneAcSpecs.specId, ms.member.id))).toEqual([]);
    expect(await db.select().from(milestoneAcSpecs).where(eq(milestoneAcSpecs.memexId, target.memexId))).toEqual([]);

    // The milestone AC and its acceptance stand exactly as they were.
    const [acAfter] = await db.select().from(milestoneAcs).where(eq(milestoneAcs.id, ms.acId));
    expect(acAfter).toEqual(acBefore);
    expect(acAfter.acceptedAt).not.toBeNull();
    expect(acAfter.exception).toBe("Amex lands next quarter");
  });

  it("leaves another Spec's covering link on the same AC alone", async () => {
    tagAc(AC37);
    const ms = await seedAcceptanceMilestone(source, "move-other");
    const second = await seedAcceptanceMilestone(source, "move-other-b");
    // Cover ms's AC with its own member only; the second milestone's link is the bystander.
    await editMilestoneAcEvidence(pageCtx, source.memexId, ms.handle, ms.seq, { covers: [ms.member.handle] });
    await editMilestoneAcEvidence(pageCtx, source.memexId, second.handle, second.seq, { covers: [second.member.handle] });

    await moveDoc(source.memexId, ms.member.id, target.memexId, pageCtx);

    const kept = await db.select().from(milestoneAcSpecs).where(eq(milestoneAcSpecs.specId, second.member.id));
    expect(kept).toHaveLength(1);
    expect(kept[0].memexId).toBe(source.memexId);
  });
});
