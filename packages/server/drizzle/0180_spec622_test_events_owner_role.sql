-- spec-622 t-2 (dec-1, Security; ac-10, ac-5) — test_events and every partition are owned
-- by a NOLOGIN maintenance role, `test_events_owner`, which owns nothing else.
--
-- WHY. Partition maintenance moves from deploy-only to a daily Cloud Run job (dec-1). The
-- job needs to CREATE, DETACH and DROP test_events partitions, and every one of those needs
-- OWNERSHIP — not a privilege that can be GRANTed:
--   • DETACH / ATTACH PARTITION are ALTER TABLE on the parent → parent ownership.
--   • CREATE TABLE … PARTITION OF needs ownership of the PARENT too. Measured on pg16.14,
--     2026-11-14: a role holding ALL privileges on the parent but not owning it gets
--       ERROR: must be owner of table p
--     for CREATE … PARTITION OF and for ATTACH PARTITION alike; the same statement as a
--     member of the owning role succeeds (spec-622 Security's open question, answered).
--   • DROP TABLE on a detached partition → that table's ownership.
-- The request-path role must own nothing [per std-36], and the job must not carry the
-- migration user's credential (dec-1 option b), so the tables move to a role whose only
-- property is owning test_events.
--
-- WHAT THIS FILE DOES
--   1. Creates NOLOGIN role test_events_owner, idempotently. Roles are CLUSTER-wide: every
--      per-worker test database on a local cluster runs this file against the same role,
--      so it must tolerate the role already existing (and a concurrent creator). An
--      existing role is ASSERTED rather than altered: it must be NOLOGIN, not superuser,
--      no BYPASSRLS, no CREATEROLE/CREATEDB. (Altering it is not an option on Cloud SQL —
--      `postgres` there is not a superuser and may not touch the SUPERUSER attribute even
--      to clear it.)
--   2. Grants CREATE on schema public. Creating a partition is CREATE TABLE, and that needs
--      CREATE on the schema (measured: "permission denied for schema public" without it).
--      ⚠ This lets the role create NEW tables in public; it confers no right over any
--      existing table (ac-10's "cannot alter, drop or write any other table" holds and is
--      tested). It is the narrowest grant that lets the role make a partition.
--   3. Grants the role to the migrating user (current_user — `postgres` on Cloud SQL)
--      WITH INHERIT TRUE, SET TRUE, so later migrations can still ALTER test_events, and so
--      that user can hand ownership over (ALTER … OWNER TO needs the right to SET ROLE to
--      the new owner). Explicit, because pg16+ gives a CREATEROLE creator ADMIN on the role
--      it made but INHERIT FALSE / SET FALSE by default (createrole_self_grant is empty).
--      INHERIT also keeps owner-bypass of RLS working for the migration user [per std-36
--      cl-5]: ownership checks resolve through has_privs_of_role, so a member that
--      inherits counts as the owner for RLS, ALTER and DROP alike.
--   4. Transfers ownership of test_events, then of every partition. ALTER … OWNER does NOT
--      recurse to partitions, so the catalogue is looped. It does carry each table's own
--      indexes. Tables already owned by the role are skipped, so a re-run takes no lock.
--
-- WHAT IT LEAVES ALONE
--   • memex_app's grants on test_events. ALTER OWNER rewrites the ACL's grantor to the new
--     owner but keeps every grantee, so the emission path keeps SELECT/INSERT/UPDATE/DELETE
--     (asserted by partition-drop.rls-restricted.test.ts and the spec-622 rls test).
--   • memex_app is NOT made a member [per std-36]; RLS posture is unchanged — ENABLE where
--     it was, never FORCE.
--   • Partitions the maintenance script creates later are owned by test_events_owner because
--     the script runs `SET ROLE test_events_owner` before DDL. Note they do NOT pick up the
--     `ALTER DEFAULT PRIVILEGES … TO memex_app` from 0081 (those are the migration user's
--     defaults). That is harmless: the emission path reaches partitions only through the
--     parent, and privileges are checked on the parent.
--
-- ── LOCKS [per std-39] ─────────────────────────────────────────────────────────────────
-- ALTER TABLE … OWNER takes ACCESS EXCLUSIVE on each table, and every lock taken is held
-- until the transaction that runs this file COMMITs. How long that is depends on the runner,
-- not on this file (corrected 2026-11-14, spec-622 review):
--   • both hand-migration runners commit per file today — apply-hand-migrations.mjs (what
--     `pnpm db:migrate`, and so deploy.sh step 1a, runs) wraps each file in its own
--     sql.begin(), and apply-hand-migrations.sh runs each file with --single-transaction;
--   • but nothing in this file can rely on that. If a runner ever batches every pending file
--     into one transaction, these ACCESS EXCLUSIVE locks are held until the WHOLE batch
--     commits, however slow the files after this one are — emission inserts stall for all of
--     it. So ship this file (and 0181) as the LAST files of their deploy's batch.
-- The work under the locks is catalogue-only (no rewrite, no scan): milliseconds for ~65
-- tables. The file ends by resetting lock_timeout, so a batching runner would not carry this
-- file's 3s into the next one.
--
-- ⚠ CREATE ON SCHEMA public (step 2) is revoked again by 0181, which moves new partitions to
-- the schema test_events_partitions (spec-622 review fix C1). It stays here because 0180 may
-- already be applied; the net effect of 0180 + 0181 is what ships.
--   • ORDER: the parent FIRST, then partitions in name order. That is the emission path's
--     order (an INSERT locks the parent, then the partition it routes to), so the two can
--     never deadlock. Partitions-first would hold a partition's lock while waiting for the
--     parent that an in-flight INSERT already holds — a deadlock by construction.
--   • Once the parent's ACCESS EXCLUSIVE is granted, nothing new reaches a partition (all
--     access goes through the parent), so the partition locks are granted without waiting.
--   • lock_timeout bounds the one real wait — the parent's lock queueing behind a long
--     reader — so the file fails and retries at the next deploy rather than parking an
--     ACCESS EXCLUSIVE request that every emission INSERT queues behind. 3s, inside the
--     AC emitter's 5s timeout. No explicit LOCK TABLE: the guard in
--     test-events-migration-lock-discipline.regression.test.ts pairs any explicit
--     test_events LOCK with test_event_latest, which this file does not touch.

-- ── 0. Bound every lock wait ────────────────────────────────────────────────────────────
-- The e2e cold-template build runs each statement alone in autocommit, where SET LOCAL only
-- warns; there is no contention there.
SET LOCAL lock_timeout = '3s';
--> statement-breakpoint

-- ── 1. The role ─────────────────────────────────────────────────────────────────────────
DO $$
DECLARE
  r pg_roles%ROWTYPE;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'test_events_owner') THEN
    BEGIN
      CREATE ROLE test_events_owner NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOREPLICATION;
    EXCEPTION
      -- Another database on the same cluster created it between our check and our CREATE.
      WHEN duplicate_object OR unique_violation THEN NULL;
    END;
  END IF;

  SELECT * INTO r FROM pg_roles WHERE rolname = 'test_events_owner';
  IF r.rolcanlogin OR r.rolsuper OR r.rolbypassrls OR r.rolcreaterole OR r.rolcreatedb OR r.rolreplication THEN
    RAISE EXCEPTION
      'test_events_owner exists with attributes it must not have (login=%, super=%, bypassrls=%, createrole=%, createdb=%, replication=%) — fix the role by hand; this migration will not widen or silently accept it',
      r.rolcanlogin, r.rolsuper, r.rolbypassrls, r.rolcreaterole, r.rolcreatedb, r.rolreplication;
  END IF;
END
$$;
--> statement-breakpoint

-- ── 2. Creating a partition is CREATE TABLE in public ───────────────────────────────────
GRANT CREATE ON SCHEMA public TO test_events_owner;
--> statement-breakpoint

-- ── 3. The migration user stays able to ALTER test_events ───────────────────────────────
GRANT test_events_owner TO CURRENT_USER WITH INHERIT TRUE, SET TRUE;
--> statement-breakpoint

-- ── 4. Ownership: the parent first, then every partition ────────────────────────────────
DO $$
DECLARE
  owner_oid oid := (SELECT oid FROM pg_roles WHERE rolname = 'test_events_owner');
  part record;
BEGIN
  -- A database that predates the table (it is created by 0061) has nothing to move.
  IF to_regclass('public.test_events') IS NULL THEN
    RETURN;
  END IF;

  IF (SELECT relowner FROM pg_class WHERE oid = 'public.test_events'::regclass) <> owner_oid THEN
    ALTER TABLE public.test_events OWNER TO test_events_owner;
  END IF;

  FOR part IN
    SELECT c.oid::regclass AS rel
    FROM pg_inherits i
    JOIN pg_class c ON c.oid = i.inhrelid
    WHERE i.inhparent = 'public.test_events'::regclass
      AND c.relowner <> owner_oid
    ORDER BY c.relname
  LOOP
    EXECUTE format('ALTER TABLE %s OWNER TO test_events_owner', part.rel);
  END LOOP;
END
$$;
--> statement-breakpoint

-- ── 5. Do not carry this file's lock_timeout into whatever runs after it ────────────────
SET LOCAL lock_timeout TO DEFAULT;
