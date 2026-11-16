// spec-591 t-1 — test-only: a milestone AC and a Spec in one Memex, made through the
// spec-590 write paths (so they work under the restricted memex_app role too), for the
// two sign-off tables' RLS tests to hang their rows on. Never imported by production code.

import type { RequestCtx } from "../../mutate.js";
import { addMilestoneAc, createMilestone } from "../index.js";
import { seedSpec, type MilestoneFixtureMemex } from "./fixtures.js";

export interface SignoffFixture {
  readonly milestoneAcId: string;
  readonly specId: string;
  readonly actorUserId: string;
  readonly actorName: string;
}

/** One milestone with one AC, and one Spec, in `fx`'s Memex. */
export async function seedMilestoneAcAndSpec(fx: MilestoneFixtureMemex, label: string): Promise<SignoffFixture> {
  const ctx: RequestCtx = { actorUserId: fx.actor.id, channel: "rest_ui" };
  const ms = await createMilestone(ctx, fx.memexId, {
    title: `Sign-off ${label}`,
    ownerUserId: fx.actor.id,
    tag: { kind: "new", value: `signoff-${label}` },
  });
  const ac = await addMilestoneAc(ctx, fx.memexId, ms.handle, "People can sign off");
  const spec = await seedSpec(fx.memexId);
  return { milestoneAcId: ac.id, specId: spec.id, actorUserId: fx.actor.id, actorName: fx.actor.name };
}
