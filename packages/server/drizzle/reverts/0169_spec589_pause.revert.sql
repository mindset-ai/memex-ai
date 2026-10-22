-- spec-589 t-1: revert 0169 + 0170 — documents.paused_at and the three pause kinds.
--
-- DEPLOY THE PREVIOUS RELEASE FIRST. The current code selects and writes paused_at
-- (listDocs, the pause services, every full-row document read), so dropping the column
-- under it breaks those paths. Roll the service back, then run this.
--
-- Dropping the column un-pauses every paused Spec and milestone. The journal rows are
-- KEPT: spec_lifecycle_events is write-once (spec-566 dec-3), so this revert deletes
-- nothing from it. The narrower kind CHECK goes back NOT VALID and is deliberately left
-- unvalidated: it refuses new pause rows, while existing 'paused' / 'unpaused' /
-- 'pause_overridden' rows stay as the record of what happened. Re-applying 0169 + 0170
-- widens it again and validates.
--
-- Then un-record both files so the runner would apply them again:
--   psql "$DATABASE_URL" -c "DELETE FROM manual_migrations WHERE filename IN ('0169_spec589_pause', '0170_spec589_pause_validate');"

BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE "documents" DROP COLUMN IF EXISTS "paused_at";

ALTER TABLE "spec_lifecycle_events" DROP CONSTRAINT IF EXISTS "spec_lifecycle_events_kind_valid";
ALTER TABLE "spec_lifecycle_events"
  ADD CONSTRAINT "spec_lifecycle_events_kind_valid"
  CHECK ("kind" IN (
    'test_retired', 'ac_status_changed', 'gate_overridden', 'spec_reopened',
    'ac_statement_revised'
  )) NOT VALID;

COMMIT;
