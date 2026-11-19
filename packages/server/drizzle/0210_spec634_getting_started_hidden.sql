-- spec-634 issue-12 — users.getting_started_hidden_at: when this person chose "Hide Getting
-- Started". NULL means they have not, so no backfill and nobody's sidebar changes because of
-- this file. Per person by construction: it sits on the user row, never on a Memex.
--
-- ── STD-39, LOCK PROFILE ──
--   • ADD COLUMN of a nullable column with no default is catalogue-only: ACCESS EXCLUSIVE
--     on users for an instant, no rewrite and no scan.
--   • lock_timeout bounds the wait, so the file fails fast and whole, and the next deploy
--     retries it. The e2e cold-template build runs statements in autocommit, where SET
--     LOCAL only warns; each statement is correct alone.
--   • No index: the column is read from a row already found by its key, and written by key.
--
-- users is global, not a tenant table, so RLS is unaffected [std-36].
--
-- Revert: drizzle/reverts/0210_spec634_getting_started_hidden.revert.sql

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint

ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "getting_started_hidden_at" timestamp with time zone;
--> statement-breakpoint

SET LOCAL lock_timeout TO DEFAULT;
