// spec-591 t-3 — test-only: a milestone with one AC and a member Spec (carrying its
// bound tag), for the acceptance and evidence tests. The milestone and AC are made
// through the spec-590 write paths, and every read runs under the Memex's own RLS
// context, so the same fixtures serve the owner suite and the
// restricted-role suite. Nothing here writes a row directly (the std-8 static scan
// covers this directory); the test files that need a stage set it themselves.
// Never imported by production code.

import { eq } from "drizzle-orm";
import { db, runWithMemexId } from "../../../db/connection.js";
import { milestones } from "../../../db/schema.js";
import type { RequestCtx } from "../../mutate.js";
import { addMilestoneAc, createMilestone } from "../index.js";
import { linkTag, seedSpec, type FixtureSpec, type MilestoneFixtureMemex } from "./fixtures.js";

export interface AcceptanceFixture {
  readonly milestoneId: string;
  readonly handle: string;
  readonly tagId: string;
  readonly acId: string;
  readonly seq: number;
  /** A live Spec carrying the milestone's tag. */
  readonly member: FixtureSpec;
}

let labelSeq = 0;

/** One milestone (owned by `fx.actor`) with one AC and one member Spec. */
export async function seedAcceptanceMilestone(fx: MilestoneFixtureMemex, label: string): Promise<AcceptanceFixture> {
  labelSeq += 1;
  const ctx: RequestCtx = { actorUserId: fx.actor.id, channel: "rest_ui" };
  const ms = await createMilestone(ctx, fx.memexId, {
    title: `Acceptance ${label}`,
    ownerUserId: fx.actor.id,
    tag: { kind: "new", value: `accept-${label}-${labelSeq}` },
  });
  const ac = await addMilestoneAc(ctx, fx.memexId, ms.handle, "Customers can pay by card");
  const [row] = await runWithMemexId(fx.memexId, async () =>
    db.select({ tagId: milestones.tagId }).from(milestones).where(eq(milestones.documentId, ms.id)),
  );
  const member = await seedSpec(fx.memexId, { status: "build" });
  await linkTag(fx.memexId, row.tagId, [member.id]);
  return { milestoneId: ms.id, handle: ms.handle, tagId: row.tagId, acId: ac.id, seq: ac.seq, member };
}
