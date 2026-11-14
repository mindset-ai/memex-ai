#!/usr/bin/env node
// Partition maintenance for test_events (spec-520 t-12; hardened by spec-622 t-1). Creates
// the days ahead, drops the days past the retention window.
//
// WHO RUNS IT (spec-622 dec-1). The PRIMARY runner is a Cloud Run job started daily at
// 01:00 UTC by Cloud Scheduler. deploy.sh step 1c runs the same script as a second,
// non-fatal runner. Both take the same advisory lock (below), so they never overlap.
//
// ⚠ NEVER FROM THE REQUEST PATH. CREATE … PARTITION OF / ATTACH / DETACH need ownership of
// the parent, DROP TABLE needs ownership of the partition, and the request path's role must
// own nothing [per std-36]. Since migration 0180 the tables are owned by the NOLOGIN role
// `test_events_owner`; this script `SET ROLE`s to it before any DDL when its login identity
// may (the job's own identity, or the migration user, which 0180 makes a member), so the
// partitions it creates are owned by that role too. It is deliberately not the in-process
// setInterval shape used by activity-log-sweep, which runs inside the API server as the
// runtime role.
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
//      anything else. If another run (the schedule, or a deploy's step 1c) holds it, this
//      run logs that, writes its result line and exits 0 having issued no DDL. The client
//      is `max: 1`, so the lock and all the DDL share one connection, and the lock is
//      released when that connection closes even if the process dies.
//   2. NOTHING STALLS AN EMISSION INSERT. The AC emitter times out at 5 s and never retries,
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
//        • every DDL statement runs under lock_timeout = LOCK_TIMEOUT (3 s, inside the
//          emitter's 5 s), so the run gives way to a long reader or a migration rather than
//          queueing ahead of it [per std-39]. The script owns this setting — callers (the
//          job, deploy.sh) set none — and re-asserts it on the session immediately before
//          every CREATE/ATTACH, DETACH (CONCURRENTLY and FINALIZE) and DROP.
//   3. GIVE WAY, RETRY A LITTLE, THEN STOP. A lock timeout (SQLSTATE 55P03) is retried
//      LOCK_ATTEMPTS times with RETRY_PAUSE_MS between. A partition still blocked after that
//      is left attached and named in the result; the run carries on with the others and
//      exits non-zero at the end, so the job's retry — and failing that, its alert — takes
//      over.
//   4. DROP BY CATALOGUE BOUNDS, AGAINST ONE CLOCK READ. A partition is dropped only when its
//      whole range, read from pg_class.relpartbound and never from its name, ended at or
//      before (database now − retention). The window is clamped to 1–90 days, so no value of
//      TEST_EVENTS_RETENTION_DAYS can express "drop everything". There is deliberately no
//      clock override: a knob that moves "now" in production code can drop the wrong days.
//   5. NO DEFAULT PARTITION. One was measured and rejected in spec-520 (rows landing in it
//      make that day's real partition impossible to create), and CONCURRENTLY is refused
//      beside one. If one ever appears, the run fails before any DDL and says so.
//
// INTERRUPTED DETACHES. A DETACH … CONCURRENTLY that is cancelled or times out in its
// second phase leaves the partition "detach pending" (pg_inherits.inhdetachpending), and no
// other partition of the table can be detached concurrently until it is finished. So a
// pending partition past the window is completed with DETACH … FINALIZE and dropped. A
// pending partition still INSIDE the window is not ours (this script only detaches aged-out
// days): it is left alone, named in the result, and the run exits non-zero.
//
// RESULT LINE. Exactly one line of JSON on stdout per run, whatever happened — Cloud
// Logging indexes it as jsonPayload. Fields: event, status (ok | skipped | failed), lock
// {key, outcome}, ranAs, retentionDays, horizonDays, dbNow, cutoff, created[], dropped[],
// skipped[] (each with a reason), oldest and oldestPopulated (partition bounds after the
// run), and error when the run failed outright. The "[partitions] …" lines are for people.
//
// IDEMPOTENT. Creating is by real coverage; dropping only touches partitions entirely past
// the window. A second run immediately after a clean one creates and drops nothing.

import postgres from "postgres";

const RETENTION_DAYS = clampInt(process.env.TEST_EVENTS_RETENTION_DAYS, 3, 1, 90);
const HORIZON_DAYS = 60; // keep in step with PARTITION_HORIZON_DAYS in test-event-retention.ts

// The advisory lock every runner takes. A fixed bigint: the eight ASCII bytes "testevts"
// (0x7465737465767473) read as a signed 64-bit integer. Advisory locks are per-database, so
// it only has to be unique within the memex database; the other advisory locks there are
// derived from hashtextextended(...) of a namespaced string.
const ADVISORY_LOCK_KEY = "8387236824803079283";
const MAINTENANCE_ROLE = "test_events_owner";
const LOCK_TIMEOUT = "3s";
const LOCK_ATTEMPTS = 3;
const RETRY_PAUSE_MS = 1_000;
const LOCK_NOT_AVAILABLE = "55P03";
const DAY_MS = 86_400_000;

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
const nameFor = (ms) => `test_events_${iso(ms).slice(0, 10).replace(/-/g, "")}`;
const bounds = (p) => (p ? { name: p.name, from: iso(p.from), to: iso(p.to) } : null);

const result = {
  event: "test_events_partition_maintenance",
  status: "ok",
  lock: { key: ADVISORY_LOCK_KEY, outcome: "not_attempted" },
  ranAs: null,
  retentionDays: RETENTION_DAYS,
  horizonDays: HORIZON_DAYS,
  dbNow: null,
  cutoff: null,
  created: [],
  dropped: [],
  skipped: [],
  oldest: null,
  oldestPopulated: null,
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

const CLIENT_OPTIONS = {
  max: 1,
  onnotice: () => {},
  connection: {
    // Named so an operator (and the spec-622 tests) can find this session in pg_stat_activity.
    application_name: "memex-partition-maintenance",
    // A startup parameter, so the session has it from its first statement. Every DDL path
    // also re-asserts it immediately before running (primeSession), so nothing relies on
    // this alone.
    lock_timeout: LOCK_TIMEOUT,
  },
};

let sql;
let lockPid = null;

class SessionLost extends Error {}

/**
 * Immediately before every DDL statement (every CREATE/ATTACH, every DETACH — CONCURRENTLY
 * and FINALIZE alike — and every DROP): set lock_timeout on the session, and confirm this is
 * still the connection that holds the advisory lock. postgres.js reconnects transparently
 * after a dropped connection; a new connection would hold neither the lock nor the SET ROLE,
 * so the run stops rather than carry on unguarded.
 */
async function primeSession() {
  const [{ pid }] = await sql.unsafe(
    `SELECT pg_backend_pid() AS pid, set_config('lock_timeout', '${LOCK_TIMEOUT}', false) AS lock_timeout`,
  );
  if (lockPid !== null && pid !== lockPid) {
    throw new SessionLost(
      `the database connection was replaced mid-run (backend ${lockPid} → ${pid}); the advisory lock and SET ROLE went with it — stopping`,
    );
  }
}

/** Every partition of test_events with its REAL range and detach state, from the catalogue. */
async function readPartitions() {
  const rows = await sql`
    SELECT c.relname AS name, pg_get_expr(c.relpartbound, c.oid) AS bound,
           i.inhdetachpending AS pending
    FROM pg_class c
    JOIN pg_inherits i ON i.inhrelid = c.oid
    WHERE i.inhparent = 'test_events'::regclass
  `;
  return rows.map((row) => {
    const m = /FROM \('([^']+)'\) TO \('([^']+)'\)/.exec(row.bound ?? "");
    return {
      name: row.name,
      pending: row.pending,
      isDefault: row.bound === "DEFAULT",
      from: m ? new Date(m[1]).getTime() : null,
      to: m ? new Date(m[2]).getTime() : null,
    };
  });
}

/**
 * Run `fn` until it succeeds, giving way on a lock timeout. Returns {ok, attempts}; any error
 * other than a lock timeout is thrown to the caller.
 */
async function withLockRetry(label, fn) {
  for (let attempt = 1; attempt <= LOCK_ATTEMPTS; attempt++) {
    try {
      await fn();
      return { ok: true, attempts: attempt };
    } catch (err) {
      if (err?.code !== LOCK_NOT_AVAILABLE) throw err;
      log(`${label}: lock not granted within ${LOCK_TIMEOUT} (attempt ${attempt}/${LOCK_ATTEMPTS})`);
      if (attempt < LOCK_ATTEMPTS) await sleep(RETRY_PAUSE_MS);
    }
  }
  return { ok: false, attempts: LOCK_ATTEMPTS };
}

/** Is `name` still attached, and if so is it detach-pending? null when it is no longer attached. */
async function detachState(name) {
  const [row] = await sql`
    SELECT i.inhdetachpending AS pending
    FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid
    WHERE i.inhparent = 'test_events'::regclass AND c.relname = ${name}
  `;
  return row ? { pending: row.pending } : null;
}

/** Detach (concurrently, or by FINALIZE if a prior run left it pending), then drop. */
async function detachAndDrop(p) {
  let finalized = false;
  const detach = await withLockRetry(`detach ${p.name}`, async () => {
    const state = await detachState(p.name);
    if (state === null) return; // a timed-out second phase may still have completed
    await primeSession();
    if (state.pending) {
      await sql.unsafe(`ALTER TABLE test_events DETACH PARTITION ${quoteIdent(p.name)} FINALIZE`);
      finalized = true;
    } else {
      await sql.unsafe(`ALTER TABLE test_events DETACH PARTITION ${quoteIdent(p.name)} CONCURRENTLY`);
    }
  });
  if (!detach.ok) {
    const state = await detachState(p.name);
    result.skipped.push({ name: p.name, reason: "lock_timeout", attempts: detach.attempts, ...(state?.pending ? { pending: true } : {}) });
    log(`LEFT ${p.name} attached: still blocked after ${detach.attempts} attempts — the next run retries it`);
    return;
  }

  const drop = await withLockRetry(`drop ${p.name}`, async () => {
    await primeSession();
    await sql.unsafe(`DROP TABLE IF EXISTS ${quoteIdent(p.name)}`);
  });
  if (!drop.ok) {
    // Detached but not dropped: the next run will not see it (it is no longer a partition), so
    // say so loudly — it is disk the job no longer accounts for.
    result.skipped.push({ name: p.name, reason: "drop_lock_timeout", attempts: drop.attempts, detached: true });
    log(`DETACHED ${p.name} but could not drop it — it is now a standalone table; drop it by hand`);
    return;
  }
  result.dropped.push({ name: p.name, from: iso(p.from), to: iso(p.to), ...(finalized ? { finalized: true } : {}) });
  log(`dropped ${p.name} (ended ${iso(p.to)}, window ${RETENTION_DAYS}d)${finalized ? " — finalised an interrupted detach" : ""}`);
}

/** Make one day's partition: a standalone table, then ATTACH, in one transaction. */
async function createPartition(name, from, to) {
  return withLockRetry(`create ${name}`, async () => {
    await primeSession();
    await sql.begin(async (tx) => {
      await tx.unsafe(`CREATE TABLE ${quoteIdent(name)} (LIKE test_events INCLUDING DEFAULTS INCLUDING CONSTRAINTS)`);
      await tx.unsafe(
        `ALTER TABLE test_events ATTACH PARTITION ${quoteIdent(name)} FOR VALUES FROM ('${iso(from)}') TO ('${iso(to)}')`,
      );
    });
  });
}

/** Oldest attached partition, and the oldest one holding any row, after the run. */
async function reportOldest() {
  const attached = (await readPartitions())
    .filter((p) => !p.pending && p.from !== null)
    .sort((a, b) => a.from - b.from);
  result.oldest = bounds(attached[0]);
  for (const p of attached) {
    const [row] = await sql.unsafe(`SELECT EXISTS (SELECT 1 FROM ${quoteIdent(p.name)}) AS has`);
    if (row.has) {
      result.oldestPopulated = bounds(p);
      break;
    }
  }
}

async function run() {
  // ── 1. one run at a time ──────────────────────────────────────────────────────────────
  const [{ got, pid }] = await sql.unsafe(`SELECT pg_try_advisory_lock(${ADVISORY_LOCK_KEY}) AS got, pg_backend_pid() AS pid`);
  if (!got) {
    result.lock.outcome = "held_elsewhere";
    result.status = "skipped";
    log(`another maintenance run holds the lock (advisory key ${ADVISORY_LOCK_KEY}) — skipping; no DDL issued`);
    return;
  }
  result.lock.outcome = "acquired";
  lockPid = pid;

  // Bail out quietly if the table is not partitioned yet — deploy.sh calls this
  // unconditionally, and a deploy of a schema older than 0142 must not fail here.
  const [{ kind } = {}] = await sql`SELECT relkind AS kind FROM pg_class WHERE relname = 'test_events'`;
  if (kind !== "p") {
    log("test_events is not partitioned yet — nothing to do");
    return;
  }

  // ── 2. act as the maintenance role, when this login may ───────────────────────────────
  // CASE, not AND: SQL does not promise left-to-right evaluation, and pg_has_role raises on a
  // role that does not exist (a schema older than 0180). 'SET' (pg16+) asks exactly "may this
  // login SET ROLE to it" — membership granted WITH SET FALSE would pass 'MEMBER' and then
  // fail at the SET ROLE.
  const [{ canSet }] = await sql`
    SELECT CASE
      WHEN EXISTS (SELECT 1 FROM pg_roles WHERE rolname = ${MAINTENANCE_ROLE})
        THEN pg_has_role(current_user, ${MAINTENANCE_ROLE}, 'SET')
      ELSE false
    END AS "canSet"
  `;
  if (canSet) await sql.unsafe(`SET ROLE ${MAINTENANCE_ROLE}`);
  await primeSession();
  const [{ who }] = await sql`SELECT current_user AS who`;
  result.ranAs = who;
  if (!canSet) log(`role ${MAINTENANCE_ROLE} is absent or not settable by this login — running as ${who}`);

  // ── 3. one clock read, one catalogue read ─────────────────────────────────────────────
  // The day list and the cutoff are computed in JS from ONE reading of the database clock.
  // Deriving them in SQL meant parameterising intervals inside a tagged template, which
  // postgres.js cannot type. One read also means every decision shares a single instant — a
  // loop that re-read now() could straddle midnight and create or drop the wrong day.
  const [{ now: dbNow }] = await sql`SELECT now() AS now`;
  const nowMs = new Date(dbNow).getTime();
  const cutoffMs = nowMs - RETENTION_DAYS * DAY_MS;
  result.dbNow = iso(nowMs);
  result.cutoff = iso(cutoffMs);
  // Midnight UTC of the current day, so bounds never depend on the session timezone — a
  // `date` bound is resolved in the SESSION's zone, which silently shifts every boundary on
  // a non-UTC server. 0142 hit exactly that.
  const d = new Date(nowMs);
  const todayUtc = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());

  // ⚠ COVERAGE, NOT NAMES. The first version skipped a day when a table of that NAME existed
  // — which let it try to create test_events_20260830 while `test_events_legacy` already
  // covered that day, and Postgres refused with "would overlap". Every decision below reads
  // each partition's REAL range from the catalogue.
  const partitions = await readPartitions();

  const defaults = partitions.filter((p) => p.isDefault);
  if (defaults.length > 0) {
    throw new Error(
      `a DEFAULT partition exists (${defaults.map((p) => p.name).join(", ")}): test_events must not have one ` +
        "(spec-520 t-12), and DETACH … CONCURRENTLY is refused beside one. No DDL was issued; remove it by hand.",
    );
  }

  // ── 4. finish what an interrupted run left detach-pending ─────────────────────────────
  // First, because no other partition can be detached concurrently while one is pending.
  for (const p of partitions.filter((x) => x.pending)) {
    if (p.to !== null && p.to <= cutoffMs) continue; // finalised and dropped in step 6
    result.skipped.push({ name: p.name, reason: "detach_pending_inside_window" });
    log(`${p.name} is detach-pending but still inside the ${RETENTION_DAYS}d window — not ours; left alone`);
  }

  // ── 5. create ahead, by real coverage ─────────────────────────────────────────────────
  const covered = (from, to) => partitions.some((p) => p.from !== null && p.to !== null && p.from < to && p.to > from);
  for (let i = 0; i <= HORIZON_DAYS; i++) {
    const from = todayUtc + i * DAY_MS;
    const to = from + DAY_MS;
    if (covered(from, to)) continue;
    const name = nameFor(from);
    let made;
    try {
      made = await createPartition(name, from, to);
    } catch (err) {
      if (err instanceof SessionLost) throw err;
      // e.g. a standalone table already holds the name (a hand-made one, or one an earlier
      // run detached but could not drop). Stop creating, still do the drops, fail the run.
      result.skipped.push({ name, reason: "error", error: err?.message ?? String(err) });
      log(`could not create ${name}: ${err?.message ?? err} — stopping creation for this run`);
      break;
    }
    if (!made.ok) {
      // Every remaining create would wait on the same parent lock, so stop here; the horizon
      // is 60 days deep and the next run fills the gap.
      result.skipped.push({ name, reason: "lock_timeout", attempts: made.attempts });
      log(`could not create ${name}: parent lock still blocked after ${made.attempts} attempts — stopping creation for this run`);
      break;
    }
    partitions.push({ name, from, to, pending: false, isDefault: false });
    result.created.push(name);
  }

  // ── 6. drop what is entirely past the window: pending ones first, then oldest first ───
  // The UPPER bound is read from the catalogue rather than parsed out of the name: a
  // partition whose name and bounds disagree (a hand-made one, a restore) would otherwise be
  // dropped on the strength of its name. This also covers `test_events_legacy` with no
  // special case — it goes once its whole range has aged out. A detach-pending partition is
  // finalised before any other is detached, because Postgres refuses a concurrent detach
  // while one is pending.
  const droppable = partitions
    .filter((p) => p.to !== null && Number.isFinite(p.to) && p.to <= cutoffMs)
    .sort((a, b) => Number(b.pending) - Number(a.pending) || a.to - b.to);
  for (const p of droppable) {
    try {
      await detachAndDrop(p);
    } catch (err) {
      if (err instanceof SessionLost) throw err;
      result.skipped.push({ name: p.name, reason: "error", error: err?.message ?? String(err) });
      log(`FAILED to remove ${p.name}: ${err?.message ?? err}`);
    }
  }

  await reportOldest();
  if (result.skipped.length > 0) result.status = "failed";
  log(
    `created ${result.created.length} ahead (horizon ${HORIZON_DAYS}d), dropped ${result.dropped.length} past the ` +
      `${RETENTION_DAYS}d window, skipped ${result.skipped.length}`,
  );
}

try {
  const where = connectionConfig(process.env.DATABASE_URL, process.env.CLOUD_SQL_SOCKET);
  sql = where.via === "socket" ? postgres({ ...where.options, ...CLIENT_OPTIONS }) : postgres(where.url, CLIENT_OPTIONS);
  if (where.via === "socket") log(`connecting through the Cloud SQL socket in ${where.options.host} (the URL's host, if any, is not used)`);
  await run();
} catch (err) {
  console.error("[partitions] FAILED", err);
  result.status = "failed";
  result.error = err?.message ?? String(err);
} finally {
  if (result.status === "failed") process.exitCode = 1;
  console.log(JSON.stringify(result));
  if (sql) {
    try {
      if (result.lock.outcome === "acquired") await sql.unsafe(`SELECT pg_advisory_unlock(${ADVISORY_LOCK_KEY})`);
    } catch {
      // The lock is session-scoped: closing the connection below releases it anyway.
    }
    await sql.end({ timeout: 5 });
  }
}
