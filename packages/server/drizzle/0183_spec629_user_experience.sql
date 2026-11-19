-- spec-629 — users.experience: the server-owned new-experience classification.
--
-- 'new', 'returning' or 'invited'. NULL means an existing user, so no backfill: nobody's
-- experience changes because of this file. Nothing writes the column yet.
--
-- ── STD-39, LOCK PROFILE ──
--   A file of its own, split from 0184 on purpose. Every authenticated request reads
--   users and memexes, so one transaction holding ACCESS EXCLUSIVE on one while waiting
--   for the other could deadlock with a request. Here the transaction holds users alone.
--   • ADD COLUMN of a nullable column with no default is catalogue-only.
--   • ADD CONSTRAINT scans users under that lock to validate; every row is NULL here and
--     the table is small (the same shape as 0155).
--   • lock_timeout bounds the wait: the file fails fast and whole, and the next deploy
--     retries it. The e2e cold-template build runs statements in autocommit, where SET
--     LOCAL only warns; each statement is correct alone.
--
-- users is global, not a tenant table, so RLS is unaffected [std-36].
--
-- Revert: drizzle/reverts/0183_spec629_user_experience.revert.sql

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint

ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "experience" text;
--> statement-breakpoint

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'users_experience_valid'
  ) THEN
    ALTER TABLE "users"
      ADD CONSTRAINT "users_experience_valid"
      CHECK ("experience" IS NULL OR "experience" IN ('new', 'returning', 'invited'));
  END IF;
END $$;
--> statement-breakpoint

SET LOCAL lock_timeout TO DEFAULT;
