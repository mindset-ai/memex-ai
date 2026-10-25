// spec-592 t-4 — paused time is dead time, against a real database (dec-3 (i)):
// - readPauseIntervals folds a milestone's `paused` / `unpaused` rows into pauses: a
//   `paused` row inside an open pause (a re-pause) opens nothing new, and a pause still
//   open has no end;
// - a milestone paused and then Marked done records pausedDays in its done_record, its
//   active time leaves the pause out, and its Done read, record rows and Done tab row all
//   say so; a pause still open at Mark done runs to that Done;
// - a Sign off milestone's live time counts its open pause to now;
// - a milestone never paused records no pausedDays (spec-591's record, unchanged), and its
//   Done tab row reads 0.
//
// The pause service is spec-592 t-3's, so the pause here is written directly in the shape
// that service writes (the milestone's documents.paused_at and its `paused` / `unpaused`
// rows, created_at = the act's time). The clock is the database's: every backdate is
// `now() - interval`, and Mark done stamps now(). std-37: a per-file Memex, unique tags.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { tagAc } from "@memex-ai-ac/vitest";
import { and, eq, sql } from "drizzle-orm";
import type { DoneRecord } from "@memex/shared";
import { db, runWithMemexId } from "../../db/connection.js";
import { documents, milestoneEvents } from "../../db/schema.js";
import type { RequestCtx } from "../mutate.js";
import { changeMilestoneStage, createMilestone, startMilestone } from "./index.js";
import { readPauseIntervals } from "./done-record.js";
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

let fx: MilestoneFixtureMemex;
let ctx: RequestCtx;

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

describe("readPauseIntervals (dec-3)", () => {
  it("opens a pause at the first `paused` row, ignores a re-pause inside it, and leaves the last one open", async () => {
    tagAc(AC_11);
    const m = await startedMilestone("intervals", 20);
    await pauseRow(m, "paused", 10 * H);
    await pauseRow(m, "paused", 9 * H); // a re-pause ("Pause them"): no new interval
    await pauseRow(m, "unpaused", 7 * H);
    await pauseRow(m, "paused", 2 * H);
    const intervals = await runWithMemexId(fx.memexId, () => readPauseIntervals(db, m.id));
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
    await pauseRow(m, "paused", 150);
    await pauseRow(m, "paused", 140);
    await pauseRow(m, "unpaused", 78);
    const record = await markDone(m);
    expect(record.time).toEqual({ elapsedDays: 10, activeDays: 7, reopenCount: 0, pausedDays: 3 });

    const detail = await read(m.id);
    expect(detail.done?.record.time).toEqual(record.time);
    expect(detail.done?.rows.timeline).toContain("10 days, 7 active · paused 3 days");
    // The live time on the Done page agrees with the frozen record.
    expect(detail.time).toMatchObject({ elapsedDays: 10, activeDays: 7, pausedDays: 3, text: "10 days, 7 active · paused 3 days" });

    expect(await doneRow(m.handle)).toMatchObject({ elapsedDays: 10, activeDays: 7, pausedDays: 3, reopenCount: 0 });
  });

  it("a pause still open at Mark done runs to that Done", async () => {
    tagAc(AC_11);
    tagAc(AC_23);
    const m = await startedMilestone("open-at-done", 10.5);
    await pauseRow(m, "paused", 4 * H + 6); // 4.25 days ago, never unpaused
    const record = await markDone(m);
    expect(record.time).toEqual({ elapsedDays: 10, activeDays: 6, reopenCount: 0, pausedDays: 4 });
    expect(await doneRow(m.handle)).toMatchObject({ pausedDays: 4, activeDays: 6 });
  });

  it("a Sign off milestone's live time counts its open pause up to now", async () => {
    tagAc(AC_11);
    const m = await startedMilestone("signoff", 8.5);
    await changeMilestoneStage(ctx, fx.memexId, m.handle, "sign_off");
    await pauseRow(m, "paused", 2 * H + 6);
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
  });
});
