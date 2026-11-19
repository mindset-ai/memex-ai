-- spec-629: revert 0185 — memexes.setup_seed_state and setup_seed_claimed_at.
--
-- DEPLOY THE PREVIOUS RELEASE FIRST: the current code selects these columns with every
-- Memex row.
--
-- DISCARDS: which workspace Memexes still await default content. A Memex left pending stops
-- being retried and keeps whatever content it already has.
--
-- Lock profile: DROP COLUMN is catalogue-only; ACCESS EXCLUSIVE on memexes for the instant
-- of the change, one table, lock_timeout bounds the wait.
--
-- Then un-record the file so the runner would apply it again:
--   DELETE FROM manual_migrations WHERE filename = '0185_spec629_memex_setup_seed';

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint

ALTER TABLE "memexes" DROP CONSTRAINT IF EXISTS "memexes_setup_seed_state_valid";
--> statement-breakpoint

ALTER TABLE "memexes" DROP COLUMN IF EXISTS "setup_seed_claimed_at";
--> statement-breakpoint

ALTER TABLE "memexes" DROP COLUMN IF EXISTS "setup_seed_state";
--> statement-breakpoint

SET LOCAL lock_timeout TO DEFAULT;
