// spec-622 t-3 (dec-2 option c) — the state of test_events' partitions, as the memex-canary
// reads it. The canary fails when the oldest partition is more than a day older than the
// retention window allows (a missed maintenance run) or when fewer than 45 days are
// covered ahead (inserts would soon fail with "no partition of relation found").
//
// METADATA ONLY. One bulk catalogue query: pg_inherits → pg_class → pg_get_expr of each
// child's bound, plus one read of the database clock in the same statement. No row of the
// table is read, so no tenant data can reach the response, and reading the catalogue needs
// no ownership — the request-path role serves it [per std-36]. The cost does not grow with
// the table's rows, only with its partition count (~65 at a 60-day horizon) [per std-39].
//
// BOUNDS, NOT NAMES, and not row statistics. Maintenance drops by catalogue bounds
// (scripts/maintain-test-events-partitions.mjs), so the state is read the same way: a
// partition whose name and range disagree (`test_events_legacy`, a restore, a hand-made
// one) is placed by its range. Row counts would need statistics that can be stale.
//
// WHICH CHILDREN. Every child pg_inherits lists, including one left "detach pending" by an
// interrupted DETACH … CONCURRENTLY: it still holds its rows on disk, which is what the
// canary is guarding, so it must count toward `oldest` until a run finalises it.

import { sql } from "drizzle-orm";
import { db, type Db } from "../db/connection.js";
import { PARTITION_HORIZON_DAYS, TEST_EVENTS_RETENTION_DAYS } from "./test-event-retention.js";

const DAY_MS = 86_400_000;

export interface PartitionBounds {
  name: string;
  /** ISO-8601 UTC, inclusive lower bound. */
  from: string;
  /** ISO-8601 UTC, exclusive upper bound. */
  to: string;
}

export interface TestEventsPartitionState {
  /** The window the maintenance job enforces (TEST_EVENTS_RETENTION_DAYS, clamped 1–90). */
  retentionDays: number;
  /** How far ahead maintenance creates partitions. */
  horizonDays: number;
  /** The child with the lowest lower bound, or null when there is none. */
  oldest: PartitionBounds | null;
  /** The child with the highest upper bound, or null when there is none. */
  newest: PartitionBounds | null;
  /** Whole UTC days of unbroken coverage from today's UTC midnight forward (today included). */
  daysAhead: number;
  /** The database clock at the moment of the read, ISO-8601 UTC. */
  checkedAt: string;
}

interface CatalogueRow {
  now_ms: number;
  name: string | null;
  from_ms: number | null;
  to_ms: number | null;
}

interface Child {
  name: string;
  fromMs: number;
  toMs: number;
}

/**
 * Read the partition state of `test_events` (or, for tests, another partitioned table).
 *
 * The bound text is parsed back to timestamptz BY POSTGRES, so it is correct whatever the
 * session TimeZone renders it as; epochs come back as float8 so no driver date parsing is
 * involved. A DEFAULT partition, or a MINVALUE/MAXVALUE bound, has no literal and is left
 * out — the same rule the maintenance script applies.
 */
export async function readTestEventsPartitionState(
  parent = "test_events",
  conn: Db = db,
): Promise<TestEventsPartitionState> {
  const rows = (await conn.execute(sql`
    WITH clock AS (
      SELECT (extract(epoch FROM now()) * 1000)::float8 AS now_ms
    ),
    children AS (
      SELECT c.relname::text AS name, pg_get_expr(c.relpartbound, c.oid) AS bound
      FROM pg_inherits i
      JOIN pg_class c ON c.oid = i.inhrelid
      WHERE i.inhparent = ${parent}::regclass
    )
    SELECT clock.now_ms,
           children.name,
           (extract(epoch FROM substring(children.bound FROM $re$FROM [(]'([^']+)'[)]$re$)::timestamptz) * 1000)::float8 AS from_ms,
           (extract(epoch FROM substring(children.bound FROM $re$ TO [(]'([^']+)'[)]$re$)::timestamptz) * 1000)::float8 AS to_ms
    FROM clock
    LEFT JOIN children ON true
  `)) as unknown as CatalogueRow[];

  const nowMs = Number(rows[0]?.now_ms);
  if (!Number.isFinite(nowMs)) {
    throw new Error("test_events partition state: the database clock read returned nothing");
  }
  const children: Child[] = rows
    .filter((r) => r.name !== null && Number.isFinite(r.from_ms) && Number.isFinite(r.to_ms))
    .map((r) => ({ name: r.name as string, fromMs: Number(r.from_ms), toMs: Number(r.to_ms) }));

  return {
    retentionDays: TEST_EVENTS_RETENTION_DAYS,
    horizonDays: PARTITION_HORIZON_DAYS,
    oldest: toBounds(pick(children, (a, b) => a.fromMs < b.fromMs)),
    newest: toBounds(pick(children, (a, b) => a.toMs > b.toMs)),
    daysAhead: contiguousDaysAhead(children, nowMs),
    checkedAt: new Date(nowMs).toISOString(),
  };
}

function pick(children: Child[], better: (a: Child, b: Child) => boolean): Child | null {
  let best: Child | null = null;
  for (const c of children) if (best === null || better(c, best)) best = c;
  return best;
}

function toBounds(child: Child | null): PartitionBounds | null {
  if (!child) return null;
  return { name: child.name, from: new Date(child.fromMs).toISOString(), to: new Date(child.toMs).toISOString() };
}

/** Walk forward from today's UTC midnight through whichever child covers the cursor. */
function contiguousDaysAhead(children: Child[], nowMs: number): number {
  const now = new Date(nowMs);
  const todayUtc = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  let cursor = todayUtc;
  for (;;) {
    let reach = cursor;
    for (const c of children) if (c.fromMs <= cursor && c.toMs > reach) reach = c.toMs;
    if (reach === cursor) break; // nothing covers the cursor: the run of coverage ends here
    cursor = reach;
  }
  return Math.floor((cursor - todayUtc) / DAY_MS);
}
