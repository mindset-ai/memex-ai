// spec-622 t-3 (dec-2 option c) + review fixes C2–C4 — the state of test_events' partitions,
// as the memex-canary reads it. The canary fails when:
//   • the oldest partition is more than a day older than the retention window allows (a
//     missed maintenance run), or starts inside the window (a partition dropped too early);
//   • fewer than 45 days are covered ahead (inserts would soon fail with "no partition of
//     relation found");
//   • the integrity check is not clean (C2), or an orphaned day table exists (C3).
//
// METADATA ONLY. One statement over the catalogue: pg_inherits → pg_class → pg_get_expr of
// each child's bound, the integrity and orphan predicates, the job's table comment, and one
// read of the database clock. No row of the table is read, so no tenant data can reach the
// response, and reading the catalogue needs no ownership — the request-path role serves it
// [per std-36]. The cost grows with the partition count, never with rows [per std-39].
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

import { sql } from "drizzle-orm";
import { db, type Db } from "../db/connection.js";
import { PARTITION_HORIZON_DAYS, TEST_EVENTS_RETENTION_DAYS } from "./test-event-retention.js";

const DAY_MS = 86_400_000;
const MAX_RETENTION_DAYS = 90;
// The writer tag the maintenance job stamps on its run record (contract C4). A comment
// without it is someone else's and is ignored.
const RUN_RECORD_WRITER = "spec-622";

export interface PartitionBounds {
  name: string;
  /** ISO-8601 UTC, inclusive lower bound. */
  from: string;
  /** ISO-8601 UTC, exclusive upper bound. */
  to: string;
}

export interface TestEventsPartitionState {
  /** The window the job last enforced (lastRun), else this server's TEST_EVENTS_RETENTION_DAYS. */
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
  /** Contract C2: nothing but the job's own DDL can act on the table. Findings are `kind:name`. */
  integrity: { clean: boolean; findings: string[] };
  /** Contract C3: unattached day tables owned by the maintenance role. */
  orphans: { count: number; bytes: number };
  /** Contract C4: the job's last run record, from the parent's table comment. */
  lastRun: { at: string; status: "ok" | "failed"; retentionDays: number } | null;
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
  findings: string[];
  orphan_count: number;
  orphan_bytes: number;
  comment: string | null;
}

interface Child {
  name: string;
  pending: boolean;
  fromMs: number;
  toMs: number;
}

/**
 * Read the partition state of `public.test_events` (or, for tests, another partitioned
 * table and maintenance role).
 *
 * The bound text is parsed back to timestamptz BY POSTGRES, so it is correct whatever the
 * session TimeZone renders it as. A DEFAULT partition, or a MINVALUE/MAXVALUE bound, has no
 * literal and is left out — the same rule the maintenance script applies. The integrity
 * predicate is the shared contract's (C2), word for word, so the script and this endpoint
 * cannot disagree about what "clean" means.
 */
export async function readTestEventsPartitionState(
  opts: PartitionStateOptions = {},
): Promise<TestEventsPartitionState> {
  const parent = opts.parent ?? "public.test_events";
  const ownerRole = opts.ownerRole ?? "test_events_owner";
  const conn = opts.conn ?? db;

  const rows = (await conn.execute(sql`
    WITH params AS (
      SELECT ${parent}::regclass AS parent,
             (SELECT r.oid FROM pg_roles r WHERE r.rolname = ${ownerRole}) AS owner
    ),
    children AS (
      SELECT c.oid, c.relname::text AS name, i.inhdetachpending AS pending,
             pg_get_expr(c.relpartbound, c.oid) AS bound
      FROM params
      JOIN pg_inherits i ON i.inhparent = params.parent
      JOIN pg_class c ON c.oid = i.inhrelid
    ),
    rels AS (
      SELECT parent AS oid FROM params UNION ALL SELECT oid FROM children
    ),
    findings AS (
      -- C2.1 user (non-internal) triggers on the parent or any child
      SELECT 'trigger:' || c.relname || '.' || t.tgname AS f
      FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
      WHERE NOT t.tgisinternal AND t.tgrelid IN (SELECT oid FROM rels)
      UNION ALL
      -- C2.2 rules on them (a view's _RETURN is not a rule anyone added)
      SELECT 'rule:' || c.relname || '.' || r.rulename
      FROM pg_rewrite r JOIN pg_class c ON c.oid = r.ev_class
      WHERE r.rulename <> '_RETURN' AND r.ev_class IN (SELECT oid FROM rels)
      UNION ALL
      -- C2.3 functions, procedures, aggregates owned by the maintenance role, anywhere
      SELECT 'function:' || n.nspname || '.' || p.proname
      FROM params JOIN pg_proc p ON p.proowner = params.owner
      JOIN pg_namespace n ON n.oid = p.pronamespace
      UNION ALL
      SELECT 'operator:' || n.nspname || '.' || o.oprname
      FROM params JOIN pg_operator o ON o.oprowner = params.owner
      JOIN pg_namespace n ON n.oid = o.oprnamespace
      UNION ALL
      -- … and types, except the row types of its own relations and their array types
      SELECT 'type:' || n.nspname || '.' || t.typname
      FROM params JOIN pg_type t ON t.typowner = params.owner
      JOIN pg_namespace n ON n.oid = t.typnamespace
      WHERE NOT EXISTS (
              SELECT 1 FROM pg_class rc WHERE rc.oid = t.typrelid AND rc.relowner = params.owner)
        AND NOT EXISTS (
              SELECT 1 FROM pg_type et JOIN pg_class rc ON rc.oid = et.typrelid
              WHERE et.oid = t.typelem AND et.typarray = t.oid AND rc.relowner = params.owner)
      UNION ALL
      -- C2.4 a parent column default that calls a function outside pg_catalog
      SELECT 'default:' || a.attname || '->' || n.nspname || '.' || p.proname
      FROM params
      JOIN pg_attrdef ad ON ad.adrelid = params.parent
      JOIN pg_attribute a ON a.attrelid = ad.adrelid AND a.attnum = ad.adnum
      JOIN pg_depend d ON d.classid = 'pg_attrdef'::regclass AND d.objid = ad.oid
                      AND d.refclassid = 'pg_proc'::regclass
      JOIN pg_proc p ON p.oid = d.refobjid
      JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname <> 'pg_catalog'
    ),
    orphans AS (
      -- C3: a day table the role owns that nothing has attached
      SELECT c.oid
      FROM params
      JOIN pg_class c ON c.relowner = params.owner
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE c.relkind = 'r'
        AND n.nspname IN ('public', 'test_events_partitions')
        AND c.relname ~ '^test_events_[0-9]{8}$'
        AND NOT EXISTS (SELECT 1 FROM pg_inherits i WHERE i.inhrelid = c.oid)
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
      'findings', COALESCE((SELECT json_agg(f ORDER BY f) FROM findings), '[]'::json),
      'orphan_count', (SELECT count(*) FROM orphans),
      'orphan_bytes', (SELECT COALESCE(sum(pg_total_relation_size(oid)), 0)::float8 FROM orphans),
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
  const lastRun = parseRunRecord(state.comment);

  return {
    retentionDays: lastRun?.retentionDays ?? TEST_EVENTS_RETENTION_DAYS,
    horizonDays: PARTITION_HORIZON_DAYS,
    oldest: toBounds(pick(children, (a, b) => a.fromMs < b.fromMs)),
    newest: toBounds(pick(children, (a, b) => a.toMs > b.toMs)),
    daysAhead: contiguousDaysAhead(children.filter((c) => !c.pending), nowMs),
    checkedAt: new Date(nowMs).toISOString(),
    integrity: { clean: state.findings.length === 0, findings: state.findings },
    orphans: { count: Number(state.orphan_count), bytes: Number(state.orphan_bytes) },
    lastRun,
  };
}

/**
 * The job's run record (contract C4), or null for anything that is not exactly one:
 * no comment, a human note, foreign JSON, an out-of-range window, a bad date or status.
 * A comment is writable by the table's owners, so it is parsed as untrusted input.
 */
function parseRunRecord(comment: string | null): TestEventsPartitionState["lastRun"] {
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
  const { retentionDays, lastRunAt, status } = record;
  if (typeof retentionDays !== "number" || !Number.isInteger(retentionDays)) return null;
  if (retentionDays < 1 || retentionDays > MAX_RETENTION_DAYS) return null;
  if (status !== "ok" && status !== "failed") return null;
  const atMs = typeof lastRunAt === "string" ? Date.parse(lastRunAt) : Number.NaN;
  if (!Number.isFinite(atMs)) return null;
  return { at: new Date(atMs).toISOString(), status, retentionDays };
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
