// spec-589 t-1 — the pause acts and reads under the RESTRICTED `memex_app` role.
//
// Runs ONLY under vitest.rls.config.ts, where the Drizzle singleton connects as the
// RLS-subject role production uses (std-36 cl-25: the owner suite bypasses RLS, so an
// owner-connected test passes whether the policy fires or not). It proves each act
// runs under the named Memex's own tenant context — the callers here set none — and
// that another Memex's Spec is neither found nor written.
//
// TAGGED with tagAc → emits to the PROD memex.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { db, runWithMemexId } from "../db/connection.js";
import { documents, specLifecycleEvents } from "../db/schema.js";
import { NotFoundError } from "../types/errors.js";
import type { PauseCtx } from "./spec-pause.js";
import { hasPauseOverride, latestPauseByDoc, pauseSpec, proceedPausedSpec, unpauseSpec } from "./spec-pause.js";
import {
  cleanupMilestoneFixtures,
  seedMilestoneMemex,
  seedSpec,
  type MilestoneFixtureMemex,
} from "./milestones/__test__/fixtures.js";

const AC_12 = "mindset-prod/memex-building-itself/specs/spec-589/acs/ac-12";
const AC_13 = "mindset-prod/memex-building-itself/specs/spec-589/acs/ac-13";

let a: MilestoneFixtureMemex;
let b: MilestoneFixtureMemex;

beforeAll(async () => {
  a = await seedMilestoneMemex("pausrlsa", { enabled: false });
  b = await seedMilestoneMemex("pausrlsb", { enabled: false });
});

afterAll(async () => {
  await cleanupMilestoneFixtures();
});

async function stateOf(memexId: string, docId: string) {
  return runWithMemexId(memexId, async () => {
    const [doc] = await db.select({ pausedAt: documents.pausedAt }).from(documents).where(eq(documents.id, docId));
    const rows = await db.select().from(specLifecycleEvents).where(eq(specLifecycleEvents.briefId, docId));
    return { pausedAt: doc?.pausedAt ?? null, kinds: rows.map((r) => r.kind).sort() };
  });
}

describe("spec-589 t-1 under memex_app", () => {
  it("pauses, proceeds and unpauses in its own Memex with no tenant context set by the caller", async () => {
    tagAc(AC_12);
    const ctx: PauseCtx = { actorUserId: a.actor.id, channel: "mcp" };
    const spec = await seedSpec(a.memexId);

    const paused = await pauseSpec(a.memexId, spec.id, "parked under RLS", ctx);
    expect(paused.doc.pausedAt).toBeInstanceOf(Date);
    expect(paused.event?.actorName).toBe(a.actor.name);

    await proceedPausedSpec(a.memexId, spec.id, "carry on under RLS", ctx);
    expect(await hasPauseOverride(a.memexId, spec.id, a.actor.id)).toBe(true);

    const latest = await latestPauseByDoc(a.memexId, [spec.id]);
    expect(latest.get(spec.id)?.reason).toBe("parked under RLS");

    const unpaused = await unpauseSpec(a.memexId, spec.id, "back on under RLS", ctx);
    expect(unpaused.doc.pausedAt).toBeNull();
    expect(await stateOf(a.memexId, spec.id)).toEqual({
      pausedAt: null,
      kinds: ["pause_overridden", "paused", "unpaused"],
    });
  });

  it("cannot reach another Memex's Spec: NotFoundError, nothing written, nothing read", async () => {
    tagAc(AC_12);
    tagAc(AC_13);
    const ctx: PauseCtx = { actorUserId: a.actor.id, channel: "mcp" };
    const foreign = await seedSpec(b.memexId);

    expect(await pauseSpec(a.memexId, foreign.id, "cross-tenant", ctx).then(() => null, (e: unknown) => e)).toBeInstanceOf(
      NotFoundError,
    );
    expect(await stateOf(b.memexId, foreign.id)).toEqual({ pausedAt: null, kinds: [] });

    // Paused in its own Memex, it is still invisible from the other one.
    await pauseSpec(b.memexId, foreign.id, "home tenant", { actorUserId: b.actor.id, channel: "mcp" });
    expect((await latestPauseByDoc(a.memexId, [foreign.id])).size).toBe(0);
    expect((await latestPauseByDoc(b.memexId, [foreign.id])).get(foreign.id)?.reason).toBe("home tenant");
  });

  it("RLS itself hides another Memex's pause row and Spec, with no app-level memex filter in the query", async () => {
    tagAc(AC_13);
    const foreign = await seedSpec(b.memexId);
    const paused = await pauseSpec(b.memexId, foreign.id, "home tenant only", { actorUserId: b.actor.id, channel: "mcp" });
    const eventId = paused.event!.id;

    // Raw selects by primary key only — no `memex_id = …` clause — so the only thing
    // that can hide the rows is the memex_isolation policy [std-36].
    const probe = (memexId: string) =>
      runWithMemexId(memexId, async () => ({
        events: (await db.execute(sql`SELECT id FROM spec_lifecycle_events WHERE id = ${eventId}`)) as unknown as unknown[],
        docs: (await db.execute(sql`SELECT id FROM documents WHERE id = ${foreign.id}`)) as unknown as unknown[],
      }));

    const fromA = await probe(a.memexId);
    expect(fromA.events).toHaveLength(0);
    expect(fromA.docs).toHaveLength(0);
    // Positive control: the same queries in the owning Memex see both rows.
    const fromB = await probe(b.memexId);
    expect(fromB.events).toHaveLength(1);
    expect(fromB.docs).toHaveLength(1);
  });
});
