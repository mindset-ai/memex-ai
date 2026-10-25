// spec-592 t-4 — paused time is dead time, against a real database (dec-3 (i)):
// - readStageMovesAndPauses reads a milestone's stage moves and its pauses in ONE query
//   (std-39): a `paused` row inside an open pause (a re-pause) opens nothing new, and a
//   pause still open has no end;
// - a milestone paused and then Marked done records pausedDays in its done_record, its
//   active time leaves the pause out, and its Done read, record rows and Done tab row all
//   say so; a pause still open at Mark done runs to that Done;
// - a Sign off milestone's live time counts its open pause to now;
// - a milestone never paused records no pausedDays (spec-591's record, unchanged), and its
//   Done tab row reads 0.
//
// The time cases pause and unpause through the real writer (t-3's pauseMilestone /
// unpauseMilestone), then backdate the row each act just wrote (and, for the act that
// opened the pause, documents.paused_at with it), so the reads are tied to what the writer
// writes. The reader's own test writes its rows directly, to pin the folding rule on an
// exact sequence. The clock is the database's: every backdate is `now() - interval`, and
// Mark done stamps now(). std-37: a per-file Memex, unique tags.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";
import { and, eq, sql } from "drizzle-orm";
import type { DoneRecord } from "@memex/shared";
import { db, runWithMemexId } from "../../db/connection.js";
import { documents, milestoneEvents } from "../../db/schema.js";
import type { PauseCtx } from "../spec-pause.js";
import { changeMilestoneStage, createMilestone, pauseMilestone, startMilestone, unpauseMilestone } from "./index.js";
import { readStageMovesAndPauses } from "./done-record.js";
import { getMilestone, getMilestoneList, type MilestoneDetail } from "./reads.js";
import {
  cleanupMilestoneFixtures,
  linkTag,
  seedMilestoneMemex,
  seedSpec,
  type FixtureSpec,
  type MilestoneFixtureMemex,
} from "./__test__/fixtures.js";

const AC_11 = "mindset-prod/memex-building-itself/specs/spec-592/acs/ac-11";
const AC_23 = "mindset-prod/memex-building-itself/specs/spec-592/acs/ac-23";
// spec-591 t-25 (issue-7): the Done tab row shows the record's time line, paused days included.
const AC_591_45 = "mindset-prod/memex-building-itself/specs/spec-591/acs/ac-45";

let fx: MilestoneFixtureMemex;
let ctx: PauseCtx;

beforeAll(async () => {
  fx = await seedMilestoneMemex("s592dtp");
  ctx = { actorUserId: fx.actor.id, channel: "rest_ui" };
});

afterAll(async () => {
  await cleanupMilestoneFixtures();
});

// ── fixtures (raw writes stay in the test file: the std-8 mutate-coverage scan) ──

interface Ms {
  readonly id: string;
  readonly handle: string;
  readonly spec: FixtureSpec;
}

let seq = 0;

/** A started milestone with one Spec in Build, its Start backdated by `startedDaysAgo`. */
async function startedMilestone(label: string, startedDaysAgo: number): Promise<Ms> {
  seq += 1;
  const ms = await createMilestone(ctx, fx.memexId, {
    title: `Paused time ${label} ${seq}`,
    ownerUserId: fx.actor.id,
    targetDate: "2027-03-01",
    tag: { kind: "new", value: `paused-time-${label}-${seq}` },
  });
  const spec = await seedSpec(fx.memexId, { status: "build" });
  await linkTag(fx.memexId, ms.tag.id, [spec.id]);
  await startMilestone(ctx, fx.memexId, ms.handle);
  await runWithMemexId(fx.memexId, () =>
    db.execute(
      sql`UPDATE milestones SET started_at = now() - make_interval(hours => ${Math.round(startedDaysAgo * 24)})
           WHERE document_id = ${ms.id}::uuid`,
    ),
  );
  return { id: ms.id, handle: ms.handle, spec };
}

/** One `paused` / `unpaused` row `hoursAgo` back, as the pause service writes it; a pause sets paused_at (first kept), an unpause clears it. */
async function pauseRow(m: Ms, kind: "paused" | "unpaused", hoursAgo: number): Promise<void> {
  await runWithMemexId(fx.memexId, async () => {
    const at = sql`now() - make_interval(hours => ${hoursAgo})`;
    await db.insert(milestoneEvents).values({
      memexId: fx.memexId,
      milestoneId: m.id,
      milestoneHandle: m.handle,
      kind,
      reason: kind === "paused" ? "Waiting on the payments partner" : "Partner is back",
      toValue: { specs: [] },
      actorName: fx.actor.name,
      channel: "rest_ui",
      createdAt: at,
    });
    await db
      .update(documents)
      .set({ pausedAt: kind === "paused" ? sql`COALESCE(${documents.pausedAt}, ${at})` : null })
      .where(and(eq(documents.id, m.id), eq(documents.memexId, fx.memexId)));
  });
}

/**
 * Pause (or unpause) through the real writer, then move the row that act just wrote
 * `hoursAgo` back; `opens` also moves documents.paused_at to it (the act that opened the
 * pause wrote both with one timestamp, dec-3).
 */
async function act(m: Ms, kind: "paused" | "unpaused", hoursAgo: number, opens = false): Promise<void> {
  const write = kind === "paused" ? pauseMilestone : unpauseMilestone;
  await write(fx.memexId, m.handle, { reason: kind === "paused" ? "Waiting on the payments partner" : "Partner is back" }, ctx);
  await runWithMemexId(fx.memexId, async () => {
    const [row] = (await db.execute(sql`
      UPDATE milestone_events SET created_at = now() - make_interval(hours => ${hoursAgo})
       WHERE id = (SELECT e.id FROM milestone_events e
                    WHERE e.milestone_id = ${m.id}::uuid AND e.kind = ${kind}
                    ORDER BY e.created_at DESC, e.id DESC LIMIT 1)
      RETURNING created_at`)) as unknown as Array<{ created_at: Date | string }>;
    expect(row).toBeDefined();
    if (opens) {
      await db
        .update(documents)
        .set({ pausedAt: new Date(row.created_at) })
        .where(and(eq(documents.id, m.id), eq(documents.memexId, fx.memexId)));
    }
  });
}

/** The Spec Done (directly: fixture setup), then Sign off and Mark done through the stage machine. */
async function markDone(m: Ms): Promise<DoneRecord> {
  await runWithMemexId(fx.memexId, () =>
    db
      .update(documents)
      .set({ status: "done", statusChangedAt: new Date() })
      .where(and(eq(documents.id, m.spec.id), eq(documents.memexId, fx.memexId))),
  );
  await changeMilestoneStage(ctx, fx.memexId, m.handle, "sign_off");
  const res = await changeMilestoneStage(ctx, fx.memexId, m.handle, "done");
  return res.doneRecord as DoneRecord;
}

async function read(id: string): Promise<MilestoneDetail> {
  const m = await getMilestone(fx.memexId, id);
  expect(m).not.toBeNull();
  return m as MilestoneDetail;
}

async function doneRow(handle: string) {
  const list = await getMilestoneList(fx.memexId, { stage: "done" });
  return list.items.find((i) => i.handle === handle)?.done;
}

const H = 24;

// ── tests ─────────────────────────────────────────────────────────────────────

describe("readStageMovesAndPauses (dec-3, std-39)", () => {
  it("opens a pause at the first `paused` row, ignores a re-pause inside it, and leaves the last one open", async () => {
    tagAc(AC_11);
    const m = await startedMilestone("intervals", 20);
    await pauseRow(m, "paused", 10 * H);
    await pauseRow(m, "paused", 9 * H); // a re-pause ("Pause them"): no new interval
    await pauseRow(m, "unpaused", 7 * H);
    await pauseRow(m, "paused", 2 * H);
    const { moves, pauses: intervals } = await runWithMemexId(fx.memexId, () => readStageMovesAndPauses(db, m.id));
    // Start writes no stage_changed row, so the moves are empty; the pause rows are not moves.
    expect(moves).toEqual([]);
    expect(intervals).toHaveLength(2);
    const [first, open] = intervals;
    // -10 days → -7 days; each row's now() is its own statement's, so allow the seconds between.
    const span = (first.end as Date).getTime() - first.start.getTime();
    expect(span).toBeGreaterThanOrEqual(3 * H * 3_600_000);
    expect(span).toBeLessThan(3 * H * 3_600_000 + 60_000);
    expect(open.end).toBeNull();
    expect(first.start.getTime()).toBeLessThan(open.start.getTime());
  });
});

describe("a paused milestone's time (dec-3 (i), ac-11, ac-23)", () => {
  it("paused then Marked done: the record has pausedDays, active leaves the pause out, and every Done surface says so", async () => {
    tagAc(AC_11);
    tagAc(AC_23);
    // Started 10.5 days ago, paused from -6.25 to -3.25 days (with a re-pause inside it).
    const m = await startedMilestone("done", 10.5);
    await act(m, "paused", 150, true);
    await act(m, "paused", 140); // a re-pause: a new row, paused_at kept
    await act(m, "unpaused", 78);
    const record = await markDone(m);
    expect(record.time).toEqual({ elapsedDays: 10, activeDays: 7, reopenCount: 0, pausedDays: 3 });

    const detail = await read(m.id);
    expect(detail.done?.record.time).toEqual(record.time);
    expect(detail.done?.rows.timeline).toContain("10 days, 7 active · paused 3 days");
    // The live time on the Done page agrees with the frozen record.
    expect(detail.time).toMatchObject({ elapsedDays: 10, activeDays: 7, pausedDays: 3, text: "10 days, 7 active · paused 3 days" });

    expect(await doneRow(m.handle)).toMatchObject({ elapsedDays: 10, activeDays: 7, pausedDays: 3, reopenCount: 0 });
    // spec-591 t-25: the Done tab row's time line is the record's, paused days and all.
    tagAc(AC_591_45);
    expect((await doneRow(m.handle))?.timeText).toBe("10 days, 7 active · paused 3 days");
  });

  it("a pause still open at Mark done runs to that Done", async () => {
    tagAc(AC_11);
    tagAc(AC_23);
    const m = await startedMilestone("open-at-done", 10.5);
    await act(m, "paused", 4 * H + 6, true); // 4.25 days ago, never unpaused
    const record = await markDone(m);
    expect(record.time).toEqual({ elapsedDays: 10, activeDays: 6, reopenCount: 0, pausedDays: 4 });
    expect(await doneRow(m.handle)).toMatchObject({ pausedDays: 4, activeDays: 6 });
  });

  it("a Sign off milestone's live time counts its open pause up to now", async () => {
    tagAc(AC_11);
    const m = await startedMilestone("signoff", 8.5);
    await changeMilestoneStage(ctx, fx.memexId, m.handle, "sign_off");
    await act(m, "paused", 2 * H + 6, true);
    const detail = await read(m.id);
    expect(detail.time).toEqual({
      elapsedDays: 8,
      activeDays: 6,
      reopenCount: 0,
      pausedDays: 2,
      text: "8 days, 6 active · paused 2 days",
    });
  });

  it("a milestone never paused records spec-591's time, key for key, and its Done tab row reads 0 paused days", async () => {
    tagAc(AC_11);
    const m = await startedMilestone("never", 5.5);
    const record = await markDone(m);
    expect(record.time).toEqual({ elapsedDays: 5, activeDays: 5, reopenCount: 0 });
    expect(record.time).not.toHaveProperty("pausedDays");
    const detail = await read(m.id);
    expect(detail.done?.rows.timeline).toContain("5 days, 5 active");
    expect(await doneRow(m.handle)).toMatchObject({ elapsedDays: 5, activeDays: 5, pausedDays: 0 });
    // spec-591 t-25: 0 paused days are left out of the Done tab's time line, as the record leaves them out.
    tagAc(AC_591_45);
    expect((await doneRow(m.handle))?.timeText).toBe("5 days, 5 active");
  });
});
