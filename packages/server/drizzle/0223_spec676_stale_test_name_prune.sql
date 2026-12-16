-- spec-676 t-4 (dec-2; ac-16, ac-17) — what the stale-test-name prune needs in the database:
-- a table for its run records, and a role narrow enough to hand to a scheduled job.
--
-- THE JOB. packages/server/scripts/prune-stale-test-names.mjs deletes a test_event_latest
-- row when its test last reported more than 30 days ago and another row with the same
-- memex_id and subject_ref reported within 30 days. Nothing removed such rows before, so a
-- renamed or deleted test held its criterion red for good (dec-2's prod measurement).
--
-- WHAT THIS FILE ADDS
--   1. test_name_prune_runs — one row per real run: when, the rule (rule_days, cutoff), how
--      many rows were eligible and how many were removed, in total and per Memex. The job
--      inserts the row before its first delete and updates it in the SAME transaction as
--      each batch, so the record can never say less than was deleted.
--   2. NOLOGIN role test_name_pruner, holding exactly:
--        SELECT, DELETE          on test_event_latest
--        UPDATE (run_count)      on test_event_latest — one column, see below
--        SELECT, INSERT, UPDATE  on test_name_prune_runs
--      It owns nothing and is a member of nothing. The job's login is granted it by an
--      operator (WITH INHERIT FALSE, SET TRUE), and the script SET ROLEs to it.
--   3. Takes INSERT/UPDATE/DELETE/TRUNCATE on the record table away from memex_app, which
--      0081's default privileges would otherwise give it: the request path may read the
--      record and must not be able to rewrite it.
--
-- WHY UPDATE ON ONE COLUMN. The job picks its candidates with SELECT … FOR UPDATE SKIP
-- LOCKED, so it never waits on (or deadlocks with) a row an emission is writing. Postgres
-- requires UPDATE privilege on at least one column for any row-locking clause; DELETE alone
-- is refused ("permission denied", measured on pg16). run_count is the column that decides
-- nothing: no verdict, tenancy or timestamp is derived from it. The job never updates it.
--
-- WHY A NEW TABLE, NOT THE PARTITION JOB'S RUN RECORD. That record is
-- COMMENT ON TABLE public.test_events: one value, overwritten each run, writable only by the
-- table's owner, and read by the canary as "when did partition maintenance last run". It
-- cannot hold a history, and per-Memex counts in it would change what the canary reads.
-- spec_lifecycle_events (the receipt ac_discontinue_events writes) is one row per retired
-- test, per tenant, attributed to a person: the first prod run here removes about 230,000
-- names, and a quarter of a million journal rows saying "a job did this" would bury the
-- acts that journal exists to keep.
--
-- WHY A NEW ROLE, NOT test_events_owner. spec-622 gave the scheduled job's login one role,
-- which owns test_events and can touch no other table (its ac-10, tested), and its integrity
-- check treats any other table that role owns as an orphan and fails the run. Widening it
-- would break both. A second role keeps each one's reach readable from its name.
--
-- RLS [per std-36]. test_event_latest has no row security today (relrowsecurity = false,
-- read from a freshly migrated database on 2026-12-10), although it carries memex_id — a
-- gap against std-36 cl-1 that predates this Spec and is not changed here. So plain grants
-- are enough for a non-owner to see every tenant's rows, which this job must: it is an
-- owner-bypass-class path (cl-24), run by a maintenance identity, never by memex_app, and
-- memex_app is not made a member. If row security is ever enabled on the table, this role
-- would silently see nothing; the script checks for that and refuses rather than report a
-- clean run that pruned nothing.
-- test_name_prune_runs has no memex_id column and no row security: it is one row per run
-- across all tenants, like mcp_tool_calls. Its per-Memex counts are keyed by Memex id only.
--
-- ── NO INDEX, ON PURPOSE [per std-39] ───────────────────────────────────────────────────
-- test_event_latest has one index, its primary key (subject_ref, test_identifier). The
-- (memex_id, subject_ref) index of out-of-band/0138 is applied by hand and may or may not
-- exist in a given environment, so the job's statements are written not to need it.
--   • Finding the stale rows means filtering on latest_run_at. An index on that column
--     would be the wrong trade: every emission UPDATEs latest_run_at, the column is in no
--     index today, and that is what lets those updates be HOT (0138 measured ~23.5M
--     lifetime updates against ~195k inserts). Indexing it would make every emission pay
--     an index write so that one job a day can skip a scan.
--   • The scan is small. The whole table is ~377k rows / 346 MB on prod, most of it rows
--     this job removes. A batch is a sequential scan that stops once it has 5,000
--     candidates, each checked by a primary-key probe on subject_ref, and the delete finds
--     its rows by primary key. Measured on pg16 on a table of prod's size (376,684 rows,
--     229,367 eligible): a batch takes 0.1–0.6 s and the per-Memex count 100 ms. The plans
--     and figures are in the script header and the Spec.
--   • Growth: the record table gains one small row per run — a few hundred a year.
--
-- ── LOCKS [per std-39] ──────────────────────────────────────────────────────────────────
--   • CREATE TABLE of a new table touches no existing table.
--   • GRANT / REVOKE are catalogue-only and take NO lock on the table they name. Measured on
--     pg16 on 2026-12-10: with another session holding ACCESS EXCLUSIVE on
--     test_event_latest, `GRANT SELECT, DELETE ON test_event_latest TO …` returned in 10 ms.
--     So this file cannot queue behind, or in front of, an emission upsert, and it needs no
--     explicit LOCK TABLE (the test_events lock-order guards concern explicit locks only).
--   • CREATE ROLE is cluster-wide: every per-worker test database on one local cluster runs
--     this file against the same role, so it tolerates the role already existing, and it
--     ASSERTS an existing role's attributes rather than altering them (on Cloud SQL
--     `postgres` is not a superuser and may not touch some attributes at all).
--
-- Revert: drizzle/reverts/0223_spec676_stale_test_name_prune.revert.sql

SET LOCAL lock_timeout = '3s';
--> statement-breakpoint

-- ── 1. The run record ───────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS test_name_prune_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- The database clock read the cutoff was computed from: WHEN the run happened.
  started_at timestamptz NOT NULL,
  -- Advanced with every batch; NULL only between the insert and the first update.
  finished_at timestamptz,
  -- 'running' is what a run that was killed leaves behind, with the counts it had reached.
  status text NOT NULL,
  -- The rule applied: rows silent for more than rule_days, i.e. latest_run_at < cutoff.
  rule_days integer NOT NULL,
  cutoff timestamptz NOT NULL,
  batch_size integer NOT NULL,
  max_batches integer NOT NULL,
  batches integer NOT NULL DEFAULT 0,
  -- What matched the rule when the run started.
  eligible_total integer NOT NULL,
  eligible_by_memex jsonb NOT NULL DEFAULT '{}'::jsonb,
  -- What was actually removed: {"<memex uuid>": rows}. Ids only, never a name.
  removed_total integer NOT NULL DEFAULT 0,
  removed_by_memex jsonb NOT NULL DEFAULT '{}'::jsonb,
  -- True when the run stopped at max_batches with rows still eligible.
  ceiling_reached boolean NOT NULL DEFAULT false,
  ran_as text NOT NULL,
  error text,
  CONSTRAINT test_name_prune_runs_status_valid CHECK (status IN ('running', 'ok', 'failed'))
);
--> statement-breakpoint

-- ── 2. The role ─────────────────────────────────────────────────────────────────────────
DO $$
DECLARE
  r pg_roles%ROWTYPE;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'test_name_pruner') THEN
    BEGIN
      CREATE ROLE test_name_pruner NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOREPLICATION;
    EXCEPTION
      -- Another database on the same cluster created it between our check and our CREATE.
      WHEN duplicate_object OR unique_violation THEN NULL;
    END;
  END IF;

  SELECT * INTO r FROM pg_roles WHERE rolname = 'test_name_pruner';
  IF r.rolcanlogin OR r.rolsuper OR r.rolbypassrls OR r.rolcreaterole OR r.rolcreatedb OR r.rolreplication THEN
    RAISE EXCEPTION
      'test_name_pruner exists with attributes it must not have (login=%, super=%, bypassrls=%, createrole=%, createdb=%, replication=%) — fix the role by hand; this migration will not widen or silently accept it',
      r.rolcanlogin, r.rolsuper, r.rolbypassrls, r.rolcreaterole, r.rolcreatedb, r.rolreplication;
  END IF;
END
$$;
--> statement-breakpoint

-- The migration user may SET ROLE to it (so a run made on the owner connection acts with the
-- same narrow reach as the scheduled job) but does not inherit it: it needs nothing from it.
GRANT test_name_pruner TO CURRENT_USER WITH INHERIT FALSE, SET TRUE;
--> statement-breakpoint

GRANT SELECT, DELETE, UPDATE (run_count) ON test_event_latest TO test_name_pruner;
--> statement-breakpoint

GRANT SELECT, INSERT, UPDATE ON test_name_prune_runs TO test_name_pruner;
--> statement-breakpoint

-- ── 3. The request path reads the record; it does not write it ──────────────────────────
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'memex_app') THEN
    REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON test_name_prune_runs FROM memex_app;
    GRANT SELECT ON test_name_prune_runs TO memex_app;
  END IF;
END
$$;
--> statement-breakpoint

SET LOCAL lock_timeout TO DEFAULT;
