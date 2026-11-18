-- spec-633: revert 0205 — users.returning_path and memexes.replaced_at.
--
-- DEPLOY THE PREVIOUS RELEASE FIRST: the current code selects these columns with every user
-- and Memex row.
--
-- DISCARDS: which path each returning user took, and which Personal Memexes were left. Every
-- retained Personal Memex becomes visible to its owner again; none of its data is affected.
--
-- Lock profile: DROP COLUMN is catalogue-only; ACCESS EXCLUSIVE for the instant of each
-- change, users before memexes, lock_timeout bounds the wait.
--
-- Then un-record the file so the runner would apply it again:
--   DELETE FROM manual_migrations WHERE filename = '0205_spec633_returning_users';

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint

ALTER TABLE "users" DROP CONSTRAINT IF EXISTS "users_returning_path_valid";
--> statement-breakpoint

ALTER TABLE "users" DROP COLUMN IF EXISTS "returning_path";
--> statement-breakpoint

ALTER TABLE "memexes" DROP COLUMN IF EXISTS "replaced_at";
--> statement-breakpoint

SET LOCAL lock_timeout TO DEFAULT;
