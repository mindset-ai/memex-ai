// spec-593 t-2 — a move's reason, under the RESTRICTED `memex_app` role. The RLS twin of
// scope-reason.spec-593.integration.test.ts, beside spec-590's own twin (kept apart so each
// file emits for one Spec).
//
// Runs ONLY under vitest.rls.config.ts, where the Drizzle singleton connects as the
// RLS-subject role production uses (std-36: ENABLE, never FORCE, so the owner suite
// bypasses RLS). It proves the move's pair read, the second milestone's lock and the
// two-row UPDATE all run under the named Memex's tenant context, and that another
// Memex's move is neither found nor written.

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

const AC_17 = "mindset-prod/memex-building-itself/specs/spec-593/acs/ac-17";

let a: MilestoneFixtureMemex;
let b: MilestoneFixtureMemex;

async function newMilestone(fx: MilestoneFixtureMemex, ctx: RequestCtx, value: string) {
  const ms = await createMilestone(ctx, fx.memexId, { title: value, ownerUserId: fx.actor.id, tag: { kind: "new", value } });
  const head = await runWithMemexId(fx.memexId, () => findMilestone(fx.memexId, ms.handle));
  return { ...ms, head };
}

function rowsOf(fx: MilestoneFixtureMemex, milestoneId: string) {
  return runWithMemexId(fx.memexId, async () =>
    db.select().from(milestoneEvents).where(eq(milestoneEvents.milestoneId, milestoneId)),
  );
}

/** A Spec of `fx` moved from one milestone to another by one plain tag write. */
async function reasonlessMove(fx: MilestoneFixtureMemex, value: string) {
  const ctx: RequestCtx = { actorUserId: fx.actor.id, channel: "mcp" };
  const from = await newMilestone(fx, ctx, `${value}-from`);
  const to = await newMilestone(fx, ctx, `${value}-to`);
  const spec = await seedSpec(fx.memexId);
  await setTagOnDoc(ctx, fx.memexId, spec.id, from.head.tag, fx.actor.id);
  await setTagOnDoc(ctx, fx.memexId, spec.id, to.head.tag, fx.actor.id);
  const [left] = (await rowsOf(fx, from.id)).filter((r) => r.kind === "spec_left");
  const [joined] = (await rowsOf(fx, to.id)).filter((r) => r.kind === "spec_joined");
  return { from, to, left, joined };
}

beforeAll(async () => {
  a = await seedMilestoneMemex("msreason593rlsa");
  b = await seedMilestoneMemex("msreason593rlsb");
});

afterAll(async () => {
  await cleanupMilestoneFixtures();
});

describe("spec-593 t-2 under memex_app", () => {
  it("writes both rows of a move in its own Memex, and cannot reach another Memex's move", async () => {
    tagAc(AC_17);
    const own = await reasonlessMove(a, "rls593-own");
    const foreign = await reasonlessMove(b, "rls593-foreign");
    const adder: RequestCtx = { actorUserId: a.member.id, channel: "rest_ui" };

    const out = await addScopeChangeReason(adder, a.memexId, own.from.handle, own.left.id, "Moved under RLS");

    expect(out.paired?.milestone).toEqual({ id: own.to.id, handle: own.to.handle });
    const written = [
      (await rowsOf(a, own.from.id)).find((r) => r.id === own.left.id),
      (await rowsOf(a, own.to.id)).find((r) => r.id === own.joined.id),
    ];
    for (const row of written) {
      expect(row).toMatchObject({ reason: "Moved under RLS", reasonAddedByName: a.member.name, reasonAddedChannel: "rest_ui" });
    }

    const err = await addScopeChangeReason(adder, a.memexId, own.from.handle, foreign.left.id, "Cross-tenant").then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(NotFoundError);
    for (const [ms, id] of [
      [foreign.from.id, foreign.left.id],
      [foreign.to.id, foreign.joined.id],
    ] as const) {
      const row = (await rowsOf(b, ms)).find((r) => r.id === id);
      expect(row).toMatchObject({ reason: null, reasonAddedAt: null, reasonAddedChannel: null });
    }
  });
});
