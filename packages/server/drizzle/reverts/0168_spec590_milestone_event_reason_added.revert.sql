-- spec-590 t-25: revert 0168 — who added a scope change's reason later, and when.
--
-- Run BEFORE 0166's revert (and before 0167's, which precedes it). Drops the two CHECKs
-- and the three columns. The reasons themselves stay on their rows (`reason` is 0166's);
-- only the record of who added them later, and when, is discarded.
--
-- Lock profile: DROP COLUMN is catalogue-only but takes ACCESS EXCLUSIVE on
-- milestone_events, and dropping the FK takes ACCESS EXCLUSIVE on users (its RI triggers
-- go) until COMMIT, so users is unreadable for the file's milliseconds. users is locked
-- first, as in the migration, so a user DELETE (users, then milestone_events) cannot
-- cycle with it.
--
-- One cycle CANNOT be ordered away. A live milestone write INSERTs into milestone_events
-- (ROW EXCLUSIVE) and only then takes ROW SHARE on users for its FK checks. The revert's
-- ACCESS EXCLUSIVE on users blocks that ROW SHARE, while the revert in turn waits on the
-- write's lock on milestone_events. The two orders are opposite whichever table the
-- revert takes first, because ACCESS EXCLUSIVE conflicts with every mode. Postgres's
-- deadlock detection resolves it after deadlock_timeout (1s, under the 5s lock_timeout)
-- by aborting one side: if the revert, nothing is half-done (one transaction) and it is
-- simply run again; if the write, that request fails and its caller retries. lock_timeout
-- bounds every other wait. That is why this file runs only in a quiet window, never
-- against live milestone traffic.
--
-- Then un-record the file so the runner would apply it again:
--   psql "$DATABASE_URL" -c "DELETE FROM manual_migrations WHERE filename = '0168_spec590_milestone_event_reason_added';"

BEGIN;
SET LOCAL lock_timeout = '5s';

LOCK TABLE users IN ACCESS EXCLUSIVE MODE;
ALTER TABLE milestone_events DROP CONSTRAINT IF EXISTS milestone_events_reason_added_on_scope_change;
ALTER TABLE milestone_events DROP CONSTRAINT IF EXISTS milestone_events_reason_added_together;
ALTER TABLE milestone_events DROP COLUMN IF EXISTS reason_added_at;
ALTER TABLE milestone_events DROP COLUMN IF EXISTS reason_added_by_name;
ALTER TABLE milestone_events DROP COLUMN IF EXISTS reason_added_by_user_id;

COMMIT;
