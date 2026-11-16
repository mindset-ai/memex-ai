-- spec-590 t-3: revert 0166 — the milestone tables. Run 0172's and 0171's reverts first
-- (spec-591: 0171's tables reference milestone_acs), then 0167's.
--
-- Drops the four milestone tables (their policies, indexes and constraints go with
-- them). Children first: milestone_events, milestone_acs and milestone_assignees
-- reference milestones. This DISCARDS every milestone's fields, assignees, ACs and
-- history; the milestones' documents rows (doc_type 'milestone') are left in place and
-- would need removing by hand. Run it only before any milestone exists, or accept that
-- loss.
--
-- Lock profile: DROP TABLE takes ACCESS EXCLUSIVE on each dropped table AND on every
-- table its FKs reference (documents, memexes, tags, users), because dropping a FK
-- removes the parent's RI triggers. Those locks are held until COMMIT, so documents,
-- memexes, tags and users are unreadable from the first DROP to the end of this file.
-- The drops are catalogue work, so that is milliseconds; lock_timeout bounds every
-- wait, as in the migration. Run it in a quiet window.
--
-- Then un-record the file so the runner would apply it again:
--   psql "$DATABASE_URL" -c "DELETE FROM manual_migrations WHERE filename = '0166_spec590_milestones';"

BEGIN;
SET LOCAL lock_timeout = '5s';

DROP TABLE IF EXISTS milestone_events;
DROP TABLE IF EXISTS milestone_acs;
DROP TABLE IF EXISTS milestone_assignees;
DROP TABLE IF EXISTS milestones;

COMMIT;
