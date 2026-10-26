-- spec-593 (written by spec-592 t-1): revert 0176 — the reason's own channel, and reasons
-- on archives. Run it BEFORE 0175's revert.
--
-- DEPLOY THE PREVIOUS RELEASE FIRST: the current code writes reason_added_channel on every
-- reason it adds, and adds reasons to spec_archived rows.
--
-- DISCARDS: every recorded reason channel (whether a reason came from the page or from a
-- coding agent). The reasons themselves, and their who and when (0168), stay on their rows.
--
-- The scope-change CHECK keeps 0176's WIDER form (reasons allowed on spec_archived), on
-- purpose (spec-603 t-7, spec-593 issue-1): an archive already given a reason keeps it as
-- the record of what happened (milestone_events is never swept), and a narrower CHECK over
-- it — even NOT VALID, which Postgres still checks on every UPDATE of the row — would fail
-- the SET NULL that deleting its Spec or actor fires (23514), rolling the DELETE back. The
-- previous release never adds a reason to an archive, so nothing is lost by keeping it.
--
-- Lock profile: catalogue work on milestone_events alone, under ACCESS EXCLUSIVE taken
-- first (DROP COLUMN is catalogue-only; no CHECK is added, so nothing is scanned).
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

-- milestone_events_reason_added_on_scope_change keeps 0176's wider form (see above).

COMMIT;
