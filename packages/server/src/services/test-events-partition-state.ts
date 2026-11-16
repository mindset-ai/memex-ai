// spec-622 t-3 (dec-2 option c) + review fixes C2–C4 + review round 2 (R1, R3, R5) — the state
// of test_events' partitions, as the memex-canary reads it. The canary fails when:
//   • the oldest partition is more than a day older than the retention window allows (a
//     missed maintenance run), or starts inside the window (a partition dropped too early);
//   • fewer than 45 days are covered ahead (inserts would soon fail with "no partition of
//     relation found");
//   • the integrity check is not clean, or an orphan exists;
//   • the job's run record is stale or says it failed.
//
// METADATA ONLY. Three catalogue statements: the bounds (pg_inherits → pg_class → pg_get_expr)
// with the job's table comment and one read of the database clock; the integrity facts; the
// orphans. The integrity and orphan predicates are NOT written here: both come from
// scripts/test-events-integrity.mjs, which the maintenance script imports too, so the two
// cannot disagree about what "clean" or "orphan" means (round 2, R1). No row of the table is
// read, so no tenant data can reach the response, and reading the catalogue needs no
// ownership — the request-path role serves it [per std-36]. The cost grows with the partition
// count, never with rows [per std-39].
//
// BOUNDS, NOT NAMES, and not row statistics. Maintenance drops by catalogue bounds
// (scripts/maintain-test-events-partitions.mjs), so the state is read the same way: a
// partition whose name and range disagree (`test_events_legacy`, a restore, a hand-made
// one) is placed by its range. Children may live in `public` (the original partitions) or
// `test_events_partitions` (contract C1); pg_inherits lists both, so neither is special.
//
// DETACH-PENDING CHILDREN (code review 6). A child left "detach pending" by an interrupted
// DETACH … CONCURRENTLY still holds its rows on disk, so it counts toward `oldest` until a run
// finalises it. It no longer receives inserts, so it does NOT count toward `daysAhead`.
//
// RETENTION (R5). The top-level retentionDays is ALWAYS this server's TEST_EVENTS_RETENTION_DAYS;
// the job's own window is reported separately as lastRun.retentionDays, and the canary combines
// the two. A table comment can no longer move the window the canary checks.

import { sql, type SQL } from "drizzle-orm";
import { db, type Db } from "../db/connection.js";
import {
  INTEGRITY_SQL,
  ORPHANS_SQL,
  classifyOrphans,
  evaluateIntegrity,
} from "../../scripts/test-events-integrity.mjs";
import { PARTITION_HORIZON_DAYS, TEST_EVENTS_RETENTION_DAYS } from "./test-event-retention.js";

const DAY_MS = 86_400_000;
const MAX_RETENTION_DAYS = 90;
// The writer tag the maintenance job stamps on its run record (contract C4). A comment
// without it is someone else's and is ignored.
const RUN_RECORD_WRITER = "spec-622";
// A run record dated more than this after the database clock is not believed (R5): a comment
// is writable by the table's owners, and a far-future date would silence the canary.
const FUTURE_SLACK_MS = 5 * 60_000;

export interface PartitionBounds {
  name: string;
  /** ISO-8601 UTC, inclusive lower bound. */
  from: string;
  /** ISO-8601 UTC, exclusive upper bound. */
  to: string;
}

export interface TestEventsPartitionState {
  /** This server's own window, TEST_EVENTS_RETENTION_DAYS — never taken from the run record (R5). */
  retentionDays: number;
  /** How far ahead maintenance creates partitions. */
  horizonDays: number;
  /** The child with the lowest lower bound, detach-pending included; null when there is none. */
  oldest: PartitionBounds | null;
  /** The child with the highest upper bound, or null when there is none. */
  newest: PartitionBounds | null;
  /** Whole UTC days of unbroken coverage from today's UTC midnight (today included), attached children only. */
  daysAhead: number;
  /** The database clock at the moment of the read, ISO-8601 UTC. */
  checkedAt: string;
  /** R1: the shared allow-list in scripts/test-events-integrity.mjs. Findings are `kind:name`. */
  integrity: { clean: boolean; findings: string[] };
  /**
   * R3: every unattached table the maintenance role owns, in any schema. `count` and `bytes`
   * cover all of them; `insideWindow` (day tables still inside the window) and `undatable`
   * (no day in the name) are the ones the job will not drop.
   */
  orphans: { count: number; bytes: number; insideWindow: number; undatable: number };
  /** R5: the job's last run record, from the parent's table comment; null when absent or not believable. */
  lastRun: { at: string; status: "ok" | "failed"; retentionDays: number; firstRunAt: string | null } | null;
}

export interface PartitionStateOptions {
  /** Partitioned parent to read. Production: public.test_events. */
  parent?: string;
  /** The maintenance role whose ownership the integrity and orphan checks inspect. */
  ownerRole?: string;
  conn?: Db;
}

interface CatalogueState {
  now_ms: number;
  children: Array<{ name: string; pending: boolean; from_ms: number | null; to_ms: number | null }>;
  comment: string | null;
}

interface Child {
  name: string;
  pending: boolean;
  fromMs: number;
  toMs: number;
}

/**
 * Bind a positional-parameter query ($1, $2 …) from the shared module into a drizzle SQL
 * value, so the text the script runs through postgres.js runs here unchanged, with real bind
 * parameters rather than interpolated strings.
 */
function bound(text: string, params: unknown[]): SQL {
  const parts = text.split(/\$(\d+)/);
  const chunks: SQL[] = [];
  for (let i = 0; i < parts.length; i++) {
    if (i % 2 === 0) {
      if (parts[i]) chunks.push(sql.raw(parts[i]));
    } else {
      chunks.push(sql`${params[Number(parts[i]) - 1]}`);
    }
  }
  return sql.join(chunks, sql.raw(""));
}

/**
 * Read the partition state of `public.test_events` (or, for tests, another partitioned
 * table and maintenance role).
 *
 * The bound text is parsed back to timestamptz BY POSTGRES, so it is correct whatever the
 * session TimeZone renders it as. A DEFAULT partition, or a MINVALUE/MAXVALUE bound, has no
 * literal and is left out — the same rule the maintenance script applies.
 */
export async function readTestEventsPartitionState(
  opts: PartitionStateOptions = {},
): Promise<TestEventsPartitionState> {
  const parent = opts.parent ?? "public.test_events";
  const ownerRole = opts.ownerRole ?? "test_events_owner";
  const conn = opts.conn ?? db;

  const rows = (await conn.execute(sql`
    WITH params AS (
      SELECT ${parent}::regclass AS parent
    ),
    children AS (
      SELECT c.oid, c.relname::text AS name, i.inhdetachpending AS pending,
             pg_get_expr(c.relpartbound, c.oid) AS bound
      FROM params
      JOIN pg_inherits i ON i.inhparent = params.parent
      JOIN pg_class c ON c.oid = i.inhrelid
    )
    SELECT json_build_object(
      'now_ms', (extract(epoch FROM now()) * 1000)::float8,
      'children', COALESCE((
        SELECT json_agg(json_build_object(
          'name', name,
          'pending', pending,
          'from_ms', (extract(epoch FROM substring(bound FROM $re$FROM [(]'([^']+)'[)]$re$)::timestamptz) * 1000)::float8,
          'to_ms', (extract(epoch FROM substring(bound FROM $re$ TO [(]'([^']+)'[)]$re$)::timestamptz) * 1000)::float8
        )) FROM children), '[]'::json),
      'comment', (SELECT obj_description(parent, 'pg_class') FROM params)
    )::text AS state
  `)) as unknown as Array<{ state: string }>;

  const state = JSON.parse(rows[0]?.state ?? "null") as CatalogueState | null;
  const nowMs = Number(state?.now_ms);
  if (!state || !Number.isFinite(nowMs)) {
    throw new Error("test_events partition state: the catalogue read returned nothing");
  }
  const children: Child[] = state.children
    .filter((c) => Number.isFinite(c.from_ms) && Number.isFinite(c.to_ms))
    .map((c) => ({ name: c.name, pending: c.pending === true, fromMs: Number(c.from_ms), toMs: Number(c.to_ms) }));

  const integrityRows = (await conn.execute(bound(INTEGRITY_SQL, [ownerRole, parent]))) as unknown as Array<{
    facts: string;
  }>;
  const orphanRows = (await conn.execute(bound(ORPHANS_SQL, [ownerRole, parent]))) as unknown as Array<{
    schema: string;
    name: string;
    bytes: number;
  }>;
  const orphanClasses = classifyOrphans(orphanRows, nowMs - TEST_EVENTS_RETENTION_DAYS * DAY_MS);

  return {
    retentionDays: TEST_EVENTS_RETENTION_DAYS,
    horizonDays: PARTITION_HORIZON_DAYS,
    oldest: toBounds(pick(children, (a, b) => a.fromMs < b.fromMs)),
    newest: toBounds(pick(children, (a, b) => a.toMs > b.toMs)),
    daysAhead: contiguousDaysAhead(children.filter((c) => !c.pending), nowMs),
    checkedAt: new Date(nowMs).toISOString(),
    integrity: evaluateIntegrity(integrityRows[0]?.facts),
    orphans: {
      count: orphanRows.length,
      bytes: orphanRows.reduce((sum, r) => sum + Number(r.bytes), 0),
      insideWindow: orphanClasses.insideWindow.length,
      undatable: orphanClasses.undatable.length,
    },
    lastRun: parseRunRecord(state.comment, nowMs),
  };
}

/**
 * The job's run record (C4, R5), or null for anything that is not exactly one: no comment, a
 * human note, foreign JSON, an out-of-range window, a bad date or status, or a lastRunAt or
 * firstRunAt more than five minutes after the database clock. A comment is writable by the
 * table's owners, so it is parsed as untrusted input. firstRunAt may be absent (a record from
 * before R5): it is then null.
 */
function parseRunRecord(comment: string | null, nowMs: number): TestEventsPartitionState["lastRun"] {
  if (typeof comment !== "string" || comment.length === 0) return null;
  let value: unknown;
  try {
    value = JSON.parse(comment);
  } catch {
    return null;
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (record.writer !== RUN_RECORD_WRITER) return null;
  const { retentionDays, lastRunAt, firstRunAt, status } = record;
  if (typeof retentionDays !== "number" || !Number.isInteger(retentionDays)) return null;
  if (retentionDays < 1 || retentionDays > MAX_RETENTION_DAYS) return null;
  if (status !== "ok" && status !== "failed") return null;
  const atMs = typeof lastRunAt === "string" ? Date.parse(lastRunAt) : Number.NaN;
  if (!Number.isFinite(atMs) || atMs > nowMs + FUTURE_SLACK_MS) return null;
  let firstMs: number | null = null;
  if (firstRunAt !== undefined) {
    firstMs = typeof firstRunAt === "string" ? Date.parse(firstRunAt) : Number.NaN;
    if (!Number.isFinite(firstMs) || firstMs > nowMs + FUTURE_SLACK_MS) return null;
  }
  return {
    at: new Date(atMs).toISOString(),
    status,
    retentionDays,
    firstRunAt: firstMs === null ? null : new Date(firstMs).toISOString(),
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
