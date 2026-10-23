-- spec-591 t-1: revert 0171 — milestone sign-off and Done. Run 0172's revert first.
-- And before both, 0173's (reverts/0173_spec591_move_doc_covering_links.revert.sql):
-- 0173's move_doc deletes from milestone_ac_specs, which this file drops, so with 0173
-- still in place every Spec move would fail.
--
-- DEPLOY THE PREVIOUS RELEASE FIRST: the current code reads and writes every column and
-- table this drops.
--
-- Run it only while no milestone is in Sign off or Done, or move them back to In progress
-- first: the narrower stage CHECK goes back NOT VALID and is deliberately left
-- unvalidated (the 0169 revert's pattern), so it refuses new sign_off / done writes while
-- a row already there stays — a stage the previous release cannot read. The same for the
-- event kinds: the narrower CHECK goes back NOT VALID, and existing ac_accepted /
-- ac_acceptance_withdrawn / spec_archived / spec_restored / issue_settled rows stay as the
-- record of what happened (milestone_events is never swept).
--
-- DISCARDS: every covering-Spec link and evidence note (both tables), every AC's
-- exception, and each Done milestone's done_at and frozen record (each completion's
-- record also stands in its stage_changed history row, which stays).
--
-- Lock profile: DROP TABLE takes ACCESS EXCLUSIVE on each dropped table AND on every
-- table its FKs reference (milestone_acs, documents, memexes, users), because dropping a
-- FK removes the parent's RI triggers; those locks are held until COMMIT, so documents,
-- memexes and users are unreadable from the first DROP to the end of this file. The rest
-- is catalogue work on the three small milestone tables. That is milliseconds;
-- lock_timeout bounds every wait. Run it in a quiet window.
-- Every lock is taken up front, explicitly, in the order live writes take these tables
-- (documents, memexes, users, then milestones, milestone_acs, milestone_events), so the
-- drops below never ask for a lock mid-file that a live write already holds.
--
-- Then un-record the file so the runner would apply it again:
--   psql "$DATABASE_URL" -c "DELETE FROM manual_migrations WHERE filename = '0171_spec591_milestone_signoff';"

BEGIN;
SET LOCAL lock_timeout = '5s';

LOCK TABLE "documents", "memexes", "users" IN ACCESS EXCLUSIVE MODE;
LOCK TABLE "milestones", "milestone_acs", "milestone_events" IN ACCESS EXCLUSIVE MODE;

DROP TABLE IF EXISTS "milestone_ac_evidence";
DROP TABLE IF EXISTS "milestone_ac_specs";

ALTER TABLE "milestone_acs" DROP CONSTRAINT IF EXISTS "milestone_acs_id_memex_id_key";
ALTER TABLE "milestone_acs" DROP CONSTRAINT IF EXISTS "milestone_acs_exception_accepted";
ALTER TABLE "milestone_acs" DROP COLUMN IF EXISTS "exception";

ALTER TABLE "milestone_events" DROP CONSTRAINT IF EXISTS "milestone_events_kind_valid";
ALTER TABLE "milestone_events"
  ADD CONSTRAINT "milestone_events_kind_valid"
  CHECK ("kind" IN (
    'created', 'started', 'stage_changed', 'spec_joined', 'spec_left', 'rank_changed',
    'target_changed', 'owner_changed', 'assignees_changed', 'archived'
  )) NOT VALID;

ALTER TABLE "milestones" DROP CONSTRAINT IF EXISTS "milestones_done_iff_stage_done";
ALTER TABLE "milestones" DROP COLUMN IF EXISTS "done_record";
ALTER TABLE "milestones" DROP COLUMN IF EXISTS "done_at";
ALTER TABLE "milestones" DROP CONSTRAINT IF EXISTS "milestones_stage_valid";
ALTER TABLE "milestones"
  ADD CONSTRAINT "milestones_stage_valid"
  CHECK ("stage" IN ('plan', 'in_progress')) NOT VALID;

COMMIT;
