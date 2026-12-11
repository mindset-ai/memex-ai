// ENTERPRISE EDITION — Memex Enterprise License (see LICENSE_EE.md).
//
// spec-692 t-2 — the Outcome events part of the daily partition job (dec-3: raw events
// kept 90 days). scripts/maintain-test-events-partitions.mjs calls maintainOutcomeEvents()
// after its test_events work, on the SAME session: the same advisory lock, the same
// one-connection client, the same pinned DateStyle/TimeZone/search_path, the same
// primeSession() before every DDL and the same lock retry. Nothing here changes what the
// job does to test_events or what its integrity check requires of test_events.
//
// AS ITS OWN ROLE. outcome_events and its partitions are owned by the NOLOGIN role
// `outcome_events_owner` (migration 0226), which owns nothing else. This part `SET ROLE`s
// to it for its DDL and hands the session back to whatever role it found. If the login may
// not take the role (it has not been granted it yet), the part fails, the run fails and the
// job's alert fires: retention that silently does not run is the failure this job exists to
// prevent [per std-50].
//
// WHAT IT DOES, IN ORDER
//   0. Nothing when public.outcome_events is absent or not partitioned (a schema older
//      than 0225).
//   1. Checks the role graph: outcome_events_owner cannot log in, is a member of nothing,
//      memex_app is not a member of it, and it owns the parent. Any finding → no DDL.
//   2. Refuses to act beside a DEFAULT partition (0225 makes none; DETACH CONCURRENTLY is
//      refused beside one).
//   3. Creates the days ahead (today + HORIZON_DAYS) that no partition covers: a standalone
//      table in the schema outcome_events_partitions, memex_app's privileges REVOKED (the
//      policy is on the parent and does not govern a partition named directly — 0225's
//      header), then ATTACH. ATTACH takes SHARE UPDATE EXCLUSIVE on the parent, so an
//      accept-path INSERT never waits on it.
//   4. Drops what is wholly older than RETENTION_DAYS (a partition named for a day must
//      span exactly that UTC day): DETACH … CONCURRENTLY, then DROP. A detach left pending
//      by an interrupted run is FINALIZEd first. A detached table this role still owns (a
//      drop that timed out) is dropped when it is a day past the window.
//   5. Runs outcome_events_prune() (0226): ids, subject-days and refusals past their windows.
// Dropping a raw partition changes no stored count: the counts are kept in
// outcome_daily_counts and outcome_window_counts and worked out from outcome_subject_days,
// never from raw rows (0225's header, ac-6, ac-12).

// Code constants, not configuration, for the reason the test_events job gives (review R4).
// RETENTION_DAYS must equal OUTCOME_EVENTS_RETENTION_DAYS in @memex/shared; a test pins them.
export const OUTCOME_RETENTION_DAYS = 90;
export const OUTCOME_HORIZON_DAYS = 60;
export const OUTCOME_ROLE = "outcome_events_owner";
const PARENT = "public.outcome_events";
const PARTITION_SCHEMA = "outcome_events_partitions";
const DAY_MS = 86_400_000;
const DAY_NAME = /^outcome_events_(\d{4})(\d{2})(\d{2})$/;

const iso = (ms) => new Date(ms).toISOString();
const quoteIdent = (name) => `"${String(name).replace(/"/g, '""')}"`;
const qualified = (p) => `${quoteIdent(p.schema)}.${quoteIdent(p.name)}`;
const label = (p) => `${p.schema}.${p.name}`;
const dayNameFor = (ms) => `outcome_events_${iso(ms).slice(0, 10).replace(/-/g, "")}`;

/** Midnight UTC of the day an `outcome_events_YYYYMMDD` name names, or null. */
export function outcomeDayStartFromName(name) {
  const m = DAY_NAME.exec(String(name));
  if (!m) return null;
  const start = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  const back = new Date(start).toISOString().slice(0, 10).replace(/-/g, "");
  return back === `${m[1]}${m[2]}${m[3]}` ? start : null;
}

/**
 * The Outcome events part of a maintenance run. `ctx` is the caller's session:
 *   sql            the one-connection postgres.js client the advisory lock is held on
 *   primeSession   re-checks the session and lock_timeout; call before every DDL
 *   withLockRetry  (what, fn) → {ok, attempts}, giving way on a lock timeout
 *   log            people-facing "[partitions] …" lines
 * Returns the `outcomeEvents` section of the run's result line. Throws only for a lost
 * session (the caller's isConnectionError decides); every other failure is in the result.
 */
export async function maintainOutcomeEvents(ctx) {
  const { sql, primeSession, withLockRetry, log, isConnectionError } = ctx;
  const out = {
    status: "ok",
    reason: undefined,
    ranAs: null,
    retentionDays: OUTCOME_RETENTION_DAYS,
    horizonDays: OUTCOME_HORIZON_DAYS,
    cutoff: null,
    findings: [],
    created: [],
    dropped: [],
    orphans_dropped: [],
    skipped: [],
    pruned: null,
  };
  const fail = (reason) => {
    out.status = "failed";
    out.reason = out.reason ?? reason;
  };

  // ── 0. present and partitioned? ─────────────────────────────────────────────────────
  const [{ kind } = {}] = await sql`
    SELECT relkind AS kind FROM pg_catalog.pg_class WHERE oid = pg_catalog.to_regclass(${PARENT})
  `;
  if (kind !== "p") {
    out.status = "skipped";
    out.reason = "not_present";
    log("outcome_events is absent or not partitioned — nothing to do for it");
    return out;
  }

  const [{ previous, sess }] = await sql`SELECT current_user AS previous, session_user AS sess`;
  const [{ canSet }] = await sql`
    SELECT CASE
      WHEN EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = ${OUTCOME_ROLE})
        THEN pg_catalog.pg_has_role(session_user, ${OUTCOME_ROLE}, 'SET')
      ELSE false
    END AS "canSet"
  `;
  if (!canSet) {
    fail("role_not_settable");
    log(`role ${OUTCOME_ROLE} is absent or not settable by this login — Outcome events retention did not run`);
    return out;
  }

  try {
    await sql.unsafe(`SET ROLE ${OUTCOME_ROLE}`);
    await primeSession();
    const [{ who }] = await sql`SELECT current_user AS who`;
    out.ranAs = who;

    // ── 1. the role graph ─────────────────────────────────────────────────────────────
    const [facts] = await sql`
      SELECT r.rolcanlogin AS can_login,
             (SELECT coalesce(pg_catalog.array_agg(g.rolname::pg_catalog.text ORDER BY g.rolname), '{}')
                FROM pg_catalog.pg_auth_members m JOIN pg_catalog.pg_roles g ON g.oid = m.roleid
               WHERE m.member = r.oid) AS member_of,
             coalesce((SELECT pg_catalog.pg_has_role(a.oid, r.oid, 'MEMBER')
                FROM pg_catalog.pg_roles a WHERE a.rolname = 'memex_app'), false) AS memex_app_member,
             (SELECT c.relowner = r.oid FROM pg_catalog.pg_class c WHERE c.oid = ${PARENT}::pg_catalog.regclass) AS owns_parent
      FROM pg_catalog.pg_roles r WHERE r.rolname = ${OUTCOME_ROLE}
    `;
    if (facts.can_login) out.findings.push("role:can-login");
    for (const g of facts.member_of ?? []) out.findings.push(`role:member-of:${g}`);
    if (facts.memex_app_member) out.findings.push("role:memex_app-is-member");
    if (!facts.owns_parent) out.findings.push("owner:parent");
    if (out.findings.length > 0) {
      fail("integrity");
      log(`outcome_events integrity check failed (${out.findings.join(", ")}) — no DDL issued for it`);
      return out;
    }

    // ── the catalogue, against one clock read, computed in SQL ────────────────────────
    const rows = await sql`
      WITH clock AS (SELECT pg_catalog.now() AS now),
      children AS (
        SELECT n.nspname AS schema, c.relname AS name, c.relowner, i.inhdetachpending AS pending,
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
             (pg_catalog.date_part('epoch', clock.now - pg_catalog.make_interval(days => ${OUTCOME_RETENTION_DAYS})) * 1000)::pg_catalog.float8 AS cutoff_ms,
             parsed.schema, parsed.name, parsed.pending,
             parsed.bound = 'DEFAULT' AS is_default,
             pg_catalog.pg_has_role(current_user, parsed.relowner, 'USAGE') AS can_drop,
             (pg_catalog.date_part('epoch', parsed.lo) * 1000)::pg_catalog.float8 AS from_ms,
             (pg_catalog.date_part('epoch', parsed.hi) * 1000)::pg_catalog.float8 AS to_ms,
             (parsed.hi <= clock.now - pg_catalog.make_interval(days => ${OUTCOME_RETENTION_DAYS})) AS past_cutoff
      FROM clock LEFT JOIN parsed ON true
    `;
    const nowMs = Number(rows[0].now_ms);
    const cutoffMs = Number(rows[0].cutoff_ms);
    out.cutoff = iso(cutoffMs);
    const partitions = rows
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
      }));

    // ── 2. no DEFAULT partition ───────────────────────────────────────────────────────
    const defaults = partitions.filter((p) => p.isDefault);
    if (defaults.length > 0) {
      fail("default_partition");
      log(`outcome_events has a DEFAULT partition (${defaults.map(label).join(", ")}) — no DDL issued for it; remove it by hand`);
      return out;
    }

    // ── 3. create ahead ───────────────────────────────────────────────────────────────
    const d = new Date(nowMs);
    const todayUtc = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
    const [{ hasApp }] = await sql`SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'memex_app') AS "hasApp"`;
    const live = partitions.filter((p) => !p.pending && p.from !== null && p.to !== null);
    const pendingSet = partitions.filter((p) => p.pending && p.from !== null && p.to !== null);
    const overlaps = (set, from, to) => set.find((p) => p.from < to && p.to > from);
    for (let i = 0; i <= OUTCOME_HORIZON_DAYS; i++) {
      const from = todayUtc + i * DAY_MS;
      const to = from + DAY_MS;
      if (overlaps(live, from, to)) continue;
      const blocker = overlaps(pendingSet, from, to);
      if (blocker) {
        out.skipped.push({ name: label(blocker), reason: "detach_pending_overlap", day: iso(from).slice(0, 10) });
        continue;
      }
      const p = { schema: PARTITION_SCHEMA, name: dayNameFor(from), from, to };
      let made;
      try {
        made = await withLockRetry(`create ${label(p)}`, async () => {
          await primeSession();
          await sql.begin(async (tx) => {
            await tx.unsafe(`CREATE TABLE ${qualified(p)} (LIKE ${PARENT} INCLUDING DEFAULTS INCLUDING CONSTRAINTS)`);
            if (hasApp) await tx.unsafe(`REVOKE ALL ON ${qualified(p)} FROM memex_app`);
            await tx.unsafe(`ALTER TABLE ${PARENT} ATTACH PARTITION ${qualified(p)} FOR VALUES FROM ('${iso(p.from)}') TO ('${iso(p.to)}')`);
          });
        });
      } catch (err) {
        if (isConnectionError(err)) throw err;
        out.skipped.push({ name: label(p), reason: "error", error: err?.message ?? String(err) });
        log(`could not create ${label(p)}: ${err?.message ?? err} — stopping Outcome events creation for this run`);
        break;
      }
      if (!made.ok) {
        out.skipped.push({ name: label(p), reason: "lock_timeout", attempts: made.attempts });
        break;
      }
      live.push(p);
      out.created.push(label(p));
    }

    // ── 4. drop past the window ───────────────────────────────────────────────────────
    const dropTable = (p) =>
      withLockRetry(`drop ${label(p)}`, async () => {
        await primeSession();
        await sql.unsafe(`DROP TABLE IF EXISTS ${qualified(p)}`);
      });
    const candidates = partitions
      .filter((p) => p.pastCutoff && p.to !== null)
      .sort((a, b) => Number(b.pending) - Number(a.pending) || a.to - b.to);
    for (const p of candidates) {
      if (!p.canDrop) {
        out.skipped.push({ name: label(p), reason: "not_owner" });
        continue;
      }
      const start = outcomeDayStartFromName(p.name);
      if (DAY_NAME.test(p.name) && !(start !== null && p.from === start && p.to === start + DAY_MS)) {
        out.skipped.push({ name: label(p), reason: "bounds_mismatch" });
        continue;
      }
      try {
        const detach = await withLockRetry(`detach ${label(p)}`, async () => {
          const [state] = await sql`
            SELECT i.inhdetachpending AS pending FROM pg_catalog.pg_inherits i
            JOIN pg_catalog.pg_class c ON c.oid = i.inhrelid
            JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
            WHERE i.inhparent = ${PARENT}::pg_catalog.regclass AND n.nspname = ${p.schema} AND c.relname = ${p.name}
          `;
          if (!state) return;
          await primeSession();
          await sql.unsafe(
            `ALTER TABLE ${PARENT} DETACH PARTITION ${qualified(p)} ${state.pending ? "FINALIZE" : "CONCURRENTLY"}`,
          );
        });
        if (!detach.ok) {
          out.skipped.push({ name: label(p), reason: "lock_timeout", attempts: detach.attempts });
          continue;
        }
        const drop = await dropTable(p);
        if (!drop.ok) {
          out.skipped.push({ name: label(p), reason: "drop_lock_timeout", attempts: drop.attempts, detached: true });
          continue;
        }
        out.dropped.push({ name: label(p), from: p.from === null ? null : iso(p.from), to: iso(p.to) });
        log(`dropped ${label(p)} (ended ${iso(p.to)}, window ${OUTCOME_RETENTION_DAYS}d)`);
      } catch (err) {
        if (isConnectionError(err)) throw err;
        out.skipped.push({ name: label(p), reason: "error", error: err?.message ?? String(err) });
      }
    }

    // Orphans: detached tables this role owns, dropped once a day past the window.
    const orphans = await sql`
      SELECT n.nspname::pg_catalog.text AS schema, c.relname::pg_catalog.text AS name
      FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      WHERE c.relkind = 'r'
        AND c.relowner = (SELECT r.oid FROM pg_catalog.pg_roles r WHERE r.rolname = ${OUTCOME_ROLE})
        AND c.oid <> ${PARENT}::pg_catalog.regclass
        AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_inherits i WHERE i.inhrelid = c.oid)
      ORDER BY 1, 2
    `;
    for (const o of orphans) {
      const start = outcomeDayStartFromName(o.name);
      if (start === null || start + DAY_MS > cutoffMs) {
        out.skipped.push({ name: label(o), reason: start === null ? "orphan_undatable" : "orphan_inside_window" });
        continue;
      }
      const dropped = await dropTable(o);
      if (dropped.ok) out.orphans_dropped.push(label(o));
      else out.skipped.push({ name: label(o), reason: "orphan_lock_timeout", attempts: dropped.attempts });
    }

    // ── 5. the prunes ─────────────────────────────────────────────────────────────────
    await primeSession();
    const [pruned] = await sql`SELECT event_ids, subject_days, refusals FROM public.outcome_events_prune()`;
    out.pruned = {
      eventIds: Number(pruned.event_ids),
      subjectDays: Number(pruned.subject_days),
      refusals: Number(pruned.refusals),
    };

    if (out.skipped.length > 0) fail("skipped");
    log(
      `outcome_events: created ${out.created.length} ahead, dropped ${out.dropped.length} past the ` +
        `${OUTCOME_RETENTION_DAYS}d window, pruned ${out.pruned.eventIds} ids / ${out.pruned.subjectDays} subject-days / ` +
        `${out.pruned.refusals} refusal buckets, skipped ${out.skipped.length}`,
    );
    return out;
  } catch (err) {
    if (isConnectionError(err)) throw err;
    fail("error");
    out.error = err?.message ?? String(err);
    log(`outcome_events maintenance FAILED: ${out.error}`);
    return out;
  } finally {
    // Hand the session back as it was found, so the caller's run record is written as the
    // role it expects. A lost session is the caller's to report.
    try {
      await sql.unsafe("RESET ROLE");
      if (previous !== sess) await sql.unsafe(`SET ROLE ${quoteIdent(previous)}`);
    } catch (err) {
      if (!isConnectionError(err)) log(`could not restore role ${previous}: ${err?.message ?? err}`);
    }
  }
}
