-- spec-629: revert 0183 — users.experience.
--
-- DEPLOY THE PREVIOUS RELEASE FIRST: the current code reads this column on every session.
--
-- DISCARDS: every user's classification. Everyone reads as an existing user afterwards.
--
-- Lock profile: DROP COLUMN (and its CHECK) is catalogue-only; ACCESS EXCLUSIVE on users
-- for the instant of the change, one table, lock_timeout bounds the wait.
--
-- Then un-record the file so the runner would apply it again:
--   DELETE FROM manual_migrations WHERE filename = '0183_spec629_user_experience';

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint

ALTER TABLE "users" DROP COLUMN IF EXISTS "experience";
--> statement-breakpoint

SET LOCAL lock_timeout TO DEFAULT;
