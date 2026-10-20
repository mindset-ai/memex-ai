-- spec-590 t-3 (dec-11; ac-27) — the two per-Memex milestone settings.
--
--   memexes.milestones_enabled  boolean NOT NULL DEFAULT false
--     The only Milestones switch, default off, set by an org admin through
--     PATCH /memexes/:id. Off hides milestones and keeps their data.
--   memexes.milestone_tag_group text NOT NULL DEFAULT 'milestone'
--     The tag group (a tag's `scope` text) whose tags bind milestones (dec-12).
--
-- ── STD-39, LOCK PROFILE ──
--   A file of its own, split out of 0165 on purpose. ADD COLUMN takes ACCESS EXCLUSIVE
--   on memexes, which every request reads to resolve its Memex. In 0165 that request
--   would have come while the transaction already held SHARE ROW EXCLUSIVE on
--   documents, tags and users (its FKs), so an ordinary "read memexes, then write
--   documents" request could deadlock with the deploy. Here the transaction holds
--   NOTHING else: it waits for memexes alone, so no cycle can form.
--   • A constant default is metadata-only on PG 11+: no rewrite, no scan. The lock is
--     held for the two catalogue updates and COMMIT, milliseconds; reads of memexes
--     queue for that long.
--   • lock_timeout bounds the wait (as 0160/0161/0163). ADD COLUMN waits behind every
--     open transaction that has read memexes, and everything after it queues behind
--     the ADD COLUMN, so a 5s cap matters: if traffic holds memexes that long the file
--     fails fast and the next deploy retries. Both statements are IF NOT EXISTS.
--   The e2e cold-template build runs each statement alone in autocommit, where SET
--   LOCAL only warns; each statement is still correct alone.
--
-- RLS posture unchanged [std-36]: memexes is not a tenant table.
--
-- Revert: drizzle/reverts/0166_spec590_memex_milestone_settings.revert.sql.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint

ALTER TABLE "memexes" ADD COLUMN IF NOT EXISTS "milestones_enabled" boolean NOT NULL DEFAULT false;
--> statement-breakpoint

ALTER TABLE "memexes" ADD COLUMN IF NOT EXISTS "milestone_tag_group" text NOT NULL DEFAULT 'milestone';
