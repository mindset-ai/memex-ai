-- spec-592 t-1: revert 0175 — the pause and Spec-phase kinds of milestone_events.
-- Run 0176's revert first (reverts/0176_spec593_reason_channel.revert.sql).
--
-- DEPLOY THE PREVIOUS RELEASE FIRST: the current code writes `paused`, `unpaused` and
-- `spec_phase_changed` rows, which the narrower CHECK below refuses.
--
-- REFUSES TO RUN while any row of the three kinds exists: the narrower kind CHECK is added
-- VALIDATED, and such a row would fail it. Rolling back after use is therefore a deliberate
-- two-step [per std-26]: count them first (a dry run),
--   psql "$DATABASE_URL" -c "SELECT kind, count(*) FROM milestone_events WHERE kind IN ('paused', 'unpaused', 'spec_phase_changed') GROUP BY kind;"
-- then delete them on purpose, knowing what is lost (every milestone's pause history and
-- every member Spec's recorded phase changes, which nothing else holds: activity_log is
-- swept after 30 days), then run this file. A milestone still paused keeps its
-- documents.paused_at; the previous release reads it as not paused.
--
-- Lock profile: catalogue work plus the CHECK's scan, all on milestone_events alone, under
-- ACCESS EXCLUSIVE taken first, so no other table is involved and no cycle can form. The
-- table is small and page-only; lock_timeout bounds the wait.
--
-- Then un-record the file so the runner would apply it again:
--   psql "$DATABASE_URL" -c "DELETE FROM manual_migrations WHERE filename = '0175_spec592_milestone_pause_phase';"

BEGIN;
SET LOCAL lock_timeout = '5s';

LOCK TABLE "milestone_events" IN ACCESS EXCLUSIVE MODE;

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM "milestone_events" WHERE "kind" IN ('paused', 'unpaused', 'spec_phase_changed')) THEN
    RAISE EXCEPTION 'milestone_events still holds paused / unpaused / spec_phase_changed rows: delete them deliberately before reverting 0175'
      USING ERRCODE = 'P0001';
  END IF;
END $$;

ALTER TABLE "milestone_events" DROP CONSTRAINT IF EXISTS "milestone_events_phase_change_names_its_spec";
ALTER TABLE "milestone_events" DROP CONSTRAINT IF EXISTS "milestone_events_pause_has_reason";
ALTER TABLE "milestone_events" DROP CONSTRAINT IF EXISTS "milestone_events_kind_valid";
ALTER TABLE "milestone_events"
  ADD CONSTRAINT "milestone_events_kind_valid"
  CHECK ("kind" IN (
    'created', 'started', 'stage_changed', 'spec_joined', 'spec_left', 'rank_changed',
    'target_changed', 'owner_changed', 'assignees_changed', 'archived',
    'ac_accepted', 'ac_acceptance_withdrawn', 'spec_archived', 'spec_restored', 'issue_settled'
  ));

COMMIT;
