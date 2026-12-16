#!/usr/bin/env node
// Prune test names that stopped reporting (spec-676 t-4, dec-2; ac-16, ac-17, ac-18).
//
// THE RULE. A test_event_latest row is deleted when BOTH hold:
//   1. its latest_run_at is more than RULE_DAYS (30) days ago, and
//   2. at least one other row with the same memex_id and subject_ref has a latest_run_at
//      within the last RULE_DAYS days.
// A criterion with no report at all in 30 days keeps every row: it is dormant, and its last
// evidence is all there is to show. A row newer than 30 days is never touched.
//
// WHY. test_event_latest holds one row per (subject_ref, test_identifier) and nothing
// removed a row except an explicit ac_discontinue_events. A test that is renamed, deleted,
// or reported under a name that changes per machine leaves its old row for ever. Measured
// on prod on 2026-12-10: one tenant held 243,411 rows of which 218,038 last reported over
// 30 days ago, and 33 of its criteria read failing only because of such a row — "failing
// wins", so nothing a current test did could clear them.
//
// USAGE
//   node scripts/prune-stale-test-names.mjs             a real run
//   node scripts/prune-stale-test-names.mjs --dry-run   report the same counts, delete nothing
//   PRUNE_DRY_RUN=1 in the environment means --dry-run. It exists so one execution of the
//   Cloud Run job can be a dry run (`gcloud run jobs execute … --update-env-vars
//   PRUNE_DRY_RUN=1`); it can only stop a run deleting, never make one delete.
//
// WHO RUNS IT. Modelled on maintain-test-events-partitions.mjs (spec-622):
//   • a Cloud Run job started daily by Cloud Scheduler (scripts/partition-maintenance/
//     deploy-prune-job.sh; the same image and entrypoint as the partition job, selected by
//     MAINT_TASK) is the runner that deletes;
//   • deploy.sh runs it with --dry-run after migrations, so every deploy log shows how many
//     rows are waiting, per Memex, without a deploy ever deleting anything.
// ⚠ NEVER FROM THE REQUEST PATH: it reads and deletes across every tenant, which the
// request-path role must not do [per std-36].
//
// WHICH ROLE. The NOLOGIN role `test_name_pruner` (migration 0223): SELECT + DELETE on
// test_event_latest (plus UPDATE on its run_count column alone, which Postgres requires
// before it will take the row locks below; the job never updates it), SELECT + INSERT +
// UPDATE on the run-record table, nothing else. The script SET ROLEs to it when its login
// may, so a run on the migration user's connection has the same narrow reach as the
// scheduled job's own login. It is deliberately NOT
// test_events_owner: that role owns test_events and may touch no other table (spec-622).
// test_event_latest has no row security today; if that ever changes this role would see no
// rows, so the script checks first and refuses (reason "row_security") instead of
// reporting a clean run that removed nothing [per std-50].
//
// WHAT IT DOES NOT TOUCH, AND WHY
//   • test_events (the raw log). A name silent for 30 days has no raw rows left: partitions
//     are dropped after 3 days. ac_discontinue_events deletes raw rows because it acts on
//     names that may have reported minutes ago; this job by construction does not.
//   • ac_first_verified. One row per criterion, not per test: when a criterion first went
//     green does not change because an old test name is forgotten.
//   • test_run_daily. The per-day history of what ran. Removing a name from "latest" is not
//     a reason to rewrite what happened on a past day, and its one state reader
//     (listAcAlignmentOverTime) judges a criterion by the most recent DAY it ran, so a name
//     that stopped reporting already stops counting there the day after its last run.
//   The goal is only that the silent name stops counting toward the criterion's state, and
//   test_event_latest is the table the board and the AC tab derive that state from.
//
// NO BUS EVENT [std-8]. The partition job and the demo / starter-Spec teardowns write the
// test tables from outside mutate() without emitting, and this follows them. It is a bare
// script with no server around it: telling boards to refetch would mean publishing on the
// relay channel from outside mutate(), which is the bypass std-8 exists to prevent.
// Nothing is left stale for long: rule 2 means every pruned criterion has a test reporting
// inside the window, each emission is a test_event bus event the board refetches on, and a
// page load reads the pruned state directly.
//
// COST, LOCKS, GROWTH [per std-39]
//   • One read for the per-Memex counts, then one statement per batch.
//       – The count is a sequential scan hash-joined to the (memex_id, subject_ref) pairs
//         that reported inside the window (a second scan of the same table).
//       – A batch is a sequential scan that STOPS once it has locked BATCH_SIZE candidates;
//         each candidate's "does a sibling still report" test is a probe of the primary
//         key on subject_ref, and the delete finds its rows by primary key.
//     No new index is used or wanted: the only useful one would be on latest_run_at, which
//     every emission updates — it would end HOT updates on the hottest write in the system
//     to save one scan a day (see 0223).
//     Measured on pg16, 2026-12-10, on a table the size of prod's (376,684 rows, 256 MB,
//     229,367 eligible, one Memex holding 222,694 of them): count 100 ms; a 5,000-row batch
//     0.1–0.6 s; a full 20-batch run of 100,000 rows 7 s including pauses; the whole
//     backlog gone in three runs.
//   • BOUNDED BATCHES. At most BATCH_SIZE (5,000) rows per statement, each statement its
//     own short transaction, a pause between batches, and at most MAX_BATCHES (20) batches
//     — 100,000 rows — per run. A backlog larger than that is finished by the following
//     runs; the result line says `ceilingReached`. No statement holds more than 5,000 row
//     locks, and none for longer than that statement.
//   • IT NEVER WAITS ON AN EMISSION. Candidates are locked with FOR UPDATE SKIP LOCKED: a
//     row an emission is updating right now is skipped (it is about to stop being stale),
//     so this job cannot queue behind the emission path or deadlock with it. The DELETE
//     restates `latest_run_at < cutoff` on the row it removes, so a row refreshed between
//     the scan and the delete survives. lock_timeout 3 s and statement_timeout 60 s bound
//     everything else. Row locks only: no table lock stronger than ROW EXCLUSIVE, the same
//     level an emission takes.
//   • The cutoff is ONE read of the database clock per run, passed to every statement, so
//     the dry-run count, each batch and the record all mean the same instant.
//   • Dead rows are reclaimed by autovacuum. The table does not shrink on disk (that needs
//     VACUUM FULL, an ACCESS EXCLUSIVE rewrite this job never does); the space is reused.
//
// ONE RUN AT A TIME. A session-level advisory lock, on a client of exactly one connection.
// If another session holds it the run stands down: status "skipped", exit 0, nothing
// deleted. (The partition job waits instead, because a missed partition run fills a disk.
// A missed prune costs nothing: the next run does the work.) A dry run takes no lock.
//
// THE RUN RECORD. public.test_name_prune_runs, one row per real run: when, the rule
// (rule_days, cutoff), what was eligible and what was removed, per Memex. The row is
// inserted before the first delete and updated in the SAME transaction as each batch, so
// the record cannot say less than was deleted; a run that is killed leaves its row at
// status "running" with the counts it had reached. Ids only — no tenant, Spec or test name
// is written or logged [per std-31].
//
// RESULT LINE. Exactly one JSON line on stdout per run: event, status, reason?, dryRun,
// ruleDays, dbNow, cutoff, lock, ranAs, batchSize, maxBatches, batches, eligible {total,
// byMemex}, removed {total, byMemex}, ceilingReached, runRecord, runId, durationMs, error?.
// "[prune] …" lines are for people. Exit 0 for ok and skipped, 1 for failed.

import postgres from "postgres";

// The rule is a CODE CONSTANT, as the partition job's retention is: no environment variable
// or deployer's shell can shorten the window the job enforces.
const RULE_DAYS = 30;

// Per-statement and per-run bounds. PRUNE_BATCH_SIZE / PRUNE_MAX_BATCHES may LOWER them
// (the tests use a handful of rows); neither can be raised past these.
const BATCH_SIZE_MAX = 5_000;
const MAX_BATCHES_MAX = 20;
const BATCH_SIZE = clampDown(process.env.PRUNE_BATCH_SIZE, BATCH_SIZE_MAX);
const MAX_BATCHES = clampDown(process.env.PRUNE_MAX_BATCHES, MAX_BATCHES_MAX);
const BATCH_PAUSE_MS = 250;

// The eight ASCII bytes "telprune" (0x74656c7072756e65) read as a signed 64-bit integer.
// Its own key: this job must neither block nor be blocked by partition maintenance.
const ADVISORY_LOCK_KEY = "8387229111259852389";
const APPLICATION_NAME = "memex-stale-test-name-prune";
const PRUNE_ROLE = "test_name_pruner";
const TABLE = "public.test_event_latest";
const RUNS = "public.test_name_prune_runs";
const LOCK_TIMEOUT = "3s";
const STATEMENT_TIMEOUT = "60s";
const BATCH_ATTEMPTS = 3;
const RETRY_PAUSE_MS = 1_000;
// lock_not_available, deadlock_detected, query_canceled (statement_timeout).
const RETRYABLE = new Set(["55P03", "40P01", "57014"]);

const DRY_RUN = process.argv.slice(2).includes("--dry-run") || process.env.PRUNE_DRY_RUN === "1";
const UNKNOWN_ARGS = process.argv.slice(2).filter((a) => a !== "--dry-run");

function clampDown(raw, max) {
  if (raw === undefined || raw === "") return max;
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n) || n < 1) return max;
  return Math.min(n, max);
}

const log = (line) => console.log(`[prune] ${line}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const result = {
  event: "test_event_latest_stale_name_prune",
  status: "ok",
  dryRun: DRY_RUN,
  ruleDays: RULE_DAYS,
  dbNow: null,
  cutoff: null,
  lock: { key: ADVISORY_LOCK_KEY, outcome: "not_attempted" },
  ranAs: null,
  batchSize: BATCH_SIZE,
  maxBatches: MAX_BATCHES,
  batches: 0,
  eligible: null,
  removed: { total: 0, byMemex: {} },
  ceilingReached: false,
  runRecord: "not_written",
  runId: null,
  durationMs: 0,
};

/**
 * Where to connect: DATABASE_URL as-is, unless CLOUD_SQL_SOCKET names a Cloud SQL socket
 * directory. The same rules as maintain-test-events-partitions.mjs, which this job shares
 * an entrypoint with (scripts/partition-maintenance/run-job.mjs) — keep the two in step.
 * postgres.js cannot take a socket from the URL, so with a socket set the URL supplies only
 * user, password, port and database.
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
let sessionPid = null;
let connectionLost = false;

class SessionLost extends Error {}

const CLIENT_OPTIONS = {
  max: 1,
  // No planned rotation: the advisory lock and SET ROLE live on this one session.
  max_lifetime: 0,
  idle_timeout: 0,
  onnotice: () => {},
  onclose: () => {
    connectionLost = true;
  },
  // Startup parameters outrank any role- or database-level setting. search_path is pinned
  // to pg_catalog and every relation below is schema-qualified, so nothing resolves through
  // a schema by accident; the timestamps this script reads back as text depend on DateStyle
  // and TimeZone, so those are pinned too.
  connection: {
    application_name: APPLICATION_NAME,
    lock_timeout: LOCK_TIMEOUT,
    statement_timeout: STATEMENT_TIMEOUT,
    search_path: "pg_catalog",
    DateStyle: "ISO, MDY",
    TimeZone: "UTC",
  },
};

/** Stop if this is no longer the session that took the lock and SET ROLE. */
function assertSession(pid) {
  if (connectionLost || (sessionPid !== null && pid !== sessionPid)) {
    throw new SessionLost(
      "the database connection was lost or replaced mid-run; the advisory lock and SET ROLE went with it — stopping",
    );
  }
}

// The rule, written once. `t` is the candidate row, `$1` the cutoff. The EXISTS is rule 2:
// some row of the same Memex and criterion reported at or after the cutoff. The candidate
// itself is older than the cutoff, so the row found is always a different one.
const RULE_SQL = `
  t.latest_run_at < $1::pg_catalog.timestamptz
  AND EXISTS (
    SELECT 1 FROM ${TABLE} s
    WHERE s.memex_id = t.memex_id
      AND s.subject_ref = t.subject_ref
      AND s.latest_run_at >= $1::pg_catalog.timestamptz
  )`;

/** What a real run would remove, per Memex. Read-only. */
const ELIGIBLE_SQL = `
  SELECT t.memex_id::pg_catalog.text AS memex_id, pg_catalog.count(*)::pg_catalog.int4 AS n
  FROM ${TABLE} t
  WHERE ${RULE_SQL}
  GROUP BY t.memex_id`;

/**
 * One batch. `doomed` picks and row-locks at most $2 candidates, skipping any row another
 * transaction holds; `gone` deletes exactly those, restating the age test on the row it
 * removes. Returns the rows removed per Memex, and the backend that ran it.
 */
const BATCH_SQL = `
  WITH doomed AS (
    SELECT t.subject_ref, t.test_identifier
    FROM ${TABLE} t
    WHERE ${RULE_SQL}
    LIMIT $2::pg_catalog.int4
    FOR UPDATE OF t SKIP LOCKED
  ),
  gone AS (
    DELETE FROM ${TABLE} d
    USING doomed
    WHERE d.subject_ref = doomed.subject_ref
      AND d.test_identifier = doomed.test_identifier
      AND d.latest_run_at < $1::pg_catalog.timestamptz
    RETURNING d.memex_id
  )
  SELECT gone.memex_id::pg_catalog.text AS memex_id, pg_catalog.count(*)::pg_catalog.int4 AS n,
         pg_catalog.pg_backend_pid() AS pid
  FROM gone
  GROUP BY gone.memex_id`;

function tally(rows) {
  const byMemex = {};
  let total = 0;
  for (const r of rows) {
    byMemex[r.memex_id] = Number(r.n);
    total += Number(r.n);
  }
  return { total, byMemex };
}

/** The advisory lock: taken, or the run stands down. */
async function acquireLock() {
  const [{ got, pid }] = await sql.unsafe(
    `SELECT pg_catalog.pg_try_advisory_lock(${ADVISORY_LOCK_KEY}) AS got, pg_catalog.pg_backend_pid() AS pid`,
  );
  sessionPid = pid;
  if (got) {
    result.lock.outcome = "acquired";
    return true;
  }
  result.lock.outcome = "held_elsewhere";
  result.status = "skipped";
  log(`another session holds the prune lock (advisory key ${ADVISORY_LOCK_KEY}) — standing down; nothing deleted`);
  return false;
}

/**
 * Delete one batch and add it to the run record, in one transaction. Returns rows removed.
 * The per-Memex map goes in as JSON text cast to jsonb (`$n::text::jsonb`): bound straight to
 * a jsonb parameter, postgres.js would encode the already-encoded string a second time and
 * store a JSON string where an object belongs.
 */
async function deleteBatch(cutoff) {
  for (let attempt = 1; ; attempt++) {
    try {
      if (connectionLost) throw new SessionLost("the database connection was lost mid-run — stopping");
      const committed = await sql.begin(async (tx) => {
        const rows = await tx.unsafe(BATCH_SQL, [cutoff, BATCH_SIZE]);
        if (rows.length > 0) assertSession(rows[0].pid);
        const batch = tally(rows);
        if (batch.total === 0) return null;
        const byMemex = { ...result.removed.byMemex };
        for (const [memexId, n] of Object.entries(batch.byMemex)) byMemex[memexId] = (byMemex[memexId] ?? 0) + n;
        await tx.unsafe(
          `UPDATE ${RUNS}
              SET batches = batches + 1,
                  removed_total = removed_total + $2::pg_catalog.int4,
                  removed_by_memex = $3::pg_catalog.text::pg_catalog.jsonb,
                  finished_at = pg_catalog.clock_timestamp()
            WHERE id = $1::pg_catalog.uuid`,
          [result.runId, batch.total, JSON.stringify(byMemex)],
        );
        return { total: batch.total, byMemex };
      });
      // The transaction has committed: the delete and its record went together. Only now
      // does the in-memory tally (and so the result line) count the batch.
      if (committed === null) return 0;
      result.removed = { total: result.removed.total + committed.total, byMemex: committed.byMemex };
      result.batches += 1;
      return committed.total;
    } catch (err) {
      if (err instanceof SessionLost || connectionLost) throw err;
      if (!RETRYABLE.has(err?.code) || attempt >= BATCH_ATTEMPTS) throw err;
      log(`batch gave way (${err.code}), attempt ${attempt}/${BATCH_ATTEMPTS} — retrying`);
      await sleep(RETRY_PAUSE_MS);
    }
  }
}

async function run() {
  if (UNKNOWN_ARGS.length > 0) {
    // An argument this script does not know must never fall through to a real run: a
    // mistyped --dry-run would delete.
    result.status = "failed";
    result.reason = "unknown_argument";
    throw new Error(`unknown argument(s): ${UNKNOWN_ARGS.join(" ")} (the only one is --dry-run)`);
  }

  // ── 1. one run at a time (a dry run only reads, and takes no lock) ───────────────────
  if (DRY_RUN) {
    result.lock.outcome = "not_needed";
    const [{ pid }] = await sql.unsafe(`SELECT pg_catalog.pg_backend_pid() AS pid`);
    sessionPid = pid;
  } else if (!(await acquireLock())) {
    return;
  }

  // deploy.sh and the self-hosted maintenance loop call this unconditionally: a schema that
  // predates the summary table or migration 0223 has nothing for it to do.
  const [{ has_table: hasTable, has_runs: hasRuns }] = await sql.unsafe(
    `SELECT pg_catalog.to_regclass($1) IS NOT NULL AS has_table, pg_catalog.to_regclass($2) IS NOT NULL AS has_runs`,
    [TABLE, RUNS],
  );
  if (!hasTable || !hasRuns) {
    result.status = "skipped";
    result.reason = "schema_not_ready";
    log(`${!hasTable ? TABLE : RUNS} does not exist yet (the schema predates migration 0223) — nothing to do`);
    return;
  }

  // ── 2. act as the prune role, when this login may ────────────────────────────────────
  // CASE, not AND: pg_has_role raises on a role that does not exist. 'SET' (pg16+) asks
  // exactly "may this login SET ROLE to it".
  const [{ canSet }] = await sql.unsafe(
    `SELECT CASE
       WHEN EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = $1)
         THEN pg_catalog.pg_has_role(current_user, $1, 'SET')
       ELSE false
     END AS "canSet"`,
    [PRUNE_ROLE],
  );
  if (canSet) await sql.unsafe(`SET ROLE ${PRUNE_ROLE}`);
  const [{ who, hidden }] = await sql.unsafe(
    `SELECT current_user::pg_catalog.text AS who,
            (c.relrowsecurity AND NOT pg_catalog.pg_has_role(current_user, c.relowner, 'USAGE')) AS hidden
       FROM pg_catalog.pg_class c WHERE c.oid = $1::pg_catalog.regclass`,
    [TABLE],
  );
  result.ranAs = who;
  if (!canSet) log(`role ${PRUNE_ROLE} is absent or not settable by this login — running as ${who}`);
  if (hidden) {
    // Row security on and this role is not the owner: every read below would come back
    // empty and the run would look clean. Refuse instead.
    result.status = "failed";
    result.reason = "row_security";
    throw new Error(
      `${TABLE} has row security enabled and ${who} is not its owner: this run would see no rows. ` +
        "Give the prune role a policy (and update this check) before running it again. Nothing was deleted.",
    );
  }

  // ── 3. one clock read ────────────────────────────────────────────────────────────────
  // As text, in the session's pinned ISO/UTC rendering, and handed back to Postgres as the
  // same text: no driver or JS date arithmetic touches the cutoff.
  const ISO = `'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'`;
  const [clock] = await sql.unsafe(
    `SELECT n.now::pg_catalog.text AS now, n.cutoff::pg_catalog.text AS cutoff,
            pg_catalog.to_char(n.now AT TIME ZONE 'UTC', ${ISO}) AS now_iso,
            pg_catalog.to_char(n.cutoff AT TIME ZONE 'UTC', ${ISO}) AS cutoff_iso
       FROM (SELECT c.now, c.now - pg_catalog.make_interval(days => $1::pg_catalog.int4) AS cutoff
               FROM (SELECT pg_catalog.now() AS now) c) n`,
    [RULE_DAYS],
  );
  const cutoff = clock.cutoff;
  result.dbNow = clock.now_iso;
  result.cutoff = clock.cutoff_iso;

  // ── 4. what the rule matches, per Memex ──────────────────────────────────────────────
  result.eligible = tally(await sql.unsafe(ELIGIBLE_SQL, [cutoff]));
  const memexCount = Object.keys(result.eligible.byMemex).length;
  if (DRY_RUN) {
    result.runRecord = "dry_run";
    log(`dry run: ${result.eligible.total} row(s) in ${memexCount} Memex(es) last reported before ${result.cutoff} while their criterion reported since — nothing deleted`);
    return;
  }

  // ── 5. the record first, then the batches ────────────────────────────────────────────
  const [{ id }] = await sql.unsafe(
    `INSERT INTO ${RUNS}
       (started_at, status, rule_days, cutoff, batch_size, max_batches, eligible_total, eligible_by_memex, ran_as)
     VALUES ($1::pg_catalog.timestamptz, 'running', $2::pg_catalog.int4, $3::pg_catalog.timestamptz,
             $4::pg_catalog.int4, $5::pg_catalog.int4, $6::pg_catalog.int4, $7::pg_catalog.text::pg_catalog.jsonb, $8)
     RETURNING id::pg_catalog.text AS id`,
    [clock.now, RULE_DAYS, cutoff, BATCH_SIZE, MAX_BATCHES, result.eligible.total, JSON.stringify(result.eligible.byMemex), who],
  );
  result.runId = id;
  result.runRecord = "written";

  let more = true;
  while (more && result.batches < MAX_BATCHES) {
    const removed = await deleteBatch(cutoff);
    // A short batch means the scan ran out of candidates it could lock.
    more = removed === BATCH_SIZE;
    if (more && result.batches < MAX_BATCHES) await sleep(BATCH_PAUSE_MS);
  }
  result.ceilingReached = more;
  log(
    `removed ${result.removed.total} of ${result.eligible.total} eligible row(s) in ${result.batches} batch(es) of up to ${BATCH_SIZE}` +
      (result.ceilingReached ? ` — stopped at the ${MAX_BATCHES}-batch ceiling; the next run continues` : ""),
  );
}

/** Close the run record: status, ceiling, error. Counts were written with each batch. */
async function closeRunRecord() {
  await sql.unsafe(
    `UPDATE ${RUNS}
        SET status = $2, ceiling_reached = $3::pg_catalog.bool, error = $4,
            finished_at = pg_catalog.clock_timestamp()
      WHERE id = $1::pg_catalog.uuid`,
    [result.runId, result.status === "failed" ? "failed" : "ok", result.ceilingReached, result.error ?? null],
  );
}

const startedAt = Date.now();
try {
  const where = connectionConfig(process.env.DATABASE_URL, process.env.CLOUD_SQL_SOCKET);
  sql = where.via === "socket" ? postgres({ ...where.options, ...CLIENT_OPTIONS }) : postgres(where.url, CLIENT_OPTIONS);
  if (where.via === "socket") log(`connecting through the Cloud SQL socket in ${where.options.host} (the URL's host, if any, is not used)`);
  await run();
} catch (err) {
  console.error("[prune] FAILED", err);
  result.status = "failed";
  result.error = err?.message ?? String(err);
} finally {
  if (result.runId !== null && !connectionLost) {
    try {
      await closeRunRecord();
    } catch (err) {
      // The row stays at "running" with the counts each batch committed.
      result.status = "failed";
      result.runRecord = "not_closed";
      result.error = result.error ?? (err?.message ?? String(err));
      log(`could not close the run record: ${err?.message ?? err}`);
    }
  } else if (result.runId !== null) {
    result.runRecord = "not_closed";
  }
  if (result.status === "failed") process.exitCode = 1;
  result.durationMs = Date.now() - startedAt;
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
