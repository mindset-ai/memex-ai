-- spec-593 (written by spec-592 t-1): revert 0176 — the reason's own channel, and reasons
-- on archives. Run it BEFORE 0175's revert.
--
-- DEPLOY THE PREVIOUS RELEASE FIRST: the current code writes reason_added_channel on every
-- reason it adds, and adds reasons to spec_archived rows.
--
-- DISCARDS: every recorded reason channel (whether a reason came from the page or from a
-- coding agent). The reasons themselves, and their who and when (0168), stay on their rows.
--
-- The narrower scope-change CHECK goes back NOT VALID and is deliberately left
-- unvalidated (the 0169 / 0171 revert pattern): it refuses a NEW reason on a spec_archived
-- row, while an archive already given one keeps it, as the record of what happened
-- (milestone_events is never swept).
--
-- Lock profile: catalogue work on milestone_events alone, under ACCESS EXCLUSIVE taken
-- first (DROP COLUMN is catalogue-only; no CHECK here is validated, so nothing is scanned).
-- No other table is involved, so no cycle can form; lock_timeout bounds the wait.
--
-- Then un-record the file so the runner would apply it again:
--   psql "$DATABASE_URL" -c "DELETE FROM manual_migrations WHERE filename = '0176_spec593_reason_channel';"

BEGIN;
SET LOCAL lock_timeout = '5s';

LOCK TABLE "milestone_events" IN ACCESS EXCLUSIVE MODE;

ALTER TABLE "milestone_events" DROP CONSTRAINT IF EXISTS "milestone_events_reason_added_channel_with_reason";
ALTER TABLE "milestone_events" DROP CONSTRAINT IF EXISTS "milestone_events_reason_added_channel_valid";
ALTER TABLE "milestone_events" DROP COLUMN IF EXISTS "reason_added_channel";

ALTER TABLE "milestone_events" DROP CONSTRAINT IF EXISTS "milestone_events_reason_added_on_scope_change";
ALTER TABLE "milestone_events"
  ADD CONSTRAINT "milestone_events_reason_added_on_scope_change"
  CHECK (
    "reason_added_at" IS NULL
    OR ("kind" IN ('spec_joined', 'spec_left') AND "reason" IS NOT NULL)
  ) NOT VALID;

COMMIT;
