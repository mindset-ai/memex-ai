-- spec-603 t-4: revert 0177 — a milestone's revision.
--
-- Deploy the code that no longer reads or writes milestones.revision FIRST: a running
-- server that still selects it would fail every milestone read once it is gone.
-- Dropping it loses only the counters; nothing else depends on them.
--
-- Lock profile: DROP COLUMN is catalogue-only but takes ACCESS EXCLUSIVE on milestones
-- until COMMIT. The transaction holds nothing else, and lock_timeout bounds the wait.
--
-- Then un-record the file so the runner would apply it again:
--   psql "$DATABASE_URL" -c "DELETE FROM manual_migrations WHERE filename = '0177_spec603_milestone_revision';"

BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE milestones DROP COLUMN IF EXISTS revision;

COMMIT;
