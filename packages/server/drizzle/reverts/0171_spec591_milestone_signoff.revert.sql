-- spec-591 t-1: revert 0171 — milestone sign-off and Done. Run 0172's revert first.
-- And before both, 0173's (reverts/0173_spec591_move_doc_covering_links.revert.sql):
-- 0173's move_doc deletes from milestone_ac_specs, which this file drops, so with 0173
-- still in place every Spec move would fail.
--
-- DEPLOY THE PREVIOUS RELEASE FIRST: the current code reads and writes every column and
-- table this drops.
--
-- REFUSES TO RUN while any milestone is in Sign off or Done (the 0175 revert's pattern):
-- move them back to In progress first. The narrower stage CHECK is added VALIDATED. It was
-- NOT VALID before spec-603 t-7 (spec-591 issue-12), which looked harmless but was not:
-- Postgres checks a NOT VALID CHECK on every UPDATE of a row, including the one an
-- ON DELETE SET NULL fires, so a sign_off milestone left behind made deleting its owner
-- fail (23514) and rolled the whole DELETE back.
--
-- The event kinds keep the WIDER CHECK, on purpose: existing ac_accepted /
-- ac_acceptance_withdrawn / spec_archived / spec_restored / issue_settled rows stay as the
-- record of what happened (milestone_events is never swept), and a narrower CHECK over
-- them — valid or not — would fail the SET NULL that deleting their Spec or actor fires.
-- The previous release never writes those kinds, so nothing is lost by keeping it.
--
-- DISCARDS: every covering-Spec link and evidence note (both tables), every AC's
-- exception, and each Done milestone's done_at and frozen record (each completion's
-- record also stands in its stage_changed history row, which stays).
--
-- Lock profile: DROP TABLE takes ACCESS EXCLUSIVE on each dropped table AND on every
-- table its FKs reference (milestone_acs, documents, memexes, users), because dropping a
-- FK removes the parent's RI triggers; those locks are held until COMMIT, so documents,
-- memexes and users are unreadable from the first DROP to the end of this file. The rest
-- is catalogue work on the three small milestone tables, plus the stage CHECK's scan of
-- milestones (small, and locked above). That is milliseconds;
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

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM "milestones" WHERE "stage" IN ('sign_off', 'done')) THEN
    RAISE EXCEPTION 'a milestone is still in sign_off or done: move it back to in_progress before reverting 0171'
      USING ERRCODE = 'P0001';
  END IF;
END $$;

DROP TABLE IF EXISTS "milestone_ac_evidence";
DROP TABLE IF EXISTS "milestone_ac_specs";

ALTER TABLE "milestone_acs" DROP CONSTRAINT IF EXISTS "milestone_acs_id_memex_id_key";
ALTER TABLE "milestone_acs" DROP CONSTRAINT IF EXISTS "milestone_acs_exception_accepted";
ALTER TABLE "milestone_acs" DROP COLUMN IF EXISTS "exception";

-- milestone_events_kind_valid keeps 0171's wider list (see above).

ALTER TABLE "milestones" DROP CONSTRAINT IF EXISTS "milestones_done_iff_stage_done";
ALTER TABLE "milestones" DROP COLUMN IF EXISTS "done_record";
ALTER TABLE "milestones" DROP COLUMN IF EXISTS "done_at";
ALTER TABLE "milestones" DROP CONSTRAINT IF EXISTS "milestones_stage_valid";
ALTER TABLE "milestones"
  ADD CONSTRAINT "milestones_stage_valid"
  CHECK ("stage" IN ('plan', 'in_progress'));

COMMIT;
