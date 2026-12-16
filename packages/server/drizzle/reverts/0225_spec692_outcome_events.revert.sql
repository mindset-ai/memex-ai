-- spec-692: revert 0225 — the Outcome events store, the measure on a behaviour and the
-- kind of a sending key.
--
-- DEPLOY THE PREVIOUS RELEASE FIRST: the current code reads memex_emission_keys.kind on
-- every key check and the measure columns on every read of a behaviour.
--
-- DISCARDS, for good: every raw Outcome event, every stored daily and window count, every
-- recorded refusal, and every measure set on a behaviour (event key, target, window and
-- who changed them). Sending keys of kind 'outcome_events' are REVOKED first, not deleted:
-- with the column gone a surviving one would read as a test-result key and be accepted by
-- /api/test-events (spec-692 ac-4).
--
-- Lock profile: ACCESS EXCLUSIVE on milestone_acs and memex_emission_keys for catalogue
-- changes only (DROP COLUMN rewrites nothing), and on the tables being dropped;
-- lock_timeout bounds every wait.
--
-- Then un-record the file so the runner would apply it again:
--   DELETE FROM manual_migrations WHERE filename = '0225_spec692_outcome_events';

SET LOCAL lock_timeout = '3s';
--> statement-breakpoint

DROP FUNCTION IF EXISTS outcome_events_backlog(integer);
--> statement-breakpoint

DROP TABLE IF EXISTS "outcome_event_refusals";
--> statement-breakpoint
DROP TABLE IF EXISTS "outcome_window_counts";
--> statement-breakpoint
DROP TABLE IF EXISTS "outcome_daily_counts";
--> statement-breakpoint
DROP TABLE IF EXISTS "outcome_subject_days";
--> statement-breakpoint
DROP TABLE IF EXISTS "outcome_event_ids";
--> statement-breakpoint
-- Dropping the parent drops every partition with it.
DROP TABLE IF EXISTS "outcome_events";
--> statement-breakpoint

UPDATE "memex_emission_keys"
  SET "revoked_at" = now()
  WHERE "kind" = 'outcome_events' AND "revoked_at" IS NULL;
--> statement-breakpoint

ALTER TABLE "memex_emission_keys"
  DROP CONSTRAINT IF EXISTS "memex_emission_keys_kind_valid",
  DROP COLUMN IF EXISTS "kind";
--> statement-breakpoint

DROP INDEX IF EXISTS "milestone_acs_measure_event_key_key";
--> statement-breakpoint

ALTER TABLE "milestone_acs"
  DROP CONSTRAINT IF EXISTS "milestone_acs_measure_valid",
  DROP CONSTRAINT IF EXISTS "milestone_acs_measure_complete",
  DROP CONSTRAINT IF EXISTS "milestone_acs_measure_changed_by_user_id_users_id_fk",
  DROP COLUMN IF EXISTS "measure_event_key",
  DROP COLUMN IF EXISTS "measure_target",
  DROP COLUMN IF EXISTS "measure_window_days",
  DROP COLUMN IF EXISTS "measure_changed_at",
  DROP COLUMN IF EXISTS "measure_changed_by_user_id",
  DROP COLUMN IF EXISTS "measure_changed_by_name",
  DROP COLUMN IF EXISTS "measure_change_reason";
--> statement-breakpoint

SET LOCAL lock_timeout TO DEFAULT;
