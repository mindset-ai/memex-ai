-- spec-590 t-3: revert 0167 — the two per-Memex milestone settings.
--
-- Run BEFORE 0166's revert. Dropping the columns discards every Memex's Milestones
-- switch and tag group.
--
-- Lock profile: DROP COLUMN is catalogue-only but takes ACCESS EXCLUSIVE on memexes,
-- which every request reads, until COMMIT. The transaction holds nothing else, and
-- lock_timeout bounds the wait.
--
-- Then un-record the file so the runner would apply it again:
--   psql "$DATABASE_URL" -c "DELETE FROM manual_migrations WHERE filename = '0167_spec590_memex_milestone_settings';"

BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE memexes DROP COLUMN IF EXISTS milestone_tag_group;
ALTER TABLE memexes DROP COLUMN IF EXISTS milestones_enabled;

COMMIT;
