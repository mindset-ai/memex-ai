// spec-592 t-1 — the paused-milestone reads under the RESTRICTED `memex_app` role.
//
// Runs ONLY under vitest.rls.config.ts, where the Drizzle singleton connects as the
// RLS-subject role production uses. In the owner suite RLS is bypassed (std-36: ENABLE,
// never FORCE), so the explicit memex_id filters alone would pass there. Here they prove
// the pause probe inside the list's one statement and the milestone read's head (its
// milestone_events lookup and the documents lookup that resolves the paused Specs) run
// under the named Memex's tenant context THEMSELVES, whatever context the caller holds:
// a read that saw no rows would report no byName, no reason and no Specs.
//
// TAGGED with tagAc → emits to the PROD memex.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";
import { and, eq, sql } from "drizzle-orm";
import { db, runWithMemexId } from "../../db/connection.js";
import { documents, milestoneEvents } from "../../db/schema.js";
import type { RequestCtx } from "../mutate.js";
import { createMilestone, startMilestone } from "./index.js";
import { getMilestone, getMilestoneList } from "./reads.js";
import { cleanupMilestoneFixtures, linkTag, seedMilestoneMemex, seedSpec, type MilestoneFixtureMemex } from "./__test__/fixtures.js";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-592/acs/ac-${n}`;
const NOW = new Date("2026-10-20T12:00:00Z");
const PAUSED_AT = new Date("2026-10-14T09:30:00Z");

// ── fixtures ────────────────────────────────────────────────────────────────
// The pause a milestone pause leaves (the milestone's documents.paused_at and its `paused`
// event) and a Spec's own paused_at, written directly so the reads are proven before
// spec-592 t-3's pause service exists. Every write runs under the Memex's own RLS context,
// so they serve the owner suite and the restricted-role suite alike. They live in the test
// file: the std-8 mutate-coverage scan reads every non-test module, fixtures included.

interface FixturePause {
  /** When the pause began; a later pause of an already-paused milestone keeps the first. */
  readonly at: Date;
  readonly byName: string | null;
  readonly reason: string;
  /** Handles paused with it (the event's to_value.specs). */
  readonly specs: readonly string[];
  /** The event's own time; defaults to `at`. */
  readonly eventAt?: Date;
}

/** Pause a milestone as the pause service will: paused_at (first start kept) and a `paused` row. */
async function pauseMilestoneDirectly(
  memexId: string,
  milestone: { readonly id: string; readonly handle: string },
  pause: FixturePause,
): Promise<void> {
  await runWithMemexId(memexId, async () => {
    await db
      .update(documents)
      .set({ pausedAt: sql`COALESCE(${documents.pausedAt}, ${pause.at.toISOString()}::timestamptz)` })
      .where(and(eq(documents.id, milestone.id), eq(documents.memexId, memexId)));
    await db.insert(milestoneEvents).values({
      memexId,
      milestoneId: milestone.id,
      milestoneHandle: milestone.handle,
      kind: "paused",
      reason: pause.reason,
      toValue: { specs: [...pause.specs] },
      actorName: pause.byName,
      channel: "rest_ui",
      createdAt: pause.eventAt ?? pause.at,
    });
  });
}

/** Set or clear a document's paused_at directly (a Spec's pause, or a milestone's end). */
async function setPausedAt(memexId: string, docId: string, at: Date | null): Promise<void> {
  await runWithMemexId(memexId, async () => {
    await db
      .update(documents)
      .set({ pausedAt: at })
      .where(and(eq(documents.id, docId), eq(documents.memexId, memexId)));
  });
}

let a: MilestoneFixtureMemex;
let b: MilestoneFixtureMemex;
let paused: { id: string; handle: string };
let pausedWith: { id: string; handle: string };
let notPaused: { id: string; handle: string };

beforeAll(async () => {
  a = await seedMilestoneMemex("s592rlsa");
  b = await seedMilestoneMemex("s592rlsb");
  const ctx: RequestCtx = { actorUserId: a.actor.id, channel: "rest_ui" };
  pausedWith = await seedSpec(a.memexId, { status: "build" });
  notPaused = await seedSpec(a.memexId, { status: "build" });
  const ms = await createMilestone(ctx, a.memexId, {
    title: "RLS pause reads",
    ownerUserId: a.actor.id,
    targetDate: "2026-11-30",
    tag: { kind: "new", value: `rls-pause-${Date.now().toString(36)}` },
  });
  await linkTag(a.memexId, ms.tag.id, [pausedWith.id, notPaused.id]);
  await startMilestone(ctx, a.memexId, ms.handle);
  paused = { id: ms.id, handle: ms.handle };
  await setPausedAt(a.memexId, pausedWith.id, PAUSED_AT);
  await pauseMilestoneDirectly(a.memexId, paused, {
    at: PAUSED_AT,
    byName: a.actor.name,
    reason: "Waiting on a vendor",
    specs: [pausedWith.handle],
  });
});

afterAll(async () => {
  await cleanupMilestoneFixtures();
});

describe("spec-592: the paused-milestone reads under memex_app", () => {
  it("the list's pause probe reads under the Memex's own context, from another tenant's too (ac-20, ac-21)", async () => {
    tagAc(AC(20));
    tagAc(AC(21));
    const list = await runWithMemexId(b.memexId, () => getMilestoneList(a.memexId, { now: NOW }));
    const row = list.items.find((i) => i.id === paused.id)!;
    expect(row.paused).toMatchObject({ byName: a.actor.name, reason: "Waiting on a vendor", specs: [pausedWith.handle] });
    expect(row.unpausedSpecs).toEqual([notPaused.handle]);
  });

  it("the milestone read's head carries the same pause (ac-20, ac-21)", async () => {
    tagAc(AC(20));
    tagAc(AC(21));
    const m = await runWithMemexId(b.memexId, () => getMilestone(a.memexId, paused.id, { now: NOW }));
    expect(m!.paused).toMatchObject({ byName: a.actor.name, reason: "Waiting on a vendor", specs: [pausedWith.handle] });
    expect(m!.unpausedSpecs).toEqual([notPaused.handle]);
  });

  it("does not find another Memex's paused milestone (std-7)", async () => {
    tagAc(AC(20));
    expect(await getMilestone(b.memexId, paused.id)).toBeNull();
    expect((await getMilestoneList(b.memexId)).items.map((i) => i.id)).not.toContain(paused.id);
  });
});
