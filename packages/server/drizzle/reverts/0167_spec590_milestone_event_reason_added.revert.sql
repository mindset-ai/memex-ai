-- spec-590 t-25: revert 0167 — who added a scope change's reason later, and when.
--
-- Run BEFORE 0165's revert (and before 0166's, which precedes it). Drops the two CHECKs
-- and the three columns. The reasons themselves stay on their rows (`reason` is 0165's);
-- only the record of who added them later, and when, is discarded.
--
-- Lock profile: DROP COLUMN is catalogue-only but takes ACCESS EXCLUSIVE on
-- milestone_events, and dropping the FK takes ACCESS EXCLUSIVE on users (its RI triggers
-- go) until COMMIT, so users is unreadable for the file's milliseconds. users is locked
-- first, as in the migration, so a user DELETE (users, then milestone_events) cannot
-- cycle with it. lock_timeout bounds every wait. Run it in a quiet window.
--
-- Then un-record the file so the runner would apply it again:
--   psql "$DATABASE_URL" -c "DELETE FROM manual_migrations WHERE filename = '0167_spec590_milestone_event_reason_added';"

BEGIN;
SET LOCAL lock_timeout = '5s';

LOCK TABLE users IN ACCESS EXCLUSIVE MODE;
ALTER TABLE milestone_events DROP CONSTRAINT IF EXISTS milestone_events_reason_added_on_scope_change;
ALTER TABLE milestone_events DROP CONSTRAINT IF EXISTS milestone_events_reason_added_together;
ALTER TABLE milestone_events DROP COLUMN IF EXISTS reason_added_at;
ALTER TABLE milestone_events DROP COLUMN IF EXISTS reason_added_by_name;
ALTER TABLE milestone_events DROP COLUMN IF EXISTS reason_added_by_user_id;

COMMIT;
