-- spec-692 t-2 — retention for the Outcome events store (dec-3: raw events kept 90 days),
-- run by the same daily partition job as test_events, without touching what that job
-- checks about test_events.
--
-- WHY A SECOND ROLE. Dropping a partition needs OWNERSHIP of it, and creating or detaching
-- one needs ownership of the parent (0180 measured both). 0225 left outcome_events owned
-- by the migration user, because the role that owns test_events, `test_events_owner`, is
-- held to owning test_events and nothing else: its integrity check
-- (scripts/test-events-integrity.mjs) fails a run on any other table it owns. So
-- outcome_events gets its own NOLOGIN role on 0180's pattern, `outcome_events_owner`,
-- which owns outcome_events and its partitions and nothing else. The partition job
-- `SET ROLE`s to it for the Outcome part of its run, exactly as it does to
-- test_events_owner for the test_events part. test_events_owner, its integrity check and
-- its schema are not changed by this file.
--
-- WHAT THIS FILE DOES
--   1. Creates NOLOGIN role outcome_events_owner, idempotently, and asserts the attributes
--      of an existing one (roles are cluster-wide; see 0180 §1 for why it asserts rather
--      than alters).
--   2. Grants it to the migration user WITH INHERIT TRUE, SET TRUE, so later migrations
--      can still ALTER outcome_events and so ownership can be handed over (0180 §3). With
--      INHERIT the migration user also still counts as owner for RLS [per std-36 cl-5],
--      which keeps outcome_events_backlog() (SECURITY DEFINER, owned by the migration user)
--      reading every Memex's queue.
--   3. Creates the schema outcome_events_partitions, the only schema the role may create
--      in, for the partitions the job makes from now on (0181's pattern). The 61 partitions
--      0225 made stay in public and age out.
--   4. Transfers ownership of outcome_events, then of every partition, parent first (the
--      accept path's lock order: an INSERT locks the parent, then the partition).
--      ALTER … OWNER keeps every grantee, so memex_app keeps its grant on the parent, and
--      the partitions keep 0225's REVOKE. Tables already owned by the role are skipped.
--   5. outcome_events_prune(): the three daily prunes 0225's header names, as one
--      SECURITY DEFINER function owned by the migration user (who owns those tables and so
--      is not subject to their RLS). Only outcome_events_owner may execute it, so the job
--      never needs the migration user's credential. It deletes:
--        outcome_event_ids       whose occurred_at is more than 91 days past (an event
--                                that old is refused, so its id cannot come back)
--        outcome_subject_days    whose day is more than 181 days past
--                                (OUTCOME_SUBJECT_DAYS_RETENTION_DAYS)
--        outcome_event_refusals  whose hour is more than 90 days past
--      and returns how many rows each lost. It reads and writes nothing else.
--   6. An index on outcome_event_refusals(hour) for that prune: the primary key leads with
--      memex_id, so without it the prune would scan the table.
--
-- ── GROWTH [per std-39 cl-4] ────────────────────────────────────────────────────────────
-- No table grows here. The function is what bounds three of 0225's tables; the job drops
-- outcome_events partitions older than 90 days (OUTCOME_EVENTS_RETENTION_DAYS) itself.
--
-- ── LOCKS AND COST [per std-39 cl-2, cl-3, cl-22] ───────────────────────────────────────
-- ALTER TABLE … OWNER takes ACCESS EXCLUSIVE on outcome_events and each of its ~61
-- partitions for a catalogue change (no rewrite, no scan). The tables are new: nothing
-- writes them until this task's accept path ships in the same release, so the locks are
-- uncontended. lock_timeout 3s bounds the one possible wait (a reader), and a busy table
-- fails the deploy, which the next deploy retries. The CREATE INDEX is on an empty table
-- (cl-20). Every lock is released at COMMIT; nothing here is held across files.
--
-- Revert: drizzle/reverts/0226_spec692_outcome_events_retention.revert.sql

SET LOCAL lock_timeout = '3s';
--> statement-breakpoint

-- ── 1. The role ─────────────────────────────────────────────────────────────────────────
DO $$
DECLARE
  r pg_roles%ROWTYPE;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'outcome_events_owner') THEN
    BEGIN
      CREATE ROLE outcome_events_owner NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOREPLICATION;
    EXCEPTION
      -- Another database on the same cluster created it between our check and our CREATE.
      WHEN duplicate_object OR unique_violation THEN NULL;
    END;
  END IF;

  SELECT * INTO r FROM pg_roles WHERE rolname = 'outcome_events_owner';
  IF r.rolcanlogin OR r.rolsuper OR r.rolbypassrls OR r.rolcreaterole OR r.rolcreatedb OR r.rolreplication THEN
    RAISE EXCEPTION
      'outcome_events_owner exists with attributes it must not have (login=%, super=%, bypassrls=%, createrole=%, createdb=%, replication=%) — fix the role by hand',
      r.rolcanlogin, r.rolsuper, r.rolbypassrls, r.rolcreaterole, r.rolcreatedb, r.rolreplication;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_auth_members m WHERE m.member = r.oid) THEN
    RAISE EXCEPTION 'outcome_events_owner is a member of another role — it must hold no role''s privileges; revoke by hand';
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'memex_app')
     AND pg_has_role('memex_app', r.oid, 'MEMBER') THEN
    RAISE EXCEPTION 'memex_app is a member of outcome_events_owner — the request-path role must own nothing [per std-36]; revoke by hand';
  END IF;
END
$$;
--> statement-breakpoint

-- ── 2. The migration user stays able to ALTER outcome_events ────────────────────────────
GRANT outcome_events_owner TO CURRENT_USER WITH INHERIT TRUE, SET TRUE;
--> statement-breakpoint

-- ── 3. The schema new partitions are made in ────────────────────────────────────────────
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = 'outcome_events_partitions') THEN
    CREATE SCHEMA outcome_events_partitions;
  ELSIF (SELECT nspowner FROM pg_namespace WHERE nspname = 'outcome_events_partitions')
        <> (SELECT oid FROM pg_roles WHERE rolname = current_user) THEN
    RAISE EXCEPTION 'schema outcome_events_partitions exists but is owned by %, not the migration user — fix by hand',
      (SELECT nspowner::regrole::text FROM pg_namespace WHERE nspname = 'outcome_events_partitions');
  END IF;
END
$$;
--> statement-breakpoint

REVOKE ALL ON SCHEMA outcome_events_partitions FROM PUBLIC;
--> statement-breakpoint

GRANT USAGE, CREATE ON SCHEMA outcome_events_partitions TO outcome_events_owner;
--> statement-breakpoint

-- ── 4. Ownership: the parent first, then every partition ────────────────────────────────
DO $$
DECLARE
  owner_oid oid := (SELECT oid FROM pg_roles WHERE rolname = 'outcome_events_owner');
  part record;
BEGIN
  IF (SELECT relowner FROM pg_class WHERE oid = 'public.outcome_events'::regclass) <> owner_oid THEN
    ALTER TABLE public.outcome_events OWNER TO outcome_events_owner;
  END IF;

  FOR part IN
    SELECT c.oid::regclass AS rel
    FROM pg_inherits i
    JOIN pg_class c ON c.oid = i.inhrelid
    WHERE i.inhparent = 'public.outcome_events'::regclass
      AND c.relkind = 'r'
      AND c.relowner <> owner_oid
    ORDER BY c.relname
  LOOP
    EXECUTE format('ALTER TABLE %s OWNER TO outcome_events_owner', part.rel);
  END LOOP;
END
$$;
--> statement-breakpoint

-- ── 5. The daily prunes ─────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION outcome_events_prune()
RETURNS TABLE (event_ids bigint, subject_days bigint, refusals bigint)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  today date := (pg_catalog.now() AT TIME ZONE 'UTC')::date;
  n_ids bigint;
  n_days bigint;
  n_refusals bigint;
BEGIN
  DELETE FROM public.outcome_event_ids
  WHERE occurred_at < pg_catalog.now() - pg_catalog.make_interval(days => 91);
  GET DIAGNOSTICS n_ids = ROW_COUNT;

  DELETE FROM public.outcome_subject_days WHERE day < today - 181;
  GET DIAGNOSTICS n_days = ROW_COUNT;

  DELETE FROM public.outcome_event_refusals
  WHERE hour < pg_catalog.now() - pg_catalog.make_interval(days => 90);
  GET DIAGNOSTICS n_refusals = ROW_COUNT;

  RETURN QUERY SELECT n_ids, n_days, n_refusals;
END
$$;
--> statement-breakpoint

REVOKE ALL ON FUNCTION outcome_events_prune() FROM PUBLIC;
--> statement-breakpoint

GRANT EXECUTE ON FUNCTION outcome_events_prune() TO outcome_events_owner;
--> statement-breakpoint

-- ── 6. The refusal prune's index ────────────────────────────────────────────────────────
CREATE INDEX IF NOT EXISTS "outcome_event_refusals_hour_idx" ON "outcome_event_refusals" ("hour");
--> statement-breakpoint

SET LOCAL lock_timeout TO DEFAULT;
