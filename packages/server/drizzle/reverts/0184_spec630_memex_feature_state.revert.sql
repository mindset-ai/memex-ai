-- spec-630: revert 0184 — memexes.feature_state.
--
-- DEPLOY THE PREVIOUS RELEASE FIRST: the current code selects this column with every
-- Memex row.
--
-- DISCARDS: every Memex's feature state. Every Memex reads as fully on afterwards.
--
-- Lock profile: DROP COLUMN is catalogue-only; ACCESS EXCLUSIVE on memexes for the instant
-- of the change, one table, lock_timeout bounds the wait.
--
-- Then un-record the file so the runner would apply it again:
--   DELETE FROM manual_migrations WHERE filename = '0184_spec630_memex_feature_state';

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint

ALTER TABLE "memexes" DROP COLUMN IF EXISTS "feature_state";
--> statement-breakpoint

SET LOCAL lock_timeout TO DEFAULT;
