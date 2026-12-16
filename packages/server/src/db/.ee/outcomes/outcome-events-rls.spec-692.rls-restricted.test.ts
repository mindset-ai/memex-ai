// ENTERPRISE EDITION — Memex Enterprise License (see LICENSE_EE.md).
//
// spec-692 t-1 — the Outcome events tables under the RESTRICTED `memex_app` role.
//
// Runs ONLY under vitest.rls.config.ts, where the Drizzle singleton connects as the
// RLS-subject role production uses [per std-36 cl-25]; the owner suite bypasses RLS. Here
// each table's policy must keep a row inside its Memex: written and read only under that
// Memex's tenant context, invisible to another, and refused when written with no context
// or stamped with another Memex. The raw table is partitioned, so this also shows the
// parent's policy governs rows that live in a partition, and that the runtime role cannot
// reach a partition directly. The one cross-Memex read, outcome_events_backlog(), returns
// counts and no event.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { db, runWithMemexId } from "../../connection.js";
import {
  outcomeDailyCounts,
  outcomeEventIds,
  outcomeEventRefusals,
  outcomeEvents,
  outcomeSubjectDays,
  outcomeWindowCounts,
} from "./schema.js";
import {
  cleanupMilestoneFixtures,
  seedMilestoneMemex,
  type MilestoneFixtureMemex,
} from "../../../services/milestones/__test__/fixtures.js";
import { seedMilestoneAcAndSpec, type SignoffFixture } from "../../../services/milestones/__test__/signoff-fixtures.js";

let a: MilestoneFixtureMemex;
let b: MilestoneFixtureMemex;
let fa: SignoffFixture;

const failure = (op: Promise<unknown>) =>
  op.then(
    () => null,
    (e: unknown) => e as { cause?: { message?: string }; message?: string },
  );
const messageOf = (e: { cause?: { message?: string }; message?: string } | null) =>
  String(e?.cause?.message ?? e?.message ?? "");

const hour = new Date(Math.floor(Date.now() / 3_600_000) * 3_600_000);

// Every writer and reader is an async function on purpose: a Drizzle query runs when it is
// awaited, and it must be awaited INSIDE runWithMemexId for the tenant context to apply.

/** One insert per table, each stamped with `memexId` and hung on Memex A's behaviour. */
const writers = (memexId: string): Record<string, () => Promise<unknown>> => ({
  outcome_events: async () =>
    db.insert(outcomeEvents).values({
      memexId,
      outcomeId: randomUUID(),
      behaviourId: fa.milestoneAcId,
      eventId: `evt-${randomUUID()}`,
      eventKey: "account.created",
      subject: "s-rls",
      occurredAt: new Date(),
    }),
  outcome_event_ids: async () => db.insert(outcomeEventIds).values({ memexId, eventId: `evt-${randomUUID()}`, occurredAt: new Date() }),
  outcome_subject_days: async () =>
    db.insert(outcomeSubjectDays).values({ memexId, behaviourId: fa.milestoneAcId, day: "2026-12-10", subject: `s-${randomUUID()}` }),
  outcome_daily_counts: async () =>
    db
      .insert(outcomeDailyCounts)
      .values({ memexId, behaviourId: fa.milestoneAcId, day: "2026-12-10", distinctSubjects: 1, eventCount: 1, lastReceivedAt: new Date() })
      .onConflictDoNothing(),
  outcome_window_counts: async () =>
    db
      .insert(outcomeWindowCounts)
      .values({ memexId, behaviourId: fa.milestoneAcId, windowEndDay: "2026-12-10", windowDays: 30, distinctSubjects: 1 })
      .onConflictDoNothing(),
  outcome_event_refusals: async () =>
    db
      .insert(outcomeEventRefusals)
      .values({ memexId, hour, keyPrefix: "mxk_rls00000", reason: "invalid_event", refusedCount: 1 })
      .onConflictDoNothing(),
});

const readers: Record<string, () => Promise<unknown[]>> = {
  outcome_events: async () => db.select().from(outcomeEvents),
  outcome_event_ids: async () => db.select().from(outcomeEventIds),
  outcome_subject_days: async () => db.select().from(outcomeSubjectDays),
  outcome_daily_counts: async () => db.select().from(outcomeDailyCounts),
  outcome_window_counts: async () => db.select().from(outcomeWindowCounts),
  outcome_event_refusals: async () => db.select().from(outcomeEventRefusals),
};

const TABLES = Object.keys(readers);

beforeAll(async () => {
  a = await seedMilestoneMemex("oerlsa");
  b = await seedMilestoneMemex("oerlsb");
  fa = await seedMilestoneAcAndSpec(a, "oe-rls-a");
  for (const table of TABLES) await runWithMemexId(a.memexId, writers(a.memexId)[table]);
});

afterAll(async () => {
  await runWithMemexId(a.memexId, async () => db.delete(outcomeEvents).where(eq(outcomeEvents.memexId, a.memexId)));
  await cleanupMilestoneFixtures();
});

describe("spec-692: the Outcome events tables under memex_app", () => {
  it("runs as a role that RLS applies to", async () => {
    const [row] = (await db.execute(sql`
      SELECT current_user AS who, NOT (rolsuper OR rolbypassrls) AS subject FROM pg_roles WHERE rolname = current_user
    `)) as unknown as Array<{ who: string; subject: boolean }>;
    expect(row).toEqual({ who: "memex_app", subject: true });
  });

  it.each(TABLES)("%s: a row written under its Memex reads back there and nowhere else", async (table) => {
    const own = await runWithMemexId(a.memexId, readers[table]);
    expect(own.length).toBeGreaterThan(0);
    expect(await runWithMemexId(b.memexId, readers[table])).toEqual([]);
    // With no tenant context the policy yields nothing; on a pooled connection that has
    // carried a context before, Postgres may instead refuse the read outright (the policy
    // casts an empty setting). Either way no row comes back.
    expect(await readers[table]().catch(() => [])).toEqual([]);
  });

  it.each(TABLES)("%s: refuses a row stamped with another Memex than the tenant context", async (table) => {
    const err = await failure(runWithMemexId(a.memexId, writers(b.memexId)[table]));
    expect(messageOf(err)).toMatch(/row-level security/);
  });

  it.each(TABLES)("%s: refuses a write with no tenant context", async (table) => {
    const err = await failure(writers(a.memexId)[table]());
    expect(messageOf(err)).toMatch(/row-level security/);
  });

  it("cannot reach any partition of the raw table directly, in or out of context", async () => {
    const parts = (await db.execute(sql`
      SELECT c.relname AS name,
             has_table_privilege(current_user, c.oid, 'SELECT')
               OR has_table_privilege(current_user, c.oid, 'INSERT')
               OR has_table_privilege(current_user, c.oid, 'UPDATE')
               OR has_table_privilege(current_user, c.oid, 'DELETE') AS reachable
      FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid
      WHERE i.inhparent = 'public.outcome_events'::regclass ORDER BY c.relname
    `)) as unknown as Array<{ name: string; reachable: boolean }>;
    expect(parts.length).toBeGreaterThanOrEqual(30);
    expect(parts.filter((p) => p.reachable).map((p) => p.name)).toEqual([]);
    // And the one holding today's rows refuses a read that names it.
    const today = `outcome_events_${new Date().toISOString().slice(0, 10).replace(/-/g, "")}`;
    expect(parts.map((p) => p.name)).toContain(today);
    const direct = async () => db.execute(sql.raw(`SELECT count(*) FROM public."${today}"`));
    expect(messageOf(await failure(direct()))).toMatch(/permission denied/);
    expect(messageOf(await failure(runWithMemexId(a.memexId, direct)))).toMatch(/permission denied/);
  });

  it("outcome_events_backlog() tells the drain which Memexes have work, with no tenant context", async () => {
    const rows = (await db.execute(sql`
      SELECT memex_id, pending::int AS pending, oldest_received_at FROM outcome_events_backlog(1000)
    `)) as unknown as Array<Record<string, unknown>>;
    const mine = rows.find((r) => r.memex_id === a.memexId);
    expect(mine?.pending).toBe(1);
    expect(Object.keys(mine ?? {}).sort()).toEqual(["memex_id", "oldest_received_at", "pending"]);
    expect(rows.find((r) => r.memex_id === b.memexId)).toBeUndefined();
  });
});
