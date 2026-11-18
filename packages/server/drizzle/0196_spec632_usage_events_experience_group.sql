-- spec-632: usage_events.experience_group, stamped by the insert from users.experience.
--
-- A column rather than a property, so a client value can never collide with it and
-- existing readers of props are unaffected. Existing rows stay NULL: their group at the
-- time was never recorded, and reports read the group from users.
--
-- ── STD-39, LOCK PROFILE ──
--   usage_events is written continuously. ADD COLUMN of a nullable column with no default
--   is catalogue-only: no rewrite, no scan. It takes ACCESS EXCLUSIVE for the instant of
--   the change, one table only, with lock_timeout bounding the wait behind any long
--   transaction. On a timeout, re-run.
--
-- usage_events stays outside tenant RLS by design [per std-35 cl-25].
--
-- Revert: drizzle/reverts/0196_spec632_usage_events_experience_group.revert.sql

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint

ALTER TABLE "usage_events" ADD COLUMN IF NOT EXISTS "experience_group" text;
--> statement-breakpoint

SET LOCAL lock_timeout TO DEFAULT;
