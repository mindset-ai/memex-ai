#!/usr/bin/env node
// Partition maintenance for test_events (spec-520 t-12; hardened by spec-622 t-1 and its
// review fixes). Creates the days ahead, drops the days past the retention window.
//
// WHO RUNS IT (spec-622 dec-1). The PRIMARY runner is a Cloud Run job started daily at
// 01:00 UTC by Cloud Scheduler. deploy.sh step 1c runs the same script as a second,
// non-fatal runner. Both take the same advisory lock (below), so they never overlap.
//
// ⚠ NEVER FROM THE REQUEST PATH. ATTACH / DETACH need ownership of the parent and the
// partition, DROP TABLE needs ownership of the partition, and the request path's role must
// own nothing [per std-36]. Since migration 0180 the tables are owned by the NOLOGIN role
// `test_events_owner`; this script `SET ROLE`s to it before any DDL when its login identity
// may (the job's own identity, or the migration user, which 0180 makes a member), so the
// partitions it creates are owned by that role too. Since 0181 they are created in the
// schema `test_events_partitions` — the only schema the role may create in. Older ones stay
// in `public` and age out; every name here is schema-qualified, and the session's
// search_path is pinned to pg_catalog, so nothing resolves through either schema by accident.
//
// FAILURE DIRECTION. Until 2026-11-12 this ran only at deploy, on the theory that "growing is
// the safe failure". It is not: at ~3 GB/day on a fixed-size disk, a week without a deploy
// filled the memex-prod disk (spec-622, operations spec-39). The script still fails in the
// direction of growth — it never drops a partition that overlaps the window — but a missed
// or failed run is now ALERTED within a day (spec-622 dec-2), and every run writes one
// structured result line (below) saying exactly what it did.
//
// SAFETY, IN THE ORDER IT IS APPLIED
//   1. ONE RUN AT A TIME. A session-level advisory lock on ADVISORY_LOCK_KEY, taken before
//      anything else, on a client of exactly one connection. If another session holds it, the
//      run stands down with exit 0 ONLY when that holder is plainly a live maintenance run —
//      application_name memex-partition-maintenance, connected under 15 minutes ago — and
//      this is not a Cloud Run retry. Anything else (an idle psql, a stuck session, a retry
//      that finds its own previous attempt still connected) exits non-zero as
//      `lock_held_stale`, naming the holder, so it alerts instead of skipping forever.
//   2. THE SESSION IT LOCKED ON IS THE SESSION IT RUNS ON. postgres.js reconnects silently
//      after a dropped connection, and a new connection holds neither the advisory lock nor
//      the SET ROLE. `sql.reserve()` does not help — measured on postgres.js 3.4.9, a reserved
//      connection whose backend is terminated throws an uncaught TypeError and its query never
//      settles. So the client is pinned by hand: max_lifetime 0 (no planned rotation), an
//      onclose hook that marks the session lost, and a check of the flag AND the backend pid
//      immediately before every DDL statement. A lost session stops the run (SessionLost).
//   3. INTEGRITY BEFORE ANY DDL (review C2). The maintenance role is a standing credential
//      that runs DDL on a timer, so before it does anything the script checks nothing has been
//      planted for it to trip over: no user trigger or rule on test_events or any child, no
//      function / procedure / aggregate / operator / type owned by the role (its tables' own
//      row types aside), and no column default on test_events calling a function outside
//      pg_catalog. Any finding → no DDL, `reason: "integrity"`, exit non-zero.
//   4. NOTHING STALLS AN EMISSION INSERT. The AC emitter times out at 5 s and never retries,
//      so a blocked INSERT is a lost emission (spec-520 t-12). Hence:
//        • new days are made as a standalone table and ATTACHed — ATTACH takes SHARE UPDATE
//          EXCLUSIVE on the parent, which an INSERT's ROW EXCLUSIVE does not conflict with.
//          (CREATE TABLE … PARTITION OF takes ACCESS EXCLUSIVE on the parent — measured on
//          pg16 — and an INSERT queues behind it.) The result is catalogue-identical:
//          constraints and NOT NULLs arrive inherited, and ATTACH builds each of the
//          parent's indexes on the empty table;
//        • old days are removed with DETACH PARTITION … CONCURRENTLY (SHARE UPDATE EXCLUSIVE
//          on the parent; it cannot run in a transaction block, and postgres.js `unsafe`
//          outside `begin` autocommits);
//        • the run record is a COMMENT, which takes SHARE UPDATE EXCLUSIVE too (measured);
//        • every DDL statement runs under lock_timeout = LOCK_TIMEOUT (3 s, inside the
//          emitter's 5 s), so the run gives way to a long reader or a migration rather than
//          queueing ahead of it [per std-39]. The script owns this setting — callers (the
//          job, deploy.sh) set none — and re-asserts it on the session immediately before
//          every CREATE/ATTACH, DETACH (CONCURRENTLY and FINALIZE), DROP and COMMENT.
//   5. GIVE WAY, RETRY A LITTLE, THEN STOP. A lock timeout (SQLSTATE 55P03) is retried
//      LOCK_ATTEMPTS times with RETRY_PAUSE_MS between. A partition still blocked after that
//      is left attached and named in the result; the run carries on with the others and
//      exits non-zero at the end, so the job's retry — and failing that, its alert — takes
//      over.
//   6. DROP BY CATALOGUE BOUNDS, AGAINST ONE CLOCK READ, COMPUTED IN SQL. The bound literals
//      are turned into epochs BY POSTGRES, in the same session that rendered them, and the
//      session is pinned to DateStyle 'ISO, MDY' and TimeZone 'UTC' as well (review M-1): a
//      role-level `SET datestyle = 'SQL, DMY'` once meant a JS `new Date(text)` could read 12
//      November as 11 December. A partition is a candidate only when its whole range ended at
//      or before (database now − retention). The window is clamped to 1–90 days, so no value
//      of TEST_EVENTS_RETENTION_DAYS can express "drop everything". There is deliberately no
//      clock override: a knob that moves "now" in production code can drop the wrong days.
//   7. A DAY PARTITION'S NAME MUST MATCH ITS BOUNDS BEFORE IT IS DROPPED. test_events_YYYYMMDD
//      must span exactly that one UTC day; otherwise it is skipped as `bounds_mismatch` and the
//      run exits non-zero — someone made it by hand, and a person should look. Partitions not
//      named for a day (test_events_legacy) need only their whole range past the cutoff.
//   8. NEVER DETACH WHAT YOU CANNOT DROP (review C3). A candidate whose owner this session
//      does not hold is skipped as `not_owner` before any DETACH, and the run exits non-zero.
//      Orphans an interrupted run left — standalone tables named test_events_YYYYMMDD, owned
//      by the role, in public or test_events_partitions, not attached — are dropped first.
//   9. NO DEFAULT PARTITION. One was measured and rejected in spec-520 (rows landing in it
//      make that day's real partition impossible to create), and CONCURRENTLY is refused
//      beside one. If one ever appears, the run fails before any partition DDL and says so.
//
// INTERRUPTED DETACHES. A DETACH … CONCURRENTLY that is cancelled or times out in its
// second phase leaves the partition "detach pending" (pg_inherits.inhdetachpending), and no
// other partition of the table can be detached concurrently until it is finished. So a
// pending partition past the window is completed with DETACH … FINALIZE and dropped. A
// pending partition still INSIDE the window is not ours (this script only detaches aged-out
// days): it is left alone, named in the result, and the run exits non-zero. A pending child
// is never counted as coverage (code review 6); its days are reported as gaps, because
// Postgres refuses a new partition over a pending one's range (42P17, measured).
//
// THE RUN RECORD (review C4). Every run that got the lock and passed the integrity check ends
// by writing, as the maintenance role, COMMENT ON TABLE public.test_events IS
// '{"writer":"spec-622","retentionDays":N,"lastRunAt":"<db now>","status":"ok"|"failed"}'.
// The ops endpoint reads it, so the window the canary checks is the one the job enforced.
//
// RESULT LINE. Exactly one line of JSON on stdout per run, whatever happened — Cloud
// Logging indexes it as jsonPayload. Fields: event, status (ok | skipped | failed), reason
// (integrity | lock_held_stale, when one applies), lock {key, outcome, holder?}, ranAs,
// retentionDays, horizonDays, dbNow, cutoff, integrity {clean, findings}, orphans_dropped[],
// created[], dropped[], skipped[] (each with a reason), oldest and oldestPopulated (partition
// bounds after the run), runRecord, and error when the run failed outright. Every partition
// name is schema-qualified. The "[partitions] …" lines are for people.
//
// IDEMPOTENT. Creating is by real coverage; dropping only touches partitions entirely past
// the window. A second run immediately after a clean one creates and drops nothing.

import postgres from "postgres";

const RETENTION_DAYS = clampInt(process.env.TEST_EVENTS_RETENTION_DAYS, 3, 1, 90);
const HORIZON_DAYS = 60; // keep in step with PARTITION_HORIZON_DAYS in test-event-retention.ts

// The advisory lock every runner takes. A fixed bigint: the eight ASCII bytes "testevts"
// (0x7465737465767473) read as a signed 64-bit integer. Advisory locks are per-database, so
// it only has to be unique within the memex database; the other advisory locks there are
// derived from hashtextextended(...) of a namespaced string. pg_locks shows a bigint key as
// classid = high 32 bits, objid = low 32 bits, objsubid = 1.
const ADVISORY_LOCK_KEY = "8387236824803079283";
const LOCK_CLASSID = (BigInt(ADVISORY_LOCK_KEY) >> 32n).toString();
const LOCK_OBJID = (BigInt(ADVISORY_LOCK_KEY) & 0xffffffffn).toString();
const APPLICATION_NAME = "memex-partition-maintenance";
const HOLDER_FRESH_MINUTES = 15;
const MAINTENANCE_ROLE = "test_events_owner";
const PARENT = "public.test_events";
const PARTITION_SCHEMA = "test_events_partitions";
const LOCK_TIMEOUT = "3s";
const LOCK_ATTEMPTS = 3;
const RETRY_PAUSE_MS = 1_000;
const LOCK_NOT_AVAILABLE = "55P03";
const DAY_MS = 86_400_000;
const DAY_NAME = /^test_events_(\d{4})(\d{2})(\d{2})$/;
const MAX_FINDINGS = 50;

function clampInt(raw, fallback, min, max) {
  if (raw === undefined || raw === "") return fallback;
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n) || n < min) return fallback;
  return Math.min(n, max);
}

const log = (line) => console.log(`[partitions] ${line}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const iso = (ms) => new Date(ms).toISOString();
const quoteIdent = (name) => `"${String(name).replace(/"/g, '""')}"`;
const qualified = (p) => `${quoteIdent(p.schema)}.${quoteIdent(p.name)}`;
const label = (p) => `${p.schema}.${p.name}`;
const dayNameFor = (ms) => `test_events_${iso(ms).slice(0, 10).replace(/-/g, "")}`;
const bounds = (p) => (p ? { name: label(p), from: iso(p.from), to: iso(p.to) } : null);

const result = {
  event: "test_events_partition_maintenance",
  status: "ok",
  lock: { key: ADVISORY_LOCK_KEY, outcome: "not_attempted" },
  ranAs: null,
  retentionDays: RETENTION_DAYS,
  horizonDays: HORIZON_DAYS,
  dbNow: null,
  cutoff: null,
  integrity: null,
  orphans_dropped: [],
  created: [],
  dropped: [],
  skipped: [],
  oldest: null,
  oldestPopulated: null,
  runRecord: "not_written",
};

/**
 * Where to connect. DATABASE_URL as-is, unless CLOUD_SQL_SOCKET names a Cloud SQL socket
 * directory (the Cloud Run job's `--add-cloudsql-instances` mount, e.g.
 * /cloudsql/<project>:<region>:<instance>) — the same variable db/connection.ts honours.
 *
 * postgres.js cannot take a socket from the URL: an empty host fails to parse, and a
 * `?host=` query is sent to the server as a startup parameter. So with a socket set, the
 * URL supplies only user, password, port and database, and the socket directory becomes
 * `host`. Anything ambiguous is refused before a connection is attempted.
 */
function connectionConfig(rawUrl, socketDir) {
  if (!rawUrl) throw new Error("DATABASE_URL is required");
  if (!socketDir) return { url: rawUrl, via: "url" };
  if (!socketDir.startsWith("/")) {
    throw new Error(`CLOUD_SQL_SOCKET must be an absolute socket directory (e.g. /cloudsql/<project>:<region>:<instance>), got "${socketDir}"`);
  }
  let u;
  try {
    u = new URL(rawUrl);
  } catch {
    // `postgresql://user:pass@/memex` — credentials with an empty host — is the natural way
    // to write a socket URL and the one WHATWG URL refuses. Give it a placeholder host; the
    // socket replaces it below.
    try {
      u = new URL(rawUrl.replace(/@\//, "@socket.invalid/"));
    } catch {
      throw new Error("DATABASE_URL is not a valid postgres URL");
    }
  }
  if (u.searchParams.has("host")) {
    throw new Error("DATABASE_URL carries ?host= and CLOUD_SQL_SOCKET is also set — name the socket in one place only");
  }
  const user = decodeURIComponent(u.username);
  const database = decodeURIComponent(u.pathname.replace(/^\//, ""));
  if (!user || !database) {
    throw new Error("with CLOUD_SQL_SOCKET set, DATABASE_URL must still name the user and the database");
  }
  return {
    via: "socket",
    options: {
      host: socketDir,
      port: u.port ? Number(u.port) : 5432,
      user,
      password: decodeURIComponent(u.password),
      database,
    },
  };
}

let sql;
let lockPid = null;
let connectionLost = false;

class SessionLost extends Error {}

const CLIENT_OPTIONS = {
  max: 1,
  // No planned rotation: postgres.js otherwise retires a connection after 30–60 minutes.
  max_lifetime: 0,
  idle_timeout: 0,
  onnotice: () => {},
  onclose: () => {
    connectionLost = true;
  },
  // Startup parameters: the session has them from its first statement, and they outrank any
  // role- or database-level setting (ALTER ROLE … SET datestyle cannot reach a value the
  // client sent at startup). lock_timeout is also re-asserted before every DDL statement.
  connection: {
    application_name: APPLICATION_NAME,
    lock_timeout: LOCK_TIMEOUT,
    search_path: "pg_catalog",
    DateStyle: "ISO, MDY",
    TimeZone: "UTC",
  },
};

const isConnectionError = (err) =>
  connectionLost ||
  err instanceof SessionLost ||
  ["57P01", "57P02", "57P03", "08000", "08003", "08006", "CONNECTION_CLOSED", "CONNECTION_ENDED", "CONNECTION_DESTROYED"].includes(
    err?.code,
  );

const lostError = (err) =>
  err instanceof SessionLost
    ? err
    : new SessionLost(
        `the database connection was lost mid-run (${err?.code ?? "closed"}); the advisory lock and SET ROLE went with it — stopping`,
      );

/**
 * Immediately before every DDL statement: confirm this is still the connection that holds
 * the advisory lock, and set lock_timeout on it. A lost or replaced session throws
 * SessionLost, and the run stops rather than carry on unguarded.
 */
async function primeSession() {
  if (connectionLost) throw lostError(null);
  const [{ pid }] = await sql.unsafe(
    `SELECT pg_catalog.pg_backend_pid() AS pid, pg_catalog.set_config('lock_timeout', '${LOCK_TIMEOUT}', false) AS lock_timeout`,
  );
  if (connectionLost || (lockPid !== null && pid !== lockPid)) {
    throw new SessionLost(
      `the database connection was replaced mid-run (backend ${lockPid} → ${pid}); the advisory lock and SET ROLE went with it — stopping`,
    );
  }
}

/**
 * Every partition of test_events with its REAL range, the run's single clock read and the
 * cutoff verdict — all computed by Postgres. Bound literals are parsed back to timestamptz in
 * the session that rendered them, and epochs come back as float8, so no driver or JS date
 * parsing is involved (review M-1). A DEFAULT partition, or a MINVALUE/MAXVALUE bound, has no
 * literal: its from/to are null.
 */
async function readCatalogue() {
  const rows = await sql`
    WITH clock AS (
      SELECT pg_catalog.now() AS now
    ),
    children AS (
      SELECT n.nspname AS schema, c.relname AS name, c.relowner,
             i.inhdetachpending AS pending,
             pg_catalog.pg_get_expr(c.relpartbound, c.oid) AS bound
      FROM pg_catalog.pg_inherits i
      JOIN pg_catalog.pg_class c ON c.oid = i.inhrelid
      JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      WHERE i.inhparent = ${PARENT}::pg_catalog.regclass
    ),
    parsed AS (
      SELECT children.*,
             pg_catalog.substring(bound, $re$FROM [(]'([^']+)'[)]$re$)::pg_catalog.timestamptz AS lo,
             pg_catalog.substring(bound, $re$ TO [(]'([^']+)'[)]$re$)::pg_catalog.timestamptz AS hi
      FROM children
    )
    SELECT (pg_catalog.date_part('epoch', clock.now) * 1000)::pg_catalog.float8 AS now_ms,
           (pg_catalog.date_part('epoch', clock.now - pg_catalog.make_interval(days => ${RETENTION_DAYS})) * 1000)::pg_catalog.float8 AS cutoff_ms,
           parsed.schema, parsed.name, parsed.pending,
           parsed.bound = 'DEFAULT' AS is_default,
           pg_catalog.pg_has_role(current_user, parsed.relowner, 'USAGE') AS can_drop,
           (pg_catalog.date_part('epoch', parsed.lo) * 1000)::pg_catalog.float8 AS from_ms,
           (pg_catalog.date_part('epoch', parsed.hi) * 1000)::pg_catalog.float8 AS to_ms,
           (parsed.hi <= clock.now - pg_catalog.make_interval(days => ${RETENTION_DAYS})) AS past_cutoff
    FROM clock
    LEFT JOIN parsed ON true
  `;
  const nowMs = Number(rows[0]?.now_ms);
  if (!Number.isFinite(nowMs)) throw new Error("the database clock read returned nothing");
  return {
    nowMs,
    cutoffMs: Number(rows[0].cutoff_ms),
    partitions: rows
      .filter((r) => r.name !== null)
      .map((r) => ({
        schema: r.schema,
        name: r.name,
        pending: r.pending,
        isDefault: r.is_default,
        canDrop: r.can_drop,
        pastCutoff: r.past_cutoff === true,
        from: r.from_ms === null ? null : Number(r.from_ms),
        to: r.to_ms === null ? null : Number(r.to_ms),
      })),
  };
}

/**
 * The integrity predicate (review C2 — the ops endpoint applies the same one). Returns short
 * `kind:name` findings; an empty list means clean.
 */
async function integrityFindings() {
  const rows = await sql`
    WITH owner AS (
      SELECT oid FROM pg_catalog.pg_roles WHERE rolname = ${MAINTENANCE_ROLE}
    ),
    rel AS (
      SELECT ${PARENT}::pg_catalog.regclass::pg_catalog.oid AS oid
      UNION
      SELECT inhrelid FROM pg_catalog.pg_inherits WHERE inhparent = ${PARENT}::pg_catalog.regclass
    )
    SELECT 'trigger:' || t.tgname AS finding
      FROM pg_catalog.pg_trigger t
     WHERE NOT t.tgisinternal AND t.tgrelid IN (SELECT oid FROM rel)
    UNION
    SELECT 'rule:' || r.rulename
      FROM pg_catalog.pg_rewrite r
     WHERE r.ev_class IN (SELECT oid FROM rel) AND r.rulename <> '_RETURN'
    UNION
    SELECT CASE p.prokind WHEN 'p' THEN 'procedure:' WHEN 'a' THEN 'aggregate:' ELSE 'function:' END
           || n.nspname || '.' || p.proname
      FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
     WHERE p.proowner IN (SELECT oid FROM owner)
    UNION
    SELECT 'operator:' || n.nspname || '.' || o.oprname
      FROM pg_catalog.pg_operator o JOIN pg_catalog.pg_namespace n ON n.oid = o.oprnamespace
     WHERE o.oprowner IN (SELECT oid FROM owner)
    UNION
    SELECT 'type:' || n.nspname || '.' || t.typname
      FROM pg_catalog.pg_type t JOIN pg_catalog.pg_namespace n ON n.oid = t.typnamespace
     WHERE t.typowner IN (SELECT oid FROM owner)
       -- the row type of a relation the role owns
       AND NOT (t.typrelid <> 0 AND EXISTS (
             SELECT 1 FROM pg_catalog.pg_class c WHERE c.oid = t.typrelid AND c.relowner = t.typowner))
       -- and that row type's array type
       AND NOT EXISTS (
             SELECT 1 FROM pg_catalog.pg_type e JOIN pg_catalog.pg_class c ON c.oid = e.typrelid
              WHERE e.typarray = t.oid AND c.relowner = t.typowner)
    UNION
    SELECT 'default:' || a.attname || '->' || pn.nspname || '.' || p.proname
      FROM pg_catalog.pg_attrdef ad
      JOIN pg_catalog.pg_attribute a ON a.attrelid = ad.adrelid AND a.attnum = ad.adnum
      JOIN pg_catalog.pg_depend d ON d.classid = 'pg_catalog.pg_attrdef'::pg_catalog.regclass
                                 AND d.objid = ad.oid
                                 AND d.refclassid = 'pg_catalog.pg_proc'::pg_catalog.regclass
      JOIN pg_catalog.pg_proc p ON p.oid = d.refobjid
      JOIN pg_catalog.pg_namespace pn ON pn.oid = p.pronamespace
     WHERE ad.adrelid = ${PARENT}::pg_catalog.regclass AND pn.nspname <> 'pg_catalog'
    ORDER BY 1
  `;
  return rows.map((r) => r.finding);
}

/** Standalone test_events_YYYYMMDD tables the role owns in either schema: orphans (review C3). */
async function readOrphans() {
  return sql`
    SELECT n.nspname AS schema, c.relname AS name
    FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE c.relkind = 'r'
      AND c.relowner = (SELECT oid FROM pg_catalog.pg_roles WHERE rolname = ${MAINTENANCE_ROLE})
      AND n.nspname IN ('public', ${PARTITION_SCHEMA})
      AND c.relname ~ '^test_events_[0-9]{8}$'
      AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_inherits i WHERE i.inhrelid = c.oid)
    ORDER BY n.nspname, c.relname
  `;
}

/** Who holds the maintenance advisory lock (review C6). null when nobody does any more. */
async function readLockHolder() {
  const [row] = await sql`
    SELECT a.pid, a.application_name, a.backend_start, a.state,
           COALESCE(a.backend_start > pg_catalog.now() - pg_catalog.make_interval(mins => ${HOLDER_FRESH_MINUTES}), false) AS fresh
    FROM pg_catalog.pg_locks l
    JOIN pg_catalog.pg_stat_activity a ON a.pid = l.pid
    WHERE l.locktype = 'advisory' AND l.granted
      AND l.database = (SELECT oid FROM pg_catalog.pg_database WHERE datname = pg_catalog.current_database())
      AND l.classid = ${LOCK_CLASSID}::pg_catalog.oid AND l.objid = ${LOCK_OBJID}::pg_catalog.oid AND l.objsubid = 1
    LIMIT 1
  `;
  if (!row) return null;
  return {
    pid: row.pid,
    application_name: row.application_name ?? null,
    backend_start: row.backend_start ? new Date(row.backend_start).toISOString() : null,
    state: row.state ?? null,
    fresh: row.fresh === true,
  };
}

/**
 * Run `fn` until it succeeds, giving way on a lock timeout. Returns {ok, attempts}; any error
 * other than a lock timeout is thrown to the caller.
 */
async function withLockRetry(what, fn) {
  for (let attempt = 1; attempt <= LOCK_ATTEMPTS; attempt++) {
    try {
      await fn();
      return { ok: true, attempts: attempt };
    } catch (err) {
      if (err?.code !== LOCK_NOT_AVAILABLE) throw err;
      log(`${what}: lock not granted within ${LOCK_TIMEOUT} (attempt ${attempt}/${LOCK_ATTEMPTS})`);
      if (attempt < LOCK_ATTEMPTS) await sleep(RETRY_PAUSE_MS);
    }
  }
  return { ok: false, attempts: LOCK_ATTEMPTS };
}

/** Is `p` still attached, and if so is it detach-pending? null when it is no longer attached. */
async function detachState(p) {
  const [row] = await sql`
    SELECT i.inhdetachpending AS pending
    FROM pg_catalog.pg_inherits i
    JOIN pg_catalog.pg_class c ON c.oid = i.inhrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE i.inhparent = ${PARENT}::pg_catalog.regclass AND n.nspname = ${p.schema} AND c.relname = ${p.name}
  `;
  return row ? { pending: row.pending } : null;
}

/** DROP TABLE under the lock retry; returns {ok, attempts}. */
function dropTable(p) {
  return withLockRetry(`drop ${label(p)}`, async () => {
    await primeSession();
    await sql.unsafe(`DROP TABLE IF EXISTS ${qualified(p)}`);
  });
}

/** Detach (concurrently, or by FINALIZE if a prior run left it pending), then drop. */
async function detachAndDrop(p) {
  let finalized = false;
  const detach = await withLockRetry(`detach ${label(p)}`, async () => {
    const state = await detachState(p);
    if (state === null) return; // a timed-out second phase may still have completed
    await primeSession();
    if (state.pending) {
      await sql.unsafe(`ALTER TABLE ${PARENT} DETACH PARTITION ${qualified(p)} FINALIZE`);
      finalized = true;
    } else {
      await sql.unsafe(`ALTER TABLE ${PARENT} DETACH PARTITION ${qualified(p)} CONCURRENTLY`);
    }
  });
  if (!detach.ok) {
    const state = await detachState(p);
    result.skipped.push({ name: label(p), reason: "lock_timeout", attempts: detach.attempts, ...(state?.pending ? { pending: true } : {}) });
    log(`LEFT ${label(p)} attached: still blocked after ${detach.attempts} attempts — the next run retries it`);
    return;
  }

  const drop = await dropTable(p);
  if (!drop.ok) {
    // Detached but not dropped: the next run's orphan pass drops it (review C3).
    result.skipped.push({ name: label(p), reason: "drop_lock_timeout", attempts: drop.attempts, detached: true });
    log(`DETACHED ${label(p)} but could not drop it — the next run's orphan pass will`);
    return;
  }
  result.dropped.push({ name: label(p), from: p.from === null ? null : iso(p.from), to: iso(p.to), ...(finalized ? { finalized: true } : {}) });
  log(`dropped ${label(p)} (ended ${iso(p.to)}, window ${RETENTION_DAYS}d)${finalized ? " — finalised an interrupted detach" : ""}`);
}

/** Make one day's partition: a standalone table in the partition schema, then ATTACH. */
function createPartition(p) {
  return withLockRetry(`create ${label(p)}`, async () => {
    await primeSession();
    await sql.begin(async (tx) => {
      await tx.unsafe(`CREATE TABLE ${qualified(p)} (LIKE ${PARENT} INCLUDING DEFAULTS INCLUDING CONSTRAINTS)`);
      await tx.unsafe(`ALTER TABLE ${PARENT} ATTACH PARTITION ${qualified(p)} FOR VALUES FROM ('${iso(p.from)}') TO ('${iso(p.to)}')`);
    });
  });
}

/**
 * Review M-1: a partition named for a day must span exactly that UTC day. The expected bounds
 * come from the NAME's digits (pure arithmetic), the actual ones from the catalogue (epochs
 * computed by Postgres). null when the name is not a day name.
 */
function dayNameMatchesBounds(p) {
  const m = DAY_NAME.exec(p.name);
  if (!m) return null;
  const start = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  // Date.UTC normalises 20261340 to some other day, so the name must round-trip too.
  return dayNameFor(start) === p.name && p.from === start && p.to === start + DAY_MS;
}

/** Oldest attached partition, and the oldest one holding any row, after the run. */
async function reportOldest() {
  const attached = (await readCatalogue()).partitions
    .filter((p) => !p.pending && p.from !== null)
    .sort((a, b) => a.from - b.from);
  result.oldest = bounds(attached[0]);
  for (const p of attached) {
    const [row] = await sql.unsafe(`SELECT EXISTS (SELECT 1 FROM ${qualified(p)}) AS has`);
    if (row.has) {
      result.oldestPopulated = bounds(p);
      break;
    }
  }
}

/** The run record (review C4): COMMENT ON TABLE public.test_events, as the maintenance role. */
async function writeRunRecord(status) {
  const record = JSON.stringify({ writer: "spec-622", retentionDays: RETENTION_DAYS, lastRunAt: result.dbNow, status });
  const literal = `'${record.replace(/'/g, "''")}'`;
  const written = await withLockRetry("run record", async () => {
    await primeSession();
    await sql.unsafe(`COMMENT ON TABLE ${PARENT} IS ${literal}`);
  });
  if (!written.ok) throw new Error(`the run record could not be written: lock not granted after ${written.attempts} attempts`);
}

/** Step 1: the advisory lock, and — if someone else holds it — whether to stand down quietly. */
async function acquireLock() {
  for (let look = 1; look <= 2; look++) {
    const [{ got, pid }] = await sql.unsafe(
      `SELECT pg_catalog.pg_try_advisory_lock(${ADVISORY_LOCK_KEY}) AS got, pg_catalog.pg_backend_pid() AS pid`,
    );
    if (got) {
      result.lock.outcome = "acquired";
      lockPid = pid;
      return true;
    }
    const holder = await readLockHolder();
    if (holder === null) continue; // released between the two reads: try once more
    const { fresh, ...shown } = holder;
    result.lock.outcome = "held_elsewhere";
    result.lock.holder = shown;
    const attempt = process.env.CLOUD_RUN_TASK_ATTEMPT;
    const isRetry = attempt !== undefined && attempt !== "" && attempt !== "0";
    if (holder.application_name === APPLICATION_NAME && fresh && !isRetry) {
      result.status = "skipped";
      log(`another maintenance run holds the lock (advisory key ${ADVISORY_LOCK_KEY}, pid ${holder.pid}) — skipping; no DDL issued`);
    } else {
      result.status = "failed";
      result.reason = "lock_held_stale";
      const why = isRetry
        ? `this is retry attempt ${attempt}`
        : holder.application_name !== APPLICATION_NAME
          ? `the holder is not a maintenance run (application_name ${JSON.stringify(holder.application_name)})`
          : `the holder connected more than ${HOLDER_FRESH_MINUTES} minutes ago (or its start time is not visible)`;
      log(`the maintenance lock is held by pid ${holder.pid} and ${why} — not skipping quietly; no DDL issued`);
    }
    return false;
  }
  result.status = "failed";
  result.reason = "lock_held_stale";
  log("the maintenance lock was held, but no holder could be found on a second look — no DDL issued");
  return false;
}

/** Step 3: drop orphans an interrupted run left behind. */
async function dropOrphans() {
  for (const o of await readOrphans()) {
    const p = { schema: o.schema, name: o.name };
    const dropped = await dropTable(p);
    if (dropped.ok) {
      result.orphans_dropped.push(label(p));
      log(`dropped orphan ${label(p)} (a standalone table an interrupted run left)`);
    } else {
      result.skipped.push({ name: label(p), reason: "orphan_lock_timeout", attempts: dropped.attempts });
    }
  }
}

/** Step 4: create ahead, by real coverage. Pending children are not coverage (review 6). */
async function createAhead(partitions, todayUtc) {
  const live = partitions.filter((p) => !p.pending && p.from !== null && p.to !== null);
  const pending = partitions.filter((p) => p.pending && p.from !== null && p.to !== null);
  const overlaps = (set, from, to) => set.find((p) => p.from < to && p.to > from);
  for (let i = 0; i <= HORIZON_DAYS; i++) {
    const from = todayUtc + i * DAY_MS;
    const to = from + DAY_MS;
    if (overlaps(live, from, to)) continue;
    const blocker = overlaps(pending, from, to);
    if (blocker) {
      // Postgres refuses a new partition over a detach-pending one's range (42P17), so the
      // day is a reported gap rather than an attempted create.
      result.skipped.push({ name: label(blocker), reason: "detach_pending_overlap", day: iso(from).slice(0, 10) });
      log(`day ${iso(from).slice(0, 10)} is covered only by detach-pending ${label(blocker)} — left as a gap`);
      continue;
    }
    const p = { schema: PARTITION_SCHEMA, name: dayNameFor(from), from, to };
    let made;
    try {
      made = await createPartition(p);
    } catch (err) {
      if (isConnectionError(err)) throw lostError(err);
      // e.g. a table already holds the name. Stop creating, still do the drops, fail the run.
      result.skipped.push({ name: label(p), reason: "error", error: err?.message ?? String(err) });
      log(`could not create ${label(p)}: ${err?.message ?? err} — stopping creation for this run`);
      return;
    }
    if (!made.ok) {
      // Every remaining create would wait on the same parent lock, so stop here; the horizon
      // is 60 days deep and the next run fills the gap.
      result.skipped.push({ name: label(p), reason: "lock_timeout", attempts: made.attempts });
      log(`could not create ${label(p)}: parent lock still blocked after ${made.attempts} attempts — stopping creation for this run`);
      return;
    }
    live.push(p);
    result.created.push(label(p));
  }
}

/** Step 5: drop what is entirely past the window — pending ones first, then oldest first. */
async function dropPastWindow(partitions) {
  // A detach-pending partition is finalised before any other is detached, because Postgres
  // refuses a concurrent detach while one is pending.
  const candidates = partitions
    .filter((p) => p.pastCutoff && p.to !== null)
    .sort((a, b) => Number(b.pending) - Number(a.pending) || a.to - b.to);
  for (const p of candidates) {
    if (!p.canDrop) {
      result.skipped.push({ name: label(p), reason: "not_owner" });
      log(`${label(p)} is past the window but owned by a role this session does not hold — not detaching what it cannot drop`);
      continue;
    }
    if (dayNameMatchesBounds(p) === false) {
      result.skipped.push({ name: label(p), reason: "bounds_mismatch", from: p.from === null ? null : iso(p.from), to: iso(p.to) });
      log(`${label(p)} is named for a day but spans ${p.from === null ? "MINVALUE" : iso(p.from)} → ${iso(p.to)} — not dropping it; a person should look`);
      continue;
    }
    try {
      await detachAndDrop(p);
    } catch (err) {
      if (isConnectionError(err)) throw lostError(err);
      result.skipped.push({ name: label(p), reason: "error", error: err?.message ?? String(err) });
      log(`FAILED to remove ${label(p)}: ${err?.message ?? err}`);
    }
  }
}

async function run() {
  // ── 1. one run at a time ──────────────────────────────────────────────────────────────
  if (!(await acquireLock())) return { recordable: false };

  // Bail out quietly if the table is not partitioned yet — deploy.sh calls this
  // unconditionally, and a deploy of a schema older than 0142 must not fail here.
  const [{ kind } = {}] = await sql`
    SELECT relkind AS kind FROM pg_catalog.pg_class WHERE oid = pg_catalog.to_regclass(${PARENT})
  `;
  if (kind !== "p") {
    log("test_events is not partitioned yet — nothing to do");
    return { recordable: false };
  }

  // ── 2. act as the maintenance role, when this login may ───────────────────────────────
  // CASE, not AND: SQL does not promise left-to-right evaluation, and pg_has_role raises on a
  // role that does not exist (a schema older than 0180). 'SET' (pg16+) asks exactly "may this
  // login SET ROLE to it" — membership granted WITH SET FALSE would pass 'MEMBER' and then
  // fail at the SET ROLE.
  const [{ canSet }] = await sql`
    SELECT CASE
      WHEN EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = ${MAINTENANCE_ROLE})
        THEN pg_catalog.pg_has_role(current_user, ${MAINTENANCE_ROLE}, 'SET')
      ELSE false
    END AS "canSet"
  `;
  if (canSet) await sql.unsafe(`SET ROLE ${MAINTENANCE_ROLE}`);
  await primeSession();
  const [{ who }] = await sql`SELECT current_user AS who`;
  result.ranAs = who;
  if (!canSet) log(`role ${MAINTENANCE_ROLE} is absent or not settable by this login — running as ${who}`);

  // ── 3. integrity, before any DDL (review C2) ──────────────────────────────────────────
  const findings = await integrityFindings();
  result.integrity = { clean: findings.length === 0, findings: findings.slice(0, MAX_FINDINGS) };
  if (findings.length > 0) {
    result.status = "failed";
    result.reason = "integrity";
    log(`integrity check failed (${findings.join(", ")}) — no DDL issued`);
    return { recordable: false };
  }

  // ── 4. one clock read, one catalogue read ─────────────────────────────────────────────
  const { nowMs, cutoffMs, partitions } = await readCatalogue();
  result.dbNow = iso(nowMs);
  result.cutoff = iso(cutoffMs);
  // Midnight UTC of the current day, from the epoch: never from a session-zoned date.
  const d = new Date(nowMs);
  const todayUtc = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());

  const defaults = partitions.filter((p) => p.isDefault);
  if (defaults.length > 0) {
    throw new Error(
      `a DEFAULT partition exists (${defaults.map(label).join(", ")}): test_events must not have one ` +
        "(spec-520 t-12), and DETACH … CONCURRENTLY is refused beside one. No partition DDL was issued; remove it by hand.",
    );
  }

  for (const p of partitions.filter((x) => x.pending && !x.pastCutoff)) {
    result.skipped.push({ name: label(p), reason: "detach_pending_inside_window" });
    log(`${label(p)} is detach-pending but still inside the ${RETENTION_DAYS}d window — not ours; left alone`);
  }

  // ── 5. orphans, then create ahead, then drop past the window ──────────────────────────
  // Orphans first: one could hold the very name a new day needs.
  await dropOrphans();
  await createAhead(partitions, todayUtc);
  await dropPastWindow(partitions);

  await reportOldest();
  if (result.skipped.length > 0) result.status = "failed";
  log(
    `created ${result.created.length} ahead (horizon ${HORIZON_DAYS}d), dropped ${result.dropped.length} past the ` +
      `${RETENTION_DAYS}d window, ${result.orphans_dropped.length} orphan(s), skipped ${result.skipped.length}`,
  );
  return { recordable: true };
}

let recordable = false;
try {
  const where = connectionConfig(process.env.DATABASE_URL, process.env.CLOUD_SQL_SOCKET);
  sql = where.via === "socket" ? postgres({ ...where.options, ...CLIENT_OPTIONS }) : postgres(where.url, CLIENT_OPTIONS);
  if (where.via === "socket") log(`connecting through the Cloud SQL socket in ${where.options.host} (the URL's host, if any, is not used)`);
  ({ recordable } = await run());
} catch (err) {
  console.error("[partitions] FAILED", err);
  result.status = "failed";
  result.error = err?.message ?? String(err);
  // A run that got past the integrity check and then failed (a DEFAULT partition, a
  // catalogue error) still records itself — unless its session is gone.
  recordable = result.integrity?.clean === true && !(err instanceof SessionLost) && !connectionLost;
} finally {
  if (recordable && result.dbNow !== null) {
    try {
      await writeRunRecord(result.status === "failed" ? "failed" : "ok");
      result.runRecord = "written";
    } catch (err) {
      result.status = "failed";
      result.runRecord = "failed";
      result.error = result.error ?? (err?.message ?? String(err));
      log(`could not write the run record: ${err?.message ?? err}`);
    }
  }
  if (result.status === "failed") process.exitCode = 1;
  console.log(JSON.stringify(result));
  if (sql) {
    try {
      if (result.lock.outcome === "acquired" && !connectionLost) {
        await sql.unsafe(`SELECT pg_catalog.pg_advisory_unlock(${ADVISORY_LOCK_KEY})`);
      }
    } catch {
      // The lock is session-scoped: closing the connection below releases it anyway.
    }
    await sql.end({ timeout: 5 });
  }
}
