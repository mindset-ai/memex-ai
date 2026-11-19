-- spec-634: revert 0210 — users.getting_started_hidden_at.
--
-- DEPLOY THE PREVIOUS RELEASE FIRST: the current code selects this column with every user row.
--
-- DISCARDS: who chose "Hide Getting Started". Under the current code everyone who hid it
-- would see it again; under the previous release nothing reads it.
--
-- Lock profile: DROP COLUMN is catalogue-only; ACCESS EXCLUSIVE on users for the instant of
-- the change, lock_timeout bounds the wait.
--
-- Then un-record the file so the runner would apply it again:
--   DELETE FROM manual_migrations WHERE filename = '0210_spec634_getting_started_hidden';

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint

ALTER TABLE "users" DROP COLUMN IF EXISTS "getting_started_hidden_at";
--> statement-breakpoint

SET LOCAL lock_timeout TO DEFAULT;
