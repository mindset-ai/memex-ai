// spec-592 t-3 — pausing and unpausing a milestone (dec-3, dec-5, dec-6), through the
// module's public entry point against a real Postgres.
//
// What is proven here:
//   - the milestone's documents.paused_at and its `paused` / `unpaused` milestone_events row
//     commit together, with the std-32 columns, under one timestamp; a failed event insert
//     leaves paused_at as it was; a re-pause keeps the first paused_at (ac-9);
//   - the reason is refused blank or over 280 characters before anything is read or written
//     (ac-10, std-53 cl-9);
//   - `specs` pauses / unpauses member Specs in the SAME transaction as ordinary spec-589
//     pauses (documents.paused_at + a spec_lifecycle_events row each); a named Spec that is
//     not a member, or is Done, is refused with nothing written (ac-16, the service half);
//   - Done and archived milestones refuse a pause; an unpause is never refused; a pause moves
//     no stage, rank or membership, and Start, Mark done and the backward moves work the
//     same while paused (ac-19);
//   - tagging a Spec into a paused milestone never pauses it, and the Specs the read offers
//     are what the unpause accepts (ac-21, wave-1 contract);
//   - pausing Specs never pauses their milestone (ac-3);
//   - two multi-Spec pauses on overlapping Specs both commit, without deadlock.
//
// std-37: per-file Memexes, per-worker-unique handles and tag values. Made-up names only (std-31).
//
// TAGGED with tagAc → emits to the PROD memex.

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";
import { MILESTONE_DONE_CODE, MILESTONES_DISABLED_CODE } from "@memex/shared";
import { and, asc, eq, inArray } from "drizzle-orm";
import { db, runWithMemexId } from "../../db/connection.js";
import { documentTags, documents, memexes, milestoneEvents, milestones, specLifecycleEvents } from "../../db/schema.js";
import { ConflictError, NotFoundError, ValidationError } from "../../types/errors.js";
import { bus, type ChangeEvent } from "../bus.js";
import { pauseSpec, type PauseCtx } from "../spec-pause.js";
import {
  addSpecToMilestone,
  archiveMilestone,
  changeMilestoneStage,
  createMilestone,
  findMilestone,
  getMilestone,
  pauseMilestone,
  rankMilestone,
  startMilestone,
  unpauseMilestone,
  MILESTONE_ARCHIVED_CODE,
  MILESTONE_PAUSE_REASON_CODE,
  MILESTONE_PAUSE_SPECS_CODE,
  MILESTONE_PAUSE_SPECS_MAX,
} from "./index.js";
import { cleanupMilestoneFixtures, linkTag, seedMilestoneMemex, seedSpec, type FixtureSpec, type MilestoneFixtureMemex } from "./__test__/fixtures.js";

// ac-9's failure case: the `paused` / `unpaused` row is built by write-context's eventRow.
// Passed through untouched unless a test arms `failEvent`, when the row loses its reason
// and milestone_events_pause_has_reason (0175) refuses the insert inside the transaction.
const fault = vi.hoisted(() => ({ failEvent: null as null | "paused" | "unpaused" }));
vi.mock("./write-context.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("./write-context.js")>();
  return {
    ...real,
    eventRow: (...args: Parameters<typeof real.eventRow>) => {
      const row = real.eventRow(...args);
      return fault.failEvent !== null && row.kind === fault.failEvent ? { ...row, reason: null } : row;
    },
  };
});

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-592/acs/ac-${n}`;
const REASON = "Waiting on the payments review";

let a: MilestoneFixtureMemex;
let b: MilestoneFixtureMemex;
let off: MilestoneFixtureMemex;
let ctx: PauseCtx;
let agentCtx: PauseCtx;
let msSeq = 0;
const run = `${process.env.VITEST_POOL_ID ?? "0"}-${Date.now().toString(36)}`;

interface Ms {
  readonly id: string;
  readonly handle: string;
  readonly tagId: string;
  readonly specs: FixtureSpec[];
}

/** A milestone in `a` with `count` member Specs in `status`, started unless `plan`. */
async function milestone(opts: { count?: number; status?: string; plan?: boolean; memex?: MilestoneFixtureMemex } = {}): Promise<Ms> {
  const fx = opts.memex ?? a;
  msSeq += 1;
  const fxCtx: PauseCtx = { actorUserId: fx.actor.id, actorName: fx.actor.name, channel: "rest_ui" };
  const created = await createMilestone(fxCtx, fx.memexId, {
    title: `Pause service ${msSeq}`,
    ownerUserId: fx.actor.id,
    targetDate: "2027-02-01",
    tag: { kind: "new", value: `pause-svc-${run}-${msSeq}` },
  });
  const specs: FixtureSpec[] = [];
  for (let i = 0; i < (opts.count ?? 2); i += 1) specs.push(await seedSpec(fx.memexId, { status: opts.status ?? "build" }));
  await linkTag(fx.memexId, created.tag.id, specs.map((s) => s.id));
  if (!opts.plan && specs.length > 0) await startMilestone(fxCtx, fx.memexId, created.handle);
  return { id: created.id, handle: created.handle, tagId: created.tag.id, specs };
}

async function pausedAtOf(memexId: string, docId: string): Promise<Date | null> {
  const [row] = await runWithMemexId(memexId, async () =>
    db.select({ pausedAt: documents.pausedAt }).from(documents).where(eq(documents.id, docId)),
  );
  return row?.pausedAt ?? null;
}

/** The paused_at of several documents, keyed by id. */
async function pausedAtMap(memexId: string, ids: readonly string[]): Promise<Map<string, Date | null>> {
  const rows = await runWithMemexId(memexId, async () =>
    db.select({ id: documents.id, pausedAt: documents.pausedAt }).from(documents).where(inArray(documents.id, [...ids])),
  );
  return new Map(rows.map((r) => [r.id, r.pausedAt]));
}

async function milestoneEventsOf(memexId: string, milestoneId: string) {
  return runWithMemexId(memexId, async () =>
    db
      .select()
      .from(milestoneEvents)
      .where(eq(milestoneEvents.milestoneId, milestoneId))
      .orderBy(asc(milestoneEvents.createdAt), asc(milestoneEvents.id)),
  );
}

async function pauseEventsOf(memexId: string, milestoneId: string) {
  return (await milestoneEventsOf(memexId, milestoneId)).filter((e) => e.kind === "paused" || e.kind === "unpaused");
}

async function journalOf(memexId: string, specIds: readonly string[]) {
  return runWithMemexId(memexId, async () =>
    db
      .select()
      .from(specLifecycleEvents)
      .where(inArray(specLifecycleEvents.briefId, [...specIds]))
      .orderBy(asc(specLifecycleEvents.createdAt), asc(specLifecycleEvents.id)),
  );
}

async function milestoneRow(memexId: string, id: string) {
  const [row] = await runWithMemexId(memexId, async () =>
    db.select({ stage: milestones.stage, rankKey: milestones.rankKey }).from(milestones).where(eq(milestones.documentId, id)),
  );
  return row;
}

async function membersOf(memexId: string, tagId: string): Promise<string[]> {
  const rows = await runWithMemexId(memexId, async () =>
    db.select({ docId: documentTags.docId }).from(documentTags).where(and(eq(documentTags.memexId, memexId), eq(documentTags.tagId, tagId))),
  );
  return rows.map((r) => r.docId).sort();
}

async function setStatus(memexId: string, ids: readonly string[], status: string): Promise<void> {
  await runWithMemexId(memexId, async () =>
    db.update(documents).set({ status, statusChangedAt: new Date() }).where(inArray(documents.id, [...ids])),
  );
}

/** The CHECK a failed insert broke: Drizzle wraps the driver's error as its `cause`. */
function constraintOf(err: unknown): string | undefined {
  const e = err as { constraint_name?: string; cause?: { constraint_name?: string } } | undefined;
  return e?.cause?.constraint_name ?? e?.constraint_name;
}

/** Every bus event the call emits in this Memex. */
async function emitted<T>(memexId: string, fn: () => Promise<T>): Promise<{ result: T; events: ChangeEvent[] }> {
  const events: ChangeEvent[] = [];
  const unsubscribe = bus.subscribe({ memexId }, (e) => events.push(e));
  try {
    return { result: await fn(), events };
  } finally {
    unsubscribe();
  }
}

/** What a refused call must leave: the milestone, its Specs and their records exactly as before. */
async function snapshot(memexId: string, ms: Ms) {
  return {
    paused: await pausedAtMap(memexId, [ms.id, ...ms.specs.map((s) => s.id)]),
    events: (await milestoneEventsOf(memexId, ms.id)).map((e) => e.id),
    journal: (await journalOf(memexId, ms.specs.map((s) => s.id))).map((e) => e.id),
  };
}

beforeAll(async () => {
  a = await seedMilestoneMemex("s592pza");
  b = await seedMilestoneMemex("s592pzb");
  off = await seedMilestoneMemex("s592pzoff");
  ctx = { actorUserId: a.actor.id, actorName: a.actor.name, channel: "rest_ui" };
  agentCtx = { actorUserId: a.member.id, actorName: a.member.name, channel: "mcp" };
});

afterAll(async () => {
  fault.failEvent = null;
  await cleanupMilestoneFixtures();
});

// ── ac-9: the flag and its event, one transaction ────────────────────────────

describe("pauseMilestone / unpauseMilestone — state and history (ac-9)", () => {
  it("pausing sets paused_at and writes a `paused` row with the reason, actor, actor name and channel, at one timestamp", async () => {
    tagAc(AC(9));
    tagAc(AC(3));
    const ms = await milestone();

    const { result, events } = await emitted(a.memexId, () => pauseMilestone(a.memexId, ms.handle, { reason: `  ${REASON}  ` }, ctx));

    const pausedAt = await pausedAtOf(a.memexId, ms.id);
    expect(pausedAt).not.toBeNull();
    const rows = await pauseEventsOf(a.memexId, ms.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      kind: "paused",
      reason: REASON,
      actorUserId: a.actor.id,
      actorName: a.actor.name,
      channel: "rest_ui",
      milestoneHandle: ms.handle,
      specId: null,
      toValue: { specs: [] },
    });
    // One stamp for the flag and its row: the read's "current pause" starts at this row.
    expect(rows[0]!.createdAt.getTime()).toBe(pausedAt!.getTime());
    expect(result).toMatchObject({
      id: ms.id,
      handle: ms.handle,
      pausedAt,
      event: { id: rows[0]!.id, kind: "paused", reason: REASON, specs: [] },
      specs: [],
      skipped: [],
    });
    // Without `specs`, only the milestone pauses; its Specs are named for the asking (ac-17's list).
    expect(result.unpausedSpecs).toEqual(ms.specs.map((s) => s.handle));
    expect(await pausedAtMap(a.memexId, ms.specs.map((s) => s.id))).toEqual(new Map(ms.specs.map((s) => [s.id, null])));
    // Bus: milestone/paused, never the handle or the reason in its payload (std-35 props).
    const milestoneEvent = events.filter((e) => e.entity === "milestone");
    expect(milestoneEvent).toEqual([expect.objectContaining({ docId: ms.id, action: "paused", payload: { specCount: 0 } })]);
    expect(JSON.stringify(milestoneEvent[0]!.payload)).not.toContain(ms.handle);
  });

  it("an agent pauses with a reason the same way, recorded on its channel (ac-3)", async () => {
    tagAc(AC(3));
    tagAc(AC(9));
    const ms = await milestone();
    await pauseMilestone(a.memexId, ms.handle, { reason: REASON }, agentCtx);
    const [row] = await pauseEventsOf(a.memexId, ms.id);
    expect(row).toMatchObject({ kind: "paused", actorUserId: a.member.id, actorName: a.member.name, channel: "mcp" });
  });

  it("unpausing clears paused_at and writes an `unpaused` row with its own reason", async () => {
    tagAc(AC(9));
    tagAc(AC(3));
    const ms = await milestone();
    await pauseMilestone(a.memexId, ms.handle, { reason: REASON }, ctx);

    const { result, events } = await emitted(a.memexId, () =>
      unpauseMilestone(a.memexId, ms.handle, { reason: "The review is done" }, agentCtx),
    );

    expect(await pausedAtOf(a.memexId, ms.id)).toBeNull();
    const rows = await pauseEventsOf(a.memexId, ms.id);
    expect(rows.map((r) => r.kind)).toEqual(["paused", "unpaused"]);
    expect(rows[1]).toMatchObject({
      reason: "The review is done",
      actorUserId: a.member.id,
      actorName: a.member.name,
      channel: "mcp",
      toValue: { specs: [] },
    });
    expect(result).toMatchObject({ pausedAt: null, event: { kind: "unpaused", reason: "The review is done" }, unpausedSpecs: [] });
    expect(events.filter((e) => e.entity === "milestone").map((e) => e.action)).toEqual(["unpaused"]);
    expect((await getMilestone(a.memexId, ms.id))?.paused).toBeNull();
  });

  it("a re-pause keeps the original paused_at and writes a new `paused` row", async () => {
    tagAc(AC(9));
    const ms = await milestone();
    await pauseMilestone(a.memexId, ms.handle, { reason: REASON }, ctx);
    const first = await pausedAtOf(a.memexId, ms.id);

    const again = await pauseMilestone(a.memexId, ms.handle, { reason: "Still waiting, now on legal" }, agentCtx);

    expect(await pausedAtOf(a.memexId, ms.id)).toEqual(first);
    expect(again.pausedAt).toEqual(first);
    const rows = await pauseEventsOf(a.memexId, ms.id);
    expect(rows.map((r) => [r.kind, r.reason])).toEqual([
      ["paused", REASON],
      ["paused", "Still waiting, now on legal"],
    ]);
    expect(rows[1]!.createdAt.getTime()).toBeGreaterThan(first!.getTime());
    // The pill line names who opened the pause; the re-pause is history (wave-1 read).
    expect((await getMilestone(a.memexId, ms.id))?.paused).toMatchObject({ at: first, byName: a.actor.name, reason: REASON });
  });

  it("if the `paused` event insert fails, paused_at is left unchanged and no Spec is paused", async () => {
    tagAc(AC(9));
    const ms = await milestone();
    const before = await snapshot(a.memexId, ms);
    fault.failEvent = "paused";
    try {
      const { result: err, events } = await emitted(a.memexId, () =>
        pauseMilestone(a.memexId, ms.handle, { reason: REASON, specs: ms.specs.map((s) => s.handle) }, ctx).catch(
          (e: unknown) => e,
        ),
      );
      expect(constraintOf(err)).toBe("milestone_events_pause_has_reason");
      expect(events).toEqual([]);
    } finally {
      fault.failEvent = null;
    }
    expect(await snapshot(a.memexId, ms)).toEqual(before);
  });

  it("if a re-pause's event insert fails, the open pause keeps its start and nothing else changes", async () => {
    tagAc(AC(9));
    const ms = await milestone();
    await pauseMilestone(a.memexId, ms.handle, { reason: REASON }, ctx);
    const before = await snapshot(a.memexId, ms);
    fault.failEvent = "paused";
    try {
      const err = await pauseMilestone(a.memexId, ms.handle, { reason: "Again", specs: [ms.specs[0]!.handle] }, ctx).catch(
        (e: unknown) => e,
      );
      expect(constraintOf(err)).toBe("milestone_events_pause_has_reason");
    } finally {
      fault.failEvent = null;
    }
    expect(await snapshot(a.memexId, ms)).toEqual(before);
  });

  it("if the `unpaused` event insert fails, the milestone and its Specs stay paused", async () => {
    tagAc(AC(9));
    const ms = await milestone();
    await pauseMilestone(a.memexId, ms.handle, { reason: REASON, specs: ms.specs.map((s) => s.handle) }, ctx);
    const before = await snapshot(a.memexId, ms);
    fault.failEvent = "unpaused";
    try {
      const err = await unpauseMilestone(
        a.memexId,
        ms.handle,
        { reason: "Done waiting", specs: ms.specs.map((s) => s.handle) },
        ctx,
      ).catch((e: unknown) => e);
      expect(constraintOf(err)).toBe("milestone_events_pause_has_reason");
    } finally {
      fault.failEvent = null;
    }
    expect(await snapshot(a.memexId, ms)).toEqual(before);
  });
});

// ── ac-10: the reason, refused before anything is written ─────────────────────

describe("the reason (ac-10)", () => {
  it("refuses a blank, missing, non-text or 281-character reason with its code, writing nothing", async () => {
    tagAc(AC(10));
    const ms = await milestone();
    const before = await snapshot(a.memexId, ms);
    const handles = ms.specs.map((s) => s.handle);
    for (const reason of ["", "   \n\t", undefined, null, 42, "x".repeat(281)]) {
      for (const act of [pauseMilestone, unpauseMilestone]) {
        const err = await act(a.memexId, ms.handle, { reason, specs: handles }, ctx).catch((e: unknown) => e);
        expect(err, `${act.name} ${JSON.stringify(reason)}`).toBeInstanceOf(ValidationError);
        expect((err as ValidationError).code).toBe(MILESTONE_PAUSE_REASON_CODE);
      }
    }
    expect(await snapshot(a.memexId, ms)).toEqual(before);
  });

  it("says why in words a person can act on, and the cap", async () => {
    tagAc(AC(10));
    const ms = await milestone();
    await expect(pauseMilestone(a.memexId, ms.handle, { reason: " " }, ctx)).rejects.toThrow(/needs a reason/);
    await expect(pauseMilestone(a.memexId, ms.handle, { reason: "x".repeat(281) }, ctx)).rejects.toThrow(
      /280 characters or fewer \(got 281\)/,
    );
  });

  it("checks the reason before it reads anything: a bad reason on a milestone that does not exist is the reason's refusal", async () => {
    tagAc(AC(10));
    await expect(pauseMilestone(a.memexId, "ms-999999", { reason: "" }, ctx)).rejects.toBeInstanceOf(ValidationError);
    await expect(unpauseMilestone(off.memexId, "ms-1", { reason: "" }, ctx)).rejects.toBeInstanceOf(ValidationError);
  });

  it("accepts exactly 280 characters, stored trimmed", async () => {
    tagAc(AC(10));
    const ms = await milestone();
    const longest = "y".repeat(280);
    await pauseMilestone(a.memexId, ms.handle, { reason: `  ${longest} ` }, ctx);
    expect((await pauseEventsOf(a.memexId, ms.id))[0]?.reason).toBe(longest);
  });
});

// ── ac-16 (service half): Specs in the same transaction ─────────────────────

describe("pausing and unpausing named Specs with the milestone (ac-16)", () => {
  it("pauses the milestone and the named Specs in one transaction, each an ordinary spec-589 pause", async () => {
    tagAc(AC(16));
    tagAc(AC(3));
    const ms = await milestone({ count: 3 });
    const named = [ms.specs[1]!, ms.specs[0]!]; // out of order: the act takes handle order

    const { result, events } = await emitted(a.memexId, () =>
      pauseMilestone(a.memexId, ms.handle, { reason: REASON, specs: named.map((s) => s.handle) }, ctx),
    );

    const pausedAt = await pausedAtOf(a.memexId, ms.id);
    const specPaused = await pausedAtMap(a.memexId, ms.specs.map((s) => s.id));
    for (const s of named) expect(specPaused.get(s.id)?.getTime()).toBe(pausedAt!.getTime());
    expect(specPaused.get(ms.specs[2]!.id)).toBeNull();

    // spec-589's journal: one `paused` row per Spec, the same reason, who and how, at the same time.
    const journal = await journalOf(a.memexId, ms.specs.map((s) => s.id));
    expect(journal).toHaveLength(2);
    for (const row of journal) {
      expect(row).toMatchObject({ kind: "paused", reason: REASON, actorUserId: a.actor.id, actorName: a.actor.name, channel: "rest_ui" });
      expect(row.createdAt.getTime()).toBe(pausedAt!.getTime());
    }
    const sorted = [ms.specs[0]!.handle, ms.specs[1]!.handle];
    const [event] = await pauseEventsOf(a.memexId, ms.id);
    expect(event).toMatchObject({ kind: "paused", toValue: { specs: sorted } });
    expect(result).toMatchObject({ specs: sorted, skipped: [], unpausedSpecs: [ms.specs[2]!.handle] });

    // Bus: the milestone's own act, plus document/updated for each Spec it paused (std-8).
    expect(events.map((e) => [e.entity, e.action, e.docId])).toEqual([
      ["milestone", "paused", ms.id],
      ["document", "updated", ms.specs[0]!.id],
      ["document", "updated", ms.specs[1]!.id],
    ]);
    expect(events[0]!.payload).toEqual({ specCount: 2 });
    // The read offers them back for the unpause (wave-1's paused.specs).
    expect((await getMilestone(a.memexId, ms.id))?.paused?.specs).toEqual(sorted);
  });

  it("skips a named Spec that is already paused: no second journal row, not on the milestone's row", async () => {
    tagAc(AC(16));
    const ms = await milestone({ count: 2 });
    await pauseSpec(a.memexId, ms.specs[0]!.id, "Paused on its own", ctx);
    const own = await pausedAtOf(a.memexId, ms.specs[0]!.id);

    const result = await pauseMilestone(a.memexId, ms.handle, { reason: REASON, specs: ms.specs.map((s) => s.handle) }, ctx);

    expect(result).toMatchObject({ specs: [ms.specs[1]!.handle], skipped: [ms.specs[0]!.handle] });
    expect(await pausedAtOf(a.memexId, ms.specs[0]!.id)).toEqual(own);
    expect((await journalOf(a.memexId, [ms.specs[0]!.id])).map((r) => r.reason)).toEqual(["Paused on its own"]);
    expect((await pauseEventsOf(a.memexId, ms.id))[0]?.toValue).toEqual({ specs: [ms.specs[1]!.handle] });
  });

  it("names each Spec once however often it is listed", async () => {
    tagAc(AC(16));
    const ms = await milestone({ count: 1 });
    const h = ms.specs[0]!.handle;
    const result = await pauseMilestone(a.memexId, ms.handle, { reason: REASON, specs: [h, h, h] }, ctx);
    expect(result.specs).toEqual([h]);
    expect(await journalOf(a.memexId, [ms.specs[0]!.id])).toHaveLength(1);
  });

  it("refuses a named Spec that is not a member, writing nothing", async () => {
    tagAc(AC(16));
    const ms = await milestone({ count: 2 });
    const outsider = await seedSpec(a.memexId, { status: "build" });
    const before = await snapshot(a.memexId, ms);

    const err = await pauseMilestone(
      a.memexId,
      ms.handle,
      { reason: REASON, specs: [ms.specs[0]!.handle, outsider.handle] },
      ctx,
    ).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(ValidationError);
    expect((err as ValidationError).code).toBe(MILESTONE_PAUSE_SPECS_CODE);
    expect((err as Error).message).toMatch(new RegExp(`Nothing was paused[\\s\\S]*${outsider.handle} is not in ${ms.handle}`));
    expect(await snapshot(a.memexId, ms)).toEqual(before);
    expect(await pausedAtOf(a.memexId, outsider.id)).toBeNull();
  });

  it("refuses a named Spec that is Done, naming every refused Spec, writing nothing", async () => {
    tagAc(AC(16));
    const ms = await milestone({ count: 3 });
    await setStatus(a.memexId, [ms.specs[1]!.id, ms.specs[2]!.id], "done");
    const before = await snapshot(a.memexId, ms);

    const err = await pauseMilestone(a.memexId, ms.handle, { reason: REASON, specs: ms.specs.map((s) => s.handle) }, ctx).catch(
      (e: unknown) => e,
    );

    expect((err as ValidationError).code).toBe(MILESTONE_PAUSE_SPECS_CODE);
    expect((err as Error).message).toContain(`${ms.specs[1]!.handle} is Done`);
    expect((err as Error).message).toContain(`${ms.specs[2]!.handle} is Done`);
    expect(await snapshot(a.memexId, ms)).toEqual(before);
  });

  it("refuses an archived member Spec, writing nothing", async () => {
    tagAc(AC(16));
    const ms = await milestone({ count: 2 });
    await runWithMemexId(a.memexId, async () =>
      db.update(documents).set({ archivedAt: new Date() }).where(eq(documents.id, ms.specs[1]!.id)),
    );
    const before = await snapshot(a.memexId, ms);
    const err = await pauseMilestone(a.memexId, ms.handle, { reason: REASON, specs: [ms.specs[1]!.handle] }, ctx).catch(
      (e: unknown) => e,
    );
    expect((err as ValidationError).code).toBe(MILESTONE_PAUSE_SPECS_CODE);
    expect((err as Error).message).toContain(`${ms.specs[1]!.handle} is archived`);
    expect(await snapshot(a.memexId, ms)).toEqual(before);
  });

  it("a Spec handle this Memex does not have is not found (std-7), however another Memex uses it", async () => {
    tagAc(AC(16));
    const ms = await milestone({ count: 1 });
    const elsewhere = await seedSpec(b.memexId, { status: "build" }); // fixture handles are unique per run
    const before = await snapshot(a.memexId, ms);
    await expect(
      pauseMilestone(a.memexId, ms.handle, { reason: REASON, specs: [elsewhere.handle] }, ctx),
    ).rejects.toBeInstanceOf(NotFoundError);
    expect(await snapshot(a.memexId, ms)).toEqual(before);
    expect(await pausedAtOf(b.memexId, elsewhere.id)).toBeNull();
  });

  it("refuses a `specs` that is not a list of spec-N handles, or names more than the cap", async () => {
    tagAc(AC(16));
    const ms = await milestone({ count: 1 });
    const before = await snapshot(a.memexId, ms);
    const tooMany = Array.from({ length: MILESTONE_PAUSE_SPECS_MAX + 1 }, (_, i) => `spec-${i + 1}`);
    for (const specs of ["spec-1", [42], ["ms-1"], ["spec-0"], tooMany]) {
      const err = await pauseMilestone(a.memexId, ms.handle, { reason: REASON, specs }, ctx).catch((e: unknown) => e);
      expect(err, JSON.stringify(specs).slice(0, 40)).toBeInstanceOf(ValidationError);
    }
    expect(await snapshot(a.memexId, ms)).toEqual(before);
  });

  it("unpauses the milestone and the named Specs in one transaction, each an ordinary spec-589 unpause", async () => {
    tagAc(AC(16));
    const ms = await milestone({ count: 3 });
    const all = ms.specs.map((s) => s.handle);
    await pauseMilestone(a.memexId, ms.handle, { reason: REASON, specs: all }, ctx);

    const { result, events } = await emitted(a.memexId, () =>
      unpauseMilestone(a.memexId, ms.handle, { reason: "Review passed", specs: all.slice(0, 2) }, ctx),
    );

    const paused = await pausedAtMap(a.memexId, [ms.id, ...ms.specs.map((s) => s.id)]);
    expect([paused.get(ms.id), paused.get(ms.specs[0]!.id), paused.get(ms.specs[1]!.id)]).toEqual([null, null, null]);
    expect(paused.get(ms.specs[2]!.id)).not.toBeNull();
    const unpausedRows = (await journalOf(a.memexId, ms.specs.map((s) => s.id))).filter((r) => r.kind === "unpaused");
    expect(unpausedRows.map((r) => r.reason)).toEqual(["Review passed", "Review passed"]);
    const rows = await pauseEventsOf(a.memexId, ms.id);
    expect(rows.at(-1)).toMatchObject({ kind: "unpaused", reason: "Review passed", toValue: { specs: all.slice(0, 2) } });
    for (const r of unpausedRows) expect(r.createdAt.getTime()).toBe(rows.at(-1)!.createdAt.getTime());
    expect(result).toMatchObject({ specs: all.slice(0, 2), skipped: [], pausedAt: null });
    expect(events.map((e) => [e.entity, e.action])).toEqual([
      ["milestone", "unpaused"],
      ["document", "updated"],
      ["document", "updated"],
    ]);
  });

  it("unpausing a milestone that is not paused writes and emits nothing", async () => {
    tagAc(AC(19));
    tagAc(AC(9));
    const ms = await milestone({ count: 1 });
    const before = await snapshot(a.memexId, ms);
    const { result, events } = await emitted(a.memexId, () => unpauseMilestone(a.memexId, ms.handle, { reason: "Just in case" }, ctx));
    expect(result).toMatchObject({ id: ms.id, pausedAt: null, event: null, specs: [] });
    expect(events).toEqual([]);
    expect(await snapshot(a.memexId, ms)).toEqual(before);
  });

  it("with `specs`, unpausing a milestone that is not paused still unpauses the named paused Specs, and nothing of the milestone", async () => {
    tagAc(AC(16));
    const ms = await milestone({ count: 2 });
    await pauseSpec(a.memexId, ms.specs[0]!.id, "Paused on its own", ctx);
    const eventsBefore = await milestoneEventsOf(a.memexId, ms.id);

    const { result, events } = await emitted(a.memexId, () =>
      unpauseMilestone(a.memexId, ms.handle, { reason: "Carry on", specs: ms.specs.map((s) => s.handle) }, ctx),
    );

    expect(await pausedAtOf(a.memexId, ms.specs[0]!.id)).toBeNull();
    expect((await journalOf(a.memexId, [ms.specs[0]!.id])).map((r) => r.kind)).toEqual(["paused", "unpaused"]);
    expect(await milestoneEventsOf(a.memexId, ms.id)).toEqual(eventsBefore);
    expect(result).toMatchObject({ event: null, specs: [ms.specs[0]!.handle], skipped: [ms.specs[1]!.handle] });
    expect(events.map((e) => [e.entity, e.action, e.docId])).toEqual([["document", "updated", ms.specs[0]!.id]]);
  });
});

// ── ac-19: stages ────────────────────────────────────────────────────────────

describe("a pause beside the stage (ac-19)", () => {
  it("refuses to pause a Done milestone: Reopen it first (409, the Done code), writing nothing", async () => {
    tagAc(AC(19));
    const ms = await milestone({ count: 1 });
    await changeMilestoneStage(ctx, a.memexId, ms.handle, "sign_off");
    await setStatus(a.memexId, [ms.specs[0]!.id], "done");
    await changeMilestoneStage(ctx, a.memexId, ms.handle, "done");
    const before = await snapshot(a.memexId, ms);

    const err = await pauseMilestone(a.memexId, ms.handle, { reason: REASON }, ctx).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(ConflictError);
    expect((err as ConflictError).code).toBe(MILESTONE_DONE_CODE);
    expect((err as Error).message).toMatch(/is Done[\s\S]*Reopen it first/);
    expect(await snapshot(a.memexId, ms)).toEqual(before);
  });

  // spec-603 t-8 (spec-592 issue-4): a milestone has no restore, so the refusal never says
  // "Restore it first" — it says why, and nothing a person cannot do.
  it("refuses to pause an archived milestone, saying an archive is kept as it is, writing nothing", async () => {
    tagAc(AC(19));
    const ms = await milestone({ count: 1 });
    await archiveMilestone(ctx, a.memexId, ms.handle, "Superseded");
    const before = await snapshot(a.memexId, ms);
    const err = await pauseMilestone(a.memexId, ms.handle, { reason: REASON }, ctx).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ValidationError);
    expect((err as ValidationError).code).toBe(MILESTONE_ARCHIVED_CODE);
    expect((err as Error).message).toMatch(/is archived[\s\S]*kept as it was/);
    expect((err as Error).message).not.toMatch(/Restore/);
    expect(await snapshot(a.memexId, ms)).toEqual(before);
  });

  it("never refuses an unpause: a pause open at Mark done, or on an archived milestone, can always be ended", async () => {
    tagAc(AC(19));
    const done = await milestone({ count: 1 });
    await pauseMilestone(a.memexId, done.handle, { reason: REASON }, ctx);
    await changeMilestoneStage(ctx, a.memexId, done.handle, "sign_off");
    await setStatus(a.memexId, [done.specs[0]!.id], "done");
    await changeMilestoneStage(ctx, a.memexId, done.handle, "done");
    expect(await pausedAtOf(a.memexId, done.id)).not.toBeNull();
    await unpauseMilestone(a.memexId, done.handle, { reason: "Finished anyway" }, ctx);
    expect(await pausedAtOf(a.memexId, done.id)).toBeNull();

    const archived = await milestone({ count: 1 });
    await pauseMilestone(a.memexId, archived.handle, { reason: REASON }, ctx);
    await archiveMilestone(ctx, a.memexId, archived.handle, "Dropped");
    await unpauseMilestone(a.memexId, archived.handle, { reason: "Clearing it" }, ctx);
    expect(await pausedAtOf(a.memexId, archived.id)).toBeNull();
    expect((await pauseEventsOf(a.memexId, archived.id)).map((e) => e.kind)).toEqual(["paused", "unpaused"]);
  });

  it("changes no stage, rank or membership", async () => {
    tagAc(AC(19));
    const ms = await milestone({ count: 2 });
    const row = await milestoneRow(a.memexId, ms.id);
    const members = await membersOf(a.memexId, ms.tagId);
    await pauseMilestone(a.memexId, ms.handle, { reason: REASON, specs: ms.specs.map((s) => s.handle) }, ctx);
    expect(await milestoneRow(a.memexId, ms.id)).toEqual(row);
    expect(await membersOf(a.memexId, ms.tagId)).toEqual(members);
    await unpauseMilestone(a.memexId, ms.handle, { reason: "Over", specs: ms.specs.map((s) => s.handle) }, ctx);
    expect(await milestoneRow(a.memexId, ms.id)).toEqual(row);
    expect(await membersOf(a.memexId, ms.tagId)).toEqual(members);
    // Specs keep their phase through both acts (spec-589).
    const statuses = await runWithMemexId(a.memexId, async () =>
      db.select({ status: documents.status }).from(documents).where(inArray(documents.id, ms.specs.map((s) => s.id))),
    );
    expect(statuses.map((s) => s.status)).toEqual(["build", "build"]);
  });

  it("Start, the backward moves, Mark done, Reopen and a re-rank work on a paused milestone as on one not paused", async () => {
    tagAc(AC(19));
    const ms = await milestone({ count: 1, plan: true });
    await pauseMilestone(a.memexId, ms.handle, { reason: REASON }, ctx);
    const pausedAt = await pausedAtOf(a.memexId, ms.id);

    await startMilestone(ctx, a.memexId, ms.handle);
    expect((await milestoneRow(a.memexId, ms.id))?.stage).toBe("in_progress");
    await changeMilestoneStage(ctx, a.memexId, ms.handle, "sign_off");
    await changeMilestoneStage(ctx, a.memexId, ms.handle, "in_progress", "One more look");
    await changeMilestoneStage(ctx, a.memexId, ms.handle, "sign_off");
    await setStatus(a.memexId, [ms.specs[0]!.id], "done");
    await changeMilestoneStage(ctx, a.memexId, ms.handle, "done");
    expect((await milestoneRow(a.memexId, ms.id))?.stage).toBe("done");
    await changeMilestoneStage(ctx, a.memexId, ms.handle, "sign_off", "A gap turned up");
    await changeMilestoneStage(ctx, a.memexId, ms.handle, "in_progress", "Back to work");
    await rankMilestone(ctx, a.memexId, ms.handle, { top: true });
    expect((await milestoneRow(a.memexId, ms.id))?.stage).toBe("in_progress");

    // The pause sat beside every move, untouched.
    expect(await pausedAtOf(a.memexId, ms.id)).toEqual(pausedAt);
  });
});

// ── ac-21 / ac-3: joining never pauses; pausing Specs never pauses the milestone ─

describe("joining a paused milestone, and Spec pauses (ac-21, ac-3)", () => {
  it("tagging a Spec into a paused milestone never pauses it; it is named as not paused, and pausing it is a deliberate act", async () => {
    tagAc(AC(21));
    const ms = await milestone({ count: 1 });
    await pauseMilestone(a.memexId, ms.handle, { reason: REASON, specs: [ms.specs[0]!.handle] }, ctx);
    const joiner = await seedSpec(a.memexId, { status: "specify" });

    const head = await findMilestone(a.memexId, ms.handle);
    await addSpecToMilestone(ctx, a.memexId, head, joiner.handle, undefined, a.actor.id);

    expect(await pausedAtOf(a.memexId, joiner.id)).toBeNull();
    expect(await journalOf(a.memexId, [joiner.id])).toEqual([]);
    const read = await getMilestone(a.memexId, ms.id);
    expect(read?.unpausedSpecs).toEqual([joiner.handle]);

    // dec-6's "Pause them": a second pause row in the same pause, paused_at kept.
    const first = await pausedAtOf(a.memexId, ms.id);
    const result = await pauseMilestone(a.memexId, ms.handle, { reason: "Pausing the newcomer too", specs: read!.unpausedSpecs }, ctx);
    expect(result).toMatchObject({ pausedAt: first, specs: [joiner.handle], unpausedSpecs: [] });
    const after = await getMilestone(a.memexId, ms.id);
    expect(after?.unpausedSpecs).toEqual([]);
    expect(after?.paused?.specs).toEqual([ms.specs[0]!.handle, joiner.handle]);
  });

  it("the unpause accepts exactly the Specs the read offers it", async () => {
    tagAc(AC(21));
    tagAc(AC(16));
    const ms = await milestone({ count: 3 });
    await pauseMilestone(a.memexId, ms.handle, { reason: REASON, specs: ms.specs.map((s) => s.handle) }, ctx);
    const offered = (await getMilestone(a.memexId, ms.id))!.paused!.specs;
    expect(offered).toEqual(ms.specs.map((s) => s.handle));

    const result = await unpauseMilestone(a.memexId, ms.handle, { reason: "All clear", specs: offered }, ctx);

    expect(result).toMatchObject({ specs: offered, skipped: [] });
    expect(await pausedAtMap(a.memexId, ms.specs.map((s) => s.id))).toEqual(new Map(ms.specs.map((s) => [s.id, null])));
  });

  it("pausing every Spec of a milestone never pauses the milestone (ac-3)", async () => {
    tagAc(AC(3));
    const ms = await milestone({ count: 2 });
    for (const s of ms.specs) await pauseSpec(a.memexId, s.id, "Blocked upstream", ctx);
    expect(await pausedAtOf(a.memexId, ms.id)).toBeNull();
    expect(await pauseEventsOf(a.memexId, ms.id)).toEqual([]);
  });

  it("spec-589's own entry point still refuses a milestone", async () => {
    tagAc(AC(3));
    const ms = await milestone({ count: 1 });
    await expect(pauseSpec(a.memexId, ms.id, REASON, ctx)).rejects.toThrow(/is a milestone/);
  });
});

// ── tenancy and the switch ─────────────────────────────────────────────────────

describe("tenancy and the Milestones switch", () => {
  it("another Memex's milestone is not found (std-7), and nothing is written to it", async () => {
    tagAc(AC(19));
    const theirs = await milestone({ count: 1, memex: b });
    // Handles are numbered per Memex, so name one `a` does not have.
    await expect(pauseMilestone(a.memexId, "ms-999999", { reason: REASON }, ctx)).rejects.toBeInstanceOf(NotFoundError);
    await expect(unpauseMilestone(a.memexId, "ms-999999", { reason: REASON }, ctx)).rejects.toBeInstanceOf(NotFoundError);
    expect(await pausedAtOf(b.memexId, theirs.id)).toBeNull();
  });

  it("with the switch off, both acts are refused as if milestones did not exist", async () => {
    const ms = await milestone({ count: 1, memex: off });
    await db.update(memexes).set({ milestonesEnabled: false }).where(eq(memexes.id, off.memexId));
    for (const act of [pauseMilestone, unpauseMilestone]) {
      const err = await act(off.memexId, ms.handle, { reason: REASON }, ctx).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(NotFoundError);
      expect((err as NotFoundError).code).toBe(MILESTONES_DISABLED_CODE);
    }
    expect(await pausedAtOf(off.memexId, ms.id)).toBeNull();
  });

  it("a ctx without a channel does not compile (std-32)", () => {
    // @ts-expect-error — PauseCtx requires the channel; an unthreaded surface is refused at compile time.
    const missing: PauseCtx = { actorUserId: a.actor.id };
    expect(missing.channel).toBeUndefined();
  });
});

// ── concurrency ──────────────────────────────────────────────────────────────

describe("concurrent pauses", () => {
  it("two multi-Spec pauses on overlapping Specs both commit, without deadlock, each Spec paused once", async () => {
    tagAc(AC(16));
    tagAc(AC(9));
    const ms = await milestone({ count: 4 });
    const [s1, s2, s3, s4] = ms.specs.map((s) => s.handle);

    const results = await Promise.allSettled([
      pauseMilestone(a.memexId, ms.handle, { reason: "First batch", specs: [s3!, s1!, s2!] }, ctx),
      pauseMilestone(a.memexId, ms.handle, { reason: "Second batch", specs: [s4!, s2!, s3!] }, agentCtx),
      pauseSpec(a.memexId, ms.specs[2]!.id, "On its own", ctx).catch((e: unknown) => e),
    ]);

    expect(results.slice(0, 2).map((r) => r.status)).toEqual(["fulfilled", "fulfilled"]);
    const paused = await pausedAtMap(a.memexId, ms.specs.map((s) => s.id));
    for (const s of ms.specs) expect(paused.get(s.id)).not.toBeNull();
    // Each Spec has one milestone-made pause: the two acts' Specs never overlap.
    const acted = results
      .slice(0, 2)
      .flatMap((r) => (r.status === "fulfilled" ? [...(r.value as { specs: readonly string[] }).specs] : []));
    expect(new Set(acted).size).toBe(acted.length);
    const rows = await pauseEventsOf(a.memexId, ms.id);
    expect(rows.map((r) => r.kind)).toEqual(["paused", "paused"]);
    expect(rows[0]!.createdAt.getTime()).toBe((await pausedAtOf(a.memexId, ms.id))!.getTime());
    const journal = await journalOf(a.memexId, ms.specs.map((s) => s.id));
    const perSpec = new Map<string, number>();
    for (const r of journal) perSpec.set(r.briefId!, (perSpec.get(r.briefId!) ?? 0) + (r.kind === "paused" ? 1 : 0));
    for (const s of ms.specs.filter((x) => x.id !== ms.specs[2]!.id)) expect(perSpec.get(s.id)).toBe(1);
  });
});
