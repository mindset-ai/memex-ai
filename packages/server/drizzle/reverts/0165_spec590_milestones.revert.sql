-- spec-590 t-3: revert 0165 — the milestone schema.
--
-- Drops the four milestone tables (their policies, indexes and constraints go with
-- them) and the two memexes columns. Children first: milestone_events,
-- milestone_acs and milestone_assignees reference milestones. This DISCARDS every
-- milestone's fields, assignees, ACs and history; the milestones' documents rows
-- (doc_type 'milestone') are left in place and would need removing by hand. Run it
-- only before any milestone exists, or accept that loss.
--
-- Lock profile: DROP TABLE takes ACCESS EXCLUSIVE on each dropped table and briefly on
-- the parents of its FKs (documents, memexes, tags, users); DROP COLUMN on memexes is
-- catalogue-only but takes ACCESS EXCLUSIVE on memexes, so it runs last. lock_timeout
-- bounds every wait, as in the migration.
--
-- Then un-record the file so the runner would apply it again:
--   psql "$DATABASE_URL" -c "DELETE FROM manual_migrations WHERE filename = '0165_spec590_milestones';"

BEGIN;
SET LOCAL lock_timeout = '5s';

DROP TABLE IF EXISTS milestone_events;
DROP TABLE IF EXISTS milestone_acs;
DROP TABLE IF EXISTS milestone_assignees;
DROP TABLE IF EXISTS milestones;
ALTER TABLE memexes DROP COLUMN IF EXISTS milestone_tag_group;
ALTER TABLE memexes DROP COLUMN IF EXISTS milestones_enabled;

COMMIT;
