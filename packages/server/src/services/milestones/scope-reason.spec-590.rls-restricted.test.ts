// spec-590 t-25 — adding a reason later, under the RESTRICTED `memex_app` role.
//
// Runs ONLY under vitest.rls.config.ts, where the Drizzle singleton connects as the
// RLS-subject role production uses (std-36: ENABLE, never FORCE, so the owner suite
// bypasses RLS). It proves the write runs under the named Memex's tenant context itself,
// and that another Memex's event is neither found nor written.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { db, runWithMemexId } from "../../db/connection.js";
import { milestoneEvents } from "../../db/schema.js";
import type { RequestCtx } from "../mutate.js";
import { setTagOnDoc } from "../tags.js";
import { NotFoundError } from "../../types/errors.js";
import { addScopeChangeReason, createMilestone, findMilestone } from "./index.js";
import { cleanupMilestoneFixtures, seedMilestoneMemex, seedSpec, type MilestoneFixtureMemex } from "./__test__/fixtures.js";

const AC_48 = "mindset-prod/memex-building-itself/specs/spec-590/acs/ac-48";

let a: MilestoneFixtureMemex;
let b: MilestoneFixtureMemex;

/** A milestone of `fx` with one reason-less spec_joined event. */
async function reasonlessJoin(fx: MilestoneFixtureMemex, value: string) {
  const ctx: RequestCtx = { actorUserId: fx.actor.id, channel: "mcp" };
  const ms = await createMilestone(ctx, fx.memexId, { title: value, ownerUserId: fx.actor.id, tag: { kind: "new", value } });
  const spec = await seedSpec(fx.memexId);
  const head = await runWithMemexId(fx.memexId, () => findMilestone(fx.memexId, ms.handle));
  await setTagOnDoc(ctx, fx.memexId, spec.id, head.tag, fx.actor.id);
  const [event] = await runWithMemexId(fx.memexId, async () =>
    db.select().from(milestoneEvents).where(eq(milestoneEvents.milestoneId, ms.id)),
  ).then((rows) => rows.filter((r) => r.kind === "spec_joined"));
  return { ms, event };
}

beforeAll(async () => {
  a = await seedMilestoneMemex("msreasonrlsa");
  b = await seedMilestoneMemex("msreasonrlsb");
});

afterAll(async () => {
  await cleanupMilestoneFixtures();
});

describe("spec-590 t-25 under memex_app", () => {
  it("adds a reason in its own Memex, and cannot reach another Memex's event", async () => {
    tagAc(AC_48);
    const own = await reasonlessJoin(a, "rls-own");
    const foreign = await reasonlessJoin(b, "rls-foreign");
    const adder: RequestCtx = { actorUserId: a.member.id, channel: "rest_ui" };

    const out = await addScopeChangeReason(adder, a.memexId, own.ms.handle, own.event.id, "Tenant-scoped");
    expect(out.event).toMatchObject({ reason: "Tenant-scoped", reasonAddedByName: a.member.name });

    const err = await addScopeChangeReason(adder, a.memexId, own.ms.handle, foreign.event.id, "Cross-tenant").then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(NotFoundError);
    const [still] = await runWithMemexId(b.memexId, async () =>
      db.select().from(milestoneEvents).where(eq(milestoneEvents.id, foreign.event.id)),
    );
    expect(still).toMatchObject({ reason: null, reasonAddedAt: null });
  });
});
