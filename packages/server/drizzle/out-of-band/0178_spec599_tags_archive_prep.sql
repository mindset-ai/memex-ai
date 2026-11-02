-- spec-599 (s-2; ac-20) via spec-608 t-2 — OUT OF BAND. An OPTIMISATION for production,
-- not a prerequisite.
--
-- ⚠ DELIBERATELY OUTSIDE THE MIGRATION RUNNER. apply-hand-migrations.mjs wraps every file
-- in one transaction, and CREATE INDEX CONCURRENTLY cannot run inside a transaction block
-- (0138 / 0141 / 0145's posture). The runner's readdirSync is non-recursive, so a file in
-- out-of-band/ is never picked up automatically.
--
-- ⚠ 0178 DOES NOT DEPEND ON THIS FILE. 0178_spec608_599_milestone_fixes.sql does every step
-- below itself, guarded so each is a no-op once this file has run. Every fresh database
-- (per-worker test DBs, the e2e cold template, a new dev machine) applies 0178 alone. Running
-- this first is what keeps PRODUCTION's tags out of a blocking window; skipping it breaks
-- nothing, it only makes 0178 read the whole of tags under ACCESS EXCLUSIVE.
--
-- WHY. 0178 adds to tags (spec-599: archived tags) a CHECK and a partial index on live
-- tags (see 0178's "THE LIVE-TAG INDEX" for the EXPLAIN that decided it). Validating the CHECK
-- and building the index each read the whole table, and no size is assumed for tags
-- [std-39]. Inside 0178 both would run under the ACCESS EXCLUSIVE its ALTER takes, blocking
-- every tag read (every Spec page) for as long as the table takes to read. Here:
--   1. the three nullable columns and the FK: catalogue-only (no default; an FK on a column
--      just added checks no rows, every value being NULL) — a short ACCESS EXCLUSIVE on tags
--      and SHARE ROW EXCLUSIVE on users, bounded by lock_timeout;
--   2. the CHECK added NOT VALID (catalogue-only, short), then VALIDATEd under SHARE UPDATE
--      EXCLUSIVE, which lets tag reads and writes carry on while it scans;
--   3. the index built CONCURRENTLY, which never blocks reads or writes.
-- The columns are harmless to the running release: it never names them, and a tag it
-- inserts has all three NULL, which the CHECK accepts.
--
-- RUN IT LIKE THIS (int first, then prod), with the deploy proxy up, BEFORE deploying the
-- release that carries 0178:
--
--     psql "$DB_URL" -f packages/server/drizzle/out-of-band/0178_spec599_tags_archive_prep.sql
--
-- THEN CONFIRM the index is VALID — the query at the end prints it. A CONCURRENTLY build that
-- fails (a lock wait timed out, a cancel) leaves an INVALID index behind that nothing uses and
-- nothing complains about; this file drops such a leftover before building, and 0178 refuses
-- to deploy over one. Re-running the file is safe: every step is guarded.

-- ⚠ ON_ERROR_STOP IS LOAD-BEARING: psql's default is to carry on after an error (0145).
\set ON_ERROR_STOP on

SET lock_timeout = '5s';

-- 1. Columns and FK (as 0178 §3). users first, then tags — 0178's order — so no cycle can form
-- with a transaction that writes users and then reads tags.
BEGIN;
LOCK TABLE "users" IN SHARE ROW EXCLUSIVE MODE;
ALTER TABLE "tags"
  ADD COLUMN IF NOT EXISTS "archived_at" timestamptz,
  ADD COLUMN IF NOT EXISTS "archived_by_user_id" uuid
    CONSTRAINT "tags_archived_by_user_id_users_id_fk"
    REFERENCES "users"("id") ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS "archived_by_name" text;
COMMIT;

-- 2. The CHECK, NOT VALID, then VALIDATE under SHARE UPDATE EXCLUSIVE.
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'tags_archived_stamps_only_when_archived' AND conrelid = 'tags'::regclass
  ) THEN
    ALTER TABLE "tags"
      ADD CONSTRAINT "tags_archived_stamps_only_when_archived"
      CHECK ("archived_at" IS NOT NULL OR ("archived_by_user_id" IS NULL AND "archived_by_name" IS NULL)) NOT VALID;
  END IF;
END $$;
ALTER TABLE "tags" VALIDATE CONSTRAINT "tags_archived_stamps_only_when_archived";

-- 3. The index, CONCURRENTLY. A leftover INVALID build from an earlier, interrupted run is
-- dropped first (IF NOT EXISTS would otherwise skip over it).
SELECT format('DROP INDEX CONCURRENTLY IF EXISTS %I', c.relname)
  FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
 WHERE c.relname = 'tags_memex_id_live_idx' AND NOT i.indisvalid
\gexec

-- The build waits for transactions already open on tags to finish; it blocks nobody while
-- it waits, so it is given as long as it needs.
SET lock_timeout = 0;
CREATE INDEX CONCURRENTLY IF NOT EXISTS "tags_memex_id_live_idx"
  ON "tags" ("memex_id") WHERE "archived_at" IS NULL;

-- Confirm: expect one row, valid = t, ending "WHERE (archived_at IS NULL)".
SELECT c.relname, i.indisvalid AS valid, pg_get_indexdef(i.indexrelid) AS def
  FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
 WHERE c.relname = 'tags_memex_id_live_idx';
