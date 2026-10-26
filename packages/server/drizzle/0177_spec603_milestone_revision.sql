-- spec-603 t-4 (dec-1; spec-590 issue-13) — a milestone's revision.
--
--   milestones.revision integer NOT NULL DEFAULT 0
--     Bumped by every milestone update that changes something (services/milestones/
--     update.ts). An update may carry the revision it was built on (expectedRevision);
--     a stale one is refused with 409, so a whole-list write of references or assignees
--     can no longer erase another person's change in silence. An integer, not a
--     timestamp: a JS Date round-trip keeps milliseconds, Postgres microseconds, and an
--     equality check across the two would fail at random.
--
-- ── STD-39, LOCK PROFILE ──
--   ADD COLUMN takes ACCESS EXCLUSIVE on milestones, a small table read by the milestone
--   pages and the list. A constant default is metadata-only on PG 11+: no rewrite, no scan;
--   the lock is held for the catalogue update and COMMIT, milliseconds. The transaction
--   holds nothing else, so no cycle can form. No backfill: every existing row reads 0.
--   lock_timeout bounds the wait (as 0167): if a long transaction holds milestones the file
--   fails fast and the next deploy retries. IF NOT EXISTS makes it re-runnable.
--   The e2e cold-template build runs each statement alone in autocommit, where SET LOCAL
--   only warns; the ALTER is still correct alone.
--
-- RLS posture unchanged [std-36]: milestones already has ENABLE + the memex_id policy.
--
-- Revert: drizzle/reverts/0177_spec603_milestone_revision.revert.sql.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint

ALTER TABLE "milestones" ADD COLUMN IF NOT EXISTS "revision" integer NOT NULL DEFAULT 0;
