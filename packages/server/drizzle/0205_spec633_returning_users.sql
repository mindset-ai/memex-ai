-- spec-633 — the two facts a returning user's path rests on.
--
-- users.returning_path records which path a user took when classified `returning`: 'setup'
-- (no Spec, so they create a workspace) or 'keep' (they stay in the Memex holding their
-- Specs). NULL for everyone else, so no backfill.
--
-- memexes.replaced_at marks a Personal Memex its owner has left, once it was proven to hold
-- nothing but default content. The row and its data are retained; it only stops being listed.
-- NULL for every existing Memex, so no backfill.
--
-- ── STD-39, LOCK PROFILE ──
--   • ADD COLUMN of a nullable column with no default is catalogue-only.
--   • ADD CONSTRAINT scans users under ACCESS EXCLUSIVE to validate; every row is NULL here
--     and the table is small (the same shape as 0183).
--   • users is locked before memexes, and each lock is bounded by lock_timeout. The e2e
--     cold-template build runs statements in autocommit, where SET LOCAL only warns.
--   • No index: both columns are read from a row already found by its key.
--
-- Neither table is a tenant table, so RLS is unaffected [std-36].
--
-- Revert: drizzle/reverts/0205_spec633_returning_users.revert.sql

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint

ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "returning_path" text;
--> statement-breakpoint

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'users_returning_path_valid'
  ) THEN
    ALTER TABLE "users"
      ADD CONSTRAINT "users_returning_path_valid"
      CHECK ("returning_path" IS NULL OR "returning_path" IN ('setup', 'keep'));
  END IF;
END $$;
--> statement-breakpoint

ALTER TABLE "memexes" ADD COLUMN IF NOT EXISTS "replaced_at" timestamp with time zone;
--> statement-breakpoint

SET LOCAL lock_timeout TO DEFAULT;
