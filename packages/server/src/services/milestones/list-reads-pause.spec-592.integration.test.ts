// spec-592 t-1 — the paused milestone on the list item and the milestone read (dec-3, dec-6),
// and the superset fields beside it (spec-593's pendingReasonCount, 0 here because these
// fixtures record no scope change after Start; the history event's reasonAddedChannel /
// pending / specLinkable).
//
// The pause service is spec-592 t-3's, so the pause here is written directly in the shape
// that service writes (the milestone's documents.paused_at and its `paused` event; the
// fixtures below). std-37: per-file Memexes, unique handles, a pinned clock.

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type postgres from "postgres";
import { tagAc } from "@memex-ai-ac/vitest";
import { boardSeedKey, compareBoardOrder } from "@memex/shared";
import { and, eq, sql } from "drizzle-orm";
import { db, runWithMemexId, sqlClient } from "../../db/connection.js";
import { documentTags, documents, milestoneEvents } from "../../db/schema.js";
import type { RequestCtx } from "../mutate.js";
import { createMilestone, startMilestone } from "./index.js";
import { getMilestone, getMilestoneList, listMilestoneHistory } from "./reads.js";
import { cleanupMilestoneFixtures, linkTag, seedMilestoneMemex, seedSpec, type FixtureSpec, type MilestoneFixtureMemex } from "./__test__/fixtures.js";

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

/** Take a Spec out of a milestone directly (fixture setup, not the tag service under test). */
async function untagDirectly(memexId: string, docId: string, tagId: string): Promise<void> {
  await runWithMemexId(memexId, async () => {
    await db
      .delete(documentTags)
      .where(and(eq(documentTags.memexId, memexId), eq(documentTags.docId, docId), eq(documentTags.tagId, tagId)));
  });
}

/** Archive a document directly (fixture setup, not the archive service under test). */
async function archiveDirectly(memexId: string, docId: string): Promise<void> {
  await runWithMemexId(memexId, async () => {
    await db
      .update(documents)
      .set({ archivedAt: new Date() })
      .where(and(eq(documents.id, docId), eq(documents.memexId, memexId)));
  });
}

let a: MilestoneFixtureMemex;
let b: MilestoneFixtureMemex;
let ctx: RequestCtx;
let paused: { id: string; handle: string };
let running: { id: string; handle: string };
const specs: Record<string, FixtureSpec> = {};

async function startedMilestone(label: string, specIds: string[]) {
  const ms = await createMilestone(ctx, a.memexId, {
    title: `Pause reads ${label}`,
    ownerUserId: a.actor.id,
    targetDate: "2026-11-30",
    tag: { kind: "new", value: `pause-reads-${label}-${Date.now().toString(36)}` },
  });
  await linkTag(a.memexId, ms.tag.id, specIds);
  await startMilestone(ctx, a.memexId, ms.handle);
  return { id: ms.id, handle: ms.handle, tagId: ms.tag.id };
}

// Counts the statements that reach Postgres (reads.spec-590's counter, trimmed): every one
// leaves postgres-js as sqlClient.unsafe or inside sqlClient.begin; the RLS seam's
// set_config and the transaction's own begin are plumbing, not the read's work.
async function countStatements<T>(fn: () => Promise<T>): Promise<{ result: T; statements: number }> {
  let statements = 0;
  const plumbing = /^\s*(SELECT set_config\(|begin\b)/i;
  type Unsafe = (...args: unknown[]) => unknown;
  type Tx = postgres.TransactionSql;
  const originalBegin = sqlClient.begin.bind(sqlClient) as unknown as (cb: (tx: Tx) => unknown) => Promise<unknown>;
  const originalUnsafe = sqlClient.unsafe.bind(sqlClient) as Unsafe;
  const begin = vi.spyOn(sqlClient, "begin").mockImplementation(((cb: (tx: Tx) => unknown) =>
    originalBegin(async (tx) => {
      const txUnsafe = tx.unsafe.bind(tx) as Unsafe;
      tx.unsafe = ((...args: unknown[]) => {
        if (!plumbing.test(String(args[0]))) statements++;
        return txUnsafe(...args);
      }) as never;
      return cb(tx);
    })) as never);
  const unsafe = vi.spyOn(sqlClient, "unsafe").mockImplementation(((...args: unknown[]) => {
    if (!plumbing.test(String(args[0]))) statements++;
    return originalUnsafe(...args);
  }) as never);
  try {
    return { result: await fn(), statements };
  } finally {
    // std-37 cl-5: restore what the test replaced.
    begin.mockRestore();
    unsafe.mockRestore();
  }
}

beforeAll(async () => {
  a = await seedMilestoneMemex("s592psa");
  b = await seedMilestoneMemex("s592psb");
  ctx = { actorUserId: a.actor.id, channel: "rest_ui" };

  // Board order is creation order (seedSpec's keys rise with its counter).
  specs.pausedWith = await seedSpec(a.memexId, { status: "build" }); // paused with the milestone, still paused
  specs.unpausedSince = await seedSpec(a.memexId, { status: "verify" }); // paused with it, unpaused since
  specs.neverPaused = await seedSpec(a.memexId, { status: "specify" }); // left unticked
  specs.done = await seedSpec(a.memexId, { status: "done", doneAt: new Date("2026-10-01T00:00:00Z") });
  specs.archived = await seedSpec(a.memexId, { status: "build" }); // archived member: not offered
  specs.pausedAlone = await seedSpec(a.memexId, { status: "specify" }); // paused on its own, in an earlier pause
  specs.secondBatch = await seedSpec(a.memexId, { status: "build" }); // paused by a later "Pause them"
  specs.leftSince = await seedSpec(a.memexId, { status: "build" }); // paused with it, then left the milestone
  specs.doneSince = await seedSpec(a.memexId, { status: "done", doneAt: new Date("2026-10-16T00:00:00Z") }); // paused, then Done
  const ms = await startedMilestone("paused", Object.values(specs).map((s) => s.id));
  paused = ms;
  // Joined after the pause, by tag: flagged, never paused by side effect (dec-6).
  specs.joinedLater = await seedSpec(a.memexId, { status: "build" });
  await linkTag(a.memexId, ms.tagId, [specs.joinedLater.id]);

  for (const k of ["pausedWith", "pausedAlone", "secondBatch", "leftSince", "doneSince"]) {
    await setPausedAt(a.memexId, specs[k]!.id, PAUSED_AT);
  }
  await archiveDirectly(a.memexId, specs.archived.id);
  // An earlier pause, ended before the current one opened: its Specs are not this pause's.
  await pauseMilestoneDirectly(a.memexId, paused, {
    at: new Date("2026-10-05T00:00:00Z"),
    byName: "Fixture Earlier",
    reason: "An earlier pause",
    specs: [specs.pausedAlone.handle],
  });
  await setPausedAt(a.memexId, paused.id, null);
  // The pause that opened the current one: its row names who, when and why (std-32).
  await pauseMilestoneDirectly(a.memexId, paused, {
    at: PAUSED_AT,
    byName: "Fixture Pauser",
    reason: "Waiting on the design review",
    // A handle of another Memex's paused Spec must never resolve here; a missing one neither.
    specs: [
      specs.pausedWith.handle,
      specs.unpausedSince.handle,
      specs.leftSince.handle,
      specs.doneSince.handle,
      "spec-999999",
    ],
  });
  // dec-6's "Pause them": a second `paused` row in the same pause, paused_at kept.
  await pauseMilestoneDirectly(a.memexId, paused, {
    at: new Date("2026-10-15T00:00:00Z"),
    byName: "Fixture Later",
    reason: "Pausing the rest too",
    specs: [specs.secondBatch.handle, specs.pausedWith.handle],
  });
  await untagDirectly(a.memexId, specs.leftSince.id, ms.tagId);

  running = await startedMilestone("running", [(await seedSpec(a.memexId, { status: "build" })).id]);

  // Memex B holds a paused Spec under the handle A's event names but A does not have.
  await runWithMemexId(b.memexId, () =>
    db.insert(documents).values({
      memexId: b.memexId,
      handle: "spec-999999",
      title: "another Memex's paused Spec",
      docType: "spec",
      status: "build",
      boardKey: boardSeedKey(999_999),
      pausedAt: PAUSED_AT,
    }),
  );
});

afterAll(async () => {
  await cleanupMilestoneFixtures();
});

describe("spec-592: a paused milestone on the Milestones list", () => {
  it("carries who, when and why, keeping its rank and stage (ac-20)", async () => {
    tagAc(AC(20));
    const list = await getMilestoneList(a.memexId, { now: NOW });
    const row = list.items.find((i) => i.id === paused.id)!;
    expect(row.stage).toBe("in_progress");
    // std-37: only this file's two fixed milestones, whatever later tests add.
    expect(list.items.filter((i) => [paused.id, running.id].includes(i.id)).map((i) => i.id)).toEqual([
      paused.id,
      running.id,
    ]);
    expect(row.position).toBe(1);
    expect(row.paused).toMatchObject({
      byName: "Fixture Pauser",
      reason: "Waiting on the design review",
      text: "Paused 14 Oct by Fixture Pauser: Waiting on the design review",
    });
    // The pause began at paused_at; who and why are the row that opened it, never a later
    // re-pause's (that one is history, not the pill line).
    expect(row.paused!.at.toISOString()).toBe(PAUSED_AT.toISOString());
    const other = list.items.find((i) => i.id === running.id)!;
    expect(other.paused).toBeNull();
    expect(other.unpausedSpecs).toEqual([]);
  });

  it("names the Specs paused in the current pause, every `paused` row of it, first seen first (ac-21)", async () => {
    tagAc(AC(21));
    const row = (await getMilestoneList(a.memexId, { now: NOW })).items.find((i) => i.id === paused.id)!;
    // pausedWith and secondBatch: still paused members, from both rows, pausedWith once.
    // Not unpausedSince (unpaused since), leftSince (no longer a member), doneSince (Done),
    // pausedAlone (an earlier pause's), nor another Memex's handle.
    expect(row.paused!.specs).toEqual([specs.pausedWith.handle, specs.secondBatch.handle]);
  });

  it("names the member Specs not Done and not paused, in board order, a later joiner included (ac-21)", async () => {
    tagAc(AC(21));
    const row = (await getMilestoneList(a.memexId, { now: NOW })).items.find((i) => i.id === paused.id)!;
    expect(row.unpausedSpecs).toEqual([specs.unpausedSince.handle, specs.neverPaused.handle, specs.joinedLater.handle]);
  });

  // The superset field, not an AC of spec-592's: untagged on purpose. 0 because these
  // fixtures link their Specs with the fixture helper and record no scope change after Start.
  it("carries spec-593's pendingReasonCount, 0 with no scope change after Start", async () => {
    const list = await getMilestoneList(a.memexId, { now: NOW });
    const known = list.items.filter((i) => [paused.id, running.id].includes(i.id));
    expect(known.map((i) => i.pendingReasonCount)).toEqual([0, 0]);
  });

  it("an unpaused milestone reads as not paused, whatever its events say", async () => {
    tagAc(AC(20));
    const ms = await startedMilestone("ended", [(await seedSpec(a.memexId, { status: "build" })).id]);
    await pauseMilestoneDirectly(a.memexId, ms, { at: PAUSED_AT, byName: "Fixture Pauser", reason: "Short stop", specs: [] });
    await setPausedAt(a.memexId, ms.id, null);
    const row = (await getMilestoneList(a.memexId, { now: NOW })).items.find((i) => i.id === ms.id)!;
    expect(row.paused).toBeNull();
    expect(row.unpausedSpecs).toEqual([]);
  });

  it("is still ONE statement with paused milestones in the listing (std-39 cl-5)", async () => {
    tagAc(AC(20));
    tagAc(AC(21));
    const counted = await countStatements(() => getMilestoneList(a.memexId, { now: NOW }));
    expect(counted.result.items.some((i) => i.paused !== null)).toBe(true);
    expect(counted.statements).toBe(1);
  });
});

describe("spec-592: a paused milestone's own read", () => {
  it("carries the same pause, the Specs not paused and each member's pausedAt (ac-20, ac-21)", async () => {
    tagAc(AC(20));
    tagAc(AC(21));
    const m = (await getMilestone(a.memexId, paused.id, { now: NOW }))!;
    const row = (await getMilestoneList(a.memexId, { now: NOW })).items.find((i) => i.id === paused.id)!;
    expect(m.paused).toEqual(row.paused);
    expect(m.unpausedSpecs).toEqual(row.unpausedSpecs);
    // 0: these fixtures record no scope change after Start (spec-593 counts real ones).
    expect(m.pendingReasonCount).toBe(0);
    const byHandle = new Map(m.specs.map((s) => [s.handle, s]));
    expect(byHandle.get(specs.pausedWith.handle)!.pausedAt?.toISOString()).toBe(PAUSED_AT.toISOString());
    expect(byHandle.get(specs.neverPaused.handle)!.pausedAt).toBeNull();
    // A Spec that joined a paused milestone is never paused by the join (dec-6).
    expect(byHandle.get(specs.joinedLater.handle)!.pausedAt).toBeNull();
    expect([...m.specs].sort(compareBoardOrder).map((s) => s.handle)).toEqual(m.specs.map((s) => s.handle));
  });

  it("an unpaused milestone's read has no pause and names no Specs", async () => {
    tagAc(AC(20));
    const m = (await getMilestone(a.memexId, running.id, { now: NOW }))!;
    expect(m.paused).toBeNull();
    expect(m.unpausedSpecs).toEqual([]);
  });

  it("reads the pause in its existing statements: a paused read costs what an unpaused one does", async () => {
    tagAc(AC(20));
    const p = await countStatements(() => getMilestone(a.memexId, paused.id, { now: NOW }));
    const r = await countStatements(() => getMilestone(a.memexId, running.id, { now: NOW }));
    expect(p.result!.paused).not.toBeNull();
    expect(p.statements).toBe(r.statements);
  });

  // The superset fields spec-593 fills, not an AC of spec-592's: untagged on purpose.
  it("the history event carries the superset fields: reasonAddedChannel, pending, specLinkable", async () => {
    const m = (await getMilestone(a.memexId, paused.id, { now: NOW }))!;
    expect(m.history.events.map((e) => e.actorName)).toContain("Fixture Pauser");
    expect(m.history.events.every((e) => e.reasonAddedChannel === null && !e.pending && !e.specLinkable)).toBe(true);
    const page = await listMilestoneHistory(a.memexId, paused.id);
    expect(page.events.every((e) => e.pending === false && e.specLinkable === false)).toBe(true);
    expect(page.events.map((e) => e.kind)).toContain("paused");
  });

  it("a reason added later reads back with its own channel (0176)", async () => {
    await runWithMemexId(a.memexId, () =>
      db.insert(milestoneEvents).values({
        memexId: a.memexId,
        milestoneId: running.id,
        milestoneHandle: running.handle,
        kind: "spec_left",
        specHandle: "spec-1",
        reason: "Moved to the next release",
        channel: "rest_ui",
        reasonAddedByName: "Fixture Agent Owner",
        reasonAddedAt: new Date(),
        reasonAddedChannel: "mcp",
      }),
    );
    const page = await listMilestoneHistory(a.memexId, running.id);
    const left = page.events.find((e) => e.kind === "spec_left")!;
    expect(left).toMatchObject({ reasonAddedChannel: "mcp", reasonAddedByName: "Fixture Agent Owner", channel: "rest_ui" });
    const m = (await getMilestone(a.memexId, running.id, { now: NOW }))!;
    expect(m.history.events.find((e) => e.kind === "spec_left")!.reasonAddedChannel).toBe("mcp");
  });

  it("from another Memex's tenant context, reads the same pause (std-36)", async () => {
    tagAc(AC(20));
    const m = await runWithMemexId(b.memexId, () => getMilestone(a.memexId, paused.id, { now: NOW }));
    expect(m!.paused!.specs).toEqual([specs.pausedWith.handle, specs.secondBatch.handle]);
  });
});
