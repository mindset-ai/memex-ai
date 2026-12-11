// ENTERPRISE EDITION — Memex Enterprise License (see LICENSE_EE.md).
//
// spec-692 t-2 — the stored counts and the 90-day retention, end to end: events are
// counted by the drain into per-day and per-window counts of distinct subjects, then the
// real daily partition job (scripts/maintain-test-events-partitions.mjs, spawned as its
// own process against this worker's database) drops the raw partitions older than 90 days
// and no others, prunes the working tables, and every stored number is unchanged.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { spawn } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import postgres from "postgres";
import { and, eq } from "drizzle-orm";
import { tagAc } from "@memex-ai-ac/vitest";
import { OUTCOME_EVENTS_RETENTION_DAYS, OUTCOME_SUBJECT_DAYS_RETENTION_DAYS } from "@memex/shared";
import { db, runWithMemexId } from "../../../db/connection.js";
import { milestoneAcs } from "../../../db/schema.js";
import {
  outcomeDailyCounts,
  outcomeEventIds,
  outcomeEventRefusals,
  outcomeEvents,
  outcomeSubjectDays,
  outcomeWindowCounts,
} from "../../../db/.ee/outcomes/schema.js";
import { acceptOutcomeEvents } from "./accept.js";
import { drainAllOutcomePending } from "./drain.js";
import { readBehaviourCounts, readDailySeries, utcDay } from "./counts.js";
import { mintOutcomeSendingKey } from "./sending-keys.js";
import { OutcomeRateLimiter } from "./rate-limit.js";
import {
  cleanupMilestoneFixtures,
  seedMilestoneMemex,
  type MilestoneFixtureMemex,
} from "../../milestones/__test__/fixtures.js";
import { seedMilestoneAcAndSpec, type SignoffFixture } from "../../milestones/__test__/signoff-fixtures.js";
// @ts-expect-error — a plain ESM script with no declaration file; only its constants are read.
import { OUTCOME_RETENTION_DAYS } from "../../../../scripts/.ee/outcomes/outcome-events-partitions.mjs";

const AC = (n: number) => `mindset-prod/memex-building-itself/specs/spec-692/acs/ac-${n}`;
const DAY = 86_400_000;
const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPT = resolve(HERE, "../../../../scripts/maintain-test-events-partitions.mjs");

let m: MilestoneFixtureMemex;
let f: SignoffFixture;
let raw: postgres.Sql;
let todayMs: number;

const dayName = (ms: number) => `outcome_events_${new Date(ms).toISOString().slice(0, 10).replace(/-/g, "")}`;

/** A day partition made the way the job makes one: as the owner role, closed to memex_app. */
async function makePartition(dayMs: number): Promise<string> {
  const name = dayName(dayMs);
  await raw.begin(async (tx) => {
    await tx.unsafe("SET LOCAL ROLE outcome_events_owner");
    await tx.unsafe(`CREATE TABLE outcome_events_partitions."${name}" (LIKE public.outcome_events INCLUDING DEFAULTS INCLUDING CONSTRAINTS)`);
    await tx.unsafe(`REVOKE ALL ON outcome_events_partitions."${name}" FROM memex_app`);
    await tx.unsafe(
      `ALTER TABLE public.outcome_events ATTACH PARTITION outcome_events_partitions."${name}" FOR VALUES FROM ('${new Date(dayMs).toISOString()}') TO ('${new Date(dayMs + DAY).toISOString()}')`,
    );
  });
  return name;
}

async function partitionNames(): Promise<string[]> {
  const rows = await raw`
    SELECT c.relname AS name FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid
    WHERE i.inhparent = 'public.outcome_events'::regclass ORDER BY 1
  `;
  return rows.map((r) => r.name as string);
}

function runJob(): Promise<{ code: number | null; stdout: string; stderr: string; result: any }> {
  return new Promise((done) => {
    const child = spawn(process.execPath, [SCRIPT], {
      env: { ...process.env, DATABASE_URL: process.env.DATABASE_URL, PARTITION_LOCK_WAIT_SECONDS: "5" },
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.on("close", (code) => {
      const line = stdout.split("\n").reverse().find((l) => l.startsWith("{"));
      done({ code, stdout, stderr, result: line ? JSON.parse(line) : null });
    });
  });
}

const snapshot = async () =>
  runWithMemexId(m.memexId, async () => ({
    daily: (
      await db.select().from(outcomeDailyCounts).where(eq(outcomeDailyCounts.memexId, m.memexId))
    ).map(({ updatedAt: _u, ...r }) => r).sort((x, y) => String(x.day).localeCompare(String(y.day))),
    windows: (
      await db.select().from(outcomeWindowCounts).where(eq(outcomeWindowCounts.memexId, m.memexId))
    ).sort((x, y) => String(x.windowEndDay).localeCompare(String(y.windowEndDay))),
  }));

beforeAll(async () => {
  raw = postgres(process.env.DATABASE_URL as string, { max: 1, onnotice: () => {} });
  const [{ ms }] = await raw`SELECT (extract(epoch FROM date_trunc('day', now() AT TIME ZONE 'UTC')) * 1000)::float8 AS ms`;
  todayMs = Number(ms);
  m = await seedMilestoneMemex("oeretain");
  f = await seedMilestoneAcAndSpec(m, "oeretain");
  await db
    .update(milestoneAcs)
    .set({ measureEventKey: "retain.step", measureTarget: 5, measureWindowDays: 7 })
    .where(eq(milestoneAcs.id, f.milestoneAcId));
});

afterAll(async () => {
  await runWithMemexId(m.memexId, () => db.delete(outcomeEvents).where(eq(outcomeEvents.memexId, m.memexId)));
  await cleanupMilestoneFixtures();
  await raw.end({ timeout: 5 });
});

describe("spec-692: the job's retention constant is the contract's", () => {
  it("drops raw events after OUTCOME_EVENTS_RETENTION_DAYS", () => {
    tagAc(AC(12));
    expect(OUTCOME_RETENTION_DAYS).toBe(OUTCOME_EVENTS_RETENTION_DAYS);
  });
});

describe("spec-692: distinct subjects per day and per window", () => {
  it("counts a subject once a day and once a window, however many events and days it sends on", async () => {
    tagAc(AC(16));
    tagAc(AC(6));
    const key = await mintOutcomeSendingKey(m.memexId, "retain", m.actor.id);
    const now = Date.now();
    const yesterday = new Date(now - DAY).toISOString();
    const today = new Date(Math.max(todayMs, now - 60_000)).toISOString();
    const r = await acceptOutcomeEvents(
      key.row,
      [
        { event_id: "w1", event_key: "retain.step", subject: "alice", occurred_at: yesterday },
        { event_id: "w2", event_key: "retain.step", subject: "alice", occurred_at: today },
        { event_id: "w3", event_key: "retain.step", subject: "alice", occurred_at: today },
        { event_id: "w4", event_key: "retain.step", subject: "bob", occurred_at: today },
      ],
      { limiter: new OutcomeRateLimiter() },
    );
    expect(r.accepted).toBe(4);
    await drainAllOutcomePending();

    const series = (await readDailySeries(m.memexId, [f.milestoneAcId], { days: 2 })).get(f.milestoneAcId)!;
    expect(series).toEqual([
      // spec-692 t-4 (ac-22): each day also carries its accepted events.
      { day: utcDay(new Date(now - DAY)), count: 1, eventCount: 1 },
      { day: utcDay(new Date(now)), count: 2, eventCount: 3 },
    ]);
    const counts = await readBehaviourCounts(m.memexId, [{ behaviourId: f.milestoneAcId, windowDays: 7 }]);
    expect(counts.get(f.milestoneAcId)?.count).toBe(2); // alice and bob, not 1 + 2
    expect(counts.get(f.milestoneAcId)?.eventCount).toBe(4); // every accepted event in the window
    const [win] = await runWithMemexId(m.memexId, () =>
      db.select().from(outcomeWindowCounts).where(
        and(eq(outcomeWindowCounts.behaviourId, f.milestoneAcId), eq(outcomeWindowCounts.windowEndDay, utcDay(new Date(now)))),
      ),
    );
    expect(win).toMatchObject({ windowDays: 7, distinctSubjects: 2 });
  });
});

describe("spec-692: raw events are kept 90 days and no number changes when they go", () => {
  it("drops partitions wholly older than 90 days and no others, prunes, and leaves every stored count as it was", async () => {
    tagAc(AC(12));
    tagAc(AC(6));
    const old = todayMs - 100 * DAY;
    const p100 = await makePartition(old);
    const p91 = await makePartition(todayMs - 91 * DAY);
    const p90 = await makePartition(todayMs - 90 * DAY);

    // Two subjects' events received 100 days ago (written as the drain finds them: pending).
    await runWithMemexId(m.memexId, async () => {
      const [ms] = await db.select({ o: milestoneAcs.milestoneId }).from(milestoneAcs).where(eq(milestoneAcs.id, f.milestoneAcId));
      await db.insert(outcomeEvents).values(
        ["carol", "dave", "carol"].map((subject, i) => ({
          memexId: m.memexId,
          outcomeId: ms.o,
          behaviourId: f.milestoneAcId,
          eventId: `old-${i}`,
          eventKey: "retain.step",
          subject,
          occurredAt: new Date(old + 3_600_000),
          receivedAt: new Date(old + 3_600_000 + i),
        })),
      );
    });
    await drainAllOutcomePending();
    const oldDay = utcDay(new Date(old));

    // Fodder for the prunes: one of each just past its window, one just inside.
    await runWithMemexId(m.memexId, async () => {
      await db.insert(outcomeEventIds).values([
        { memexId: m.memexId, eventId: "prune-old", occurredAt: new Date(Date.now() - 92 * DAY) },
        { memexId: m.memexId, eventId: "prune-keep", occurredAt: new Date(Date.now() - 89 * DAY) },
      ]);
      await db.insert(outcomeSubjectDays).values([
        { memexId: m.memexId, behaviourId: f.milestoneAcId, day: utcDay(new Date(todayMs - (OUTCOME_SUBJECT_DAYS_RETENTION_DAYS + 2) * DAY)), subject: "gone" },
        { memexId: m.memexId, behaviourId: f.milestoneAcId, day: utcDay(new Date(todayMs - 150 * DAY)), subject: "kept" },
      ]);
      const hour = (ms: number) => new Date(ms - (ms % 3_600_000));
      await db.insert(outcomeEventRefusals).values([
        { memexId: m.memexId, hour: hour(Date.now() - 91 * DAY), keyPrefix: "mxk_x", reason: "invalid_event", eventKey: "", refusedCount: 1 },
        { memexId: m.memexId, hour: hour(Date.now() - 89 * DAY), keyPrefix: "mxk_x", reason: "invalid_event", eventKey: "", refusedCount: 1 },
      ]);
    });

    const before = await snapshot();
    expect(before.daily.find((d) => String(d.day) === oldDay)).toMatchObject({ distinctSubjects: 2, eventCount: 3 });

    const run = await runJob();
    expect(run.code, run.stdout + run.stderr).toBe(0);
    expect(run.result.status).toBe("ok");
    const oe = run.result.outcomeEvents;
    expect(oe).toMatchObject({ status: "ok", ranAs: "outcome_events_owner", retentionDays: 90 });
    const dropped = oe.dropped.map((d: { name: string }) => d.name.split(".")[1]);
    expect(dropped).toContain(p100);
    expect(dropped).toContain(p91);
    expect(dropped).not.toContain(p90);
    expect(oe.pruned).toMatchObject({ eventIds: expect.any(Number), subjectDays: expect.any(Number), refusals: expect.any(Number) });
    expect(oe.pruned.eventIds).toBeGreaterThanOrEqual(1);
    expect(oe.pruned.subjectDays).toBeGreaterThanOrEqual(1);
    expect(oe.pruned.refusals).toBeGreaterThanOrEqual(1);

    const names = await partitionNames();
    expect(names).not.toContain(p100);
    expect(names).not.toContain(p91);
    expect(names).toContain(p90);
    expect(names).toContain(dayName(todayMs + 60 * DAY));

    // The raw rows are gone; not one stored number moved.
    const rawLeft = await runWithMemexId(m.memexId, () =>
      db.select().from(outcomeEvents).where(and(eq(outcomeEvents.memexId, m.memexId), eq(outcomeEvents.eventKey, "retain.step"))),
    );
    expect(rawLeft.every((r) => r.eventId.startsWith("w"))).toBe(true);
    expect(await snapshot()).toEqual(before);

    // Pruned what was past its window, kept what was inside it.
    await runWithMemexId(m.memexId, async () => {
      const ids = (await db.select().from(outcomeEventIds).where(eq(outcomeEventIds.memexId, m.memexId))).map((r) => r.eventId);
      expect(ids).not.toContain("prune-old");
      expect(ids).toContain("prune-keep");
      const subjects = (await db.select().from(outcomeSubjectDays).where(eq(outcomeSubjectDays.memexId, m.memexId))).map((r) => r.subject);
      expect(subjects).not.toContain("gone");
      expect(subjects).toContain("kept");
      expect((await db.select().from(outcomeEventRefusals).where(eq(outcomeEventRefusals.memexId, m.memexId))).length).toBe(1);
    });

    // No partition, old or new, is open to the runtime role.
    const open = await raw`
      SELECT c.relname FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid
      WHERE i.inhparent = 'public.outcome_events'::regclass AND has_table_privilege('memex_app', c.oid, 'SELECT')
    `;
    expect(open).toHaveLength(0);

    // A second run straight after creates and drops nothing.
    const again = await runJob();
    expect(again.code, again.stdout + again.stderr).toBe(0);
    expect(again.result.outcomeEvents).toMatchObject({ created: [], dropped: [] });
  }, 120_000);
});
