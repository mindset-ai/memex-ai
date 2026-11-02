-- spec-608 t-2 / spec-599: revert 0178 — removed milestone ACs, the ac_removed /
-- need_edited / restored history kinds, and archived tags. Run it BEFORE 0177's revert.
--
-- DEPLOY THE PREVIOUS RELEASE FIRST: the current code reads and writes the removal and
-- archive columns, and writes the three new kinds, which the narrower CHECKs below refuse.
--
-- REFUSES TO RUN while any of these exists, because each would either fail a narrower
-- CHECK added VALIDATED below or lose its meaning without a trace:
--   • a milestone AC with status `removed` (the previous release would count it as active);
--   • a milestone_events row of kind ac_removed, need_edited or restored;
--   • an archived tag (dropping archived_at would make it live again in silence).
-- Rolling back after use is therefore a deliberate two-step [per std-26]: count them first
-- (a dry run),
--   psql "$DATABASE_URL" -c "SELECT 'removed acs', count(*) FROM milestone_acs WHERE status = 'removed' UNION ALL SELECT kind, count(*) FROM milestone_events WHERE kind IN ('ac_removed', 'need_edited', 'restored') GROUP BY kind UNION ALL SELECT 'archived tags', count(*) FROM tags WHERE archived_at IS NOT NULL;"
-- then delete or restore them on purpose, knowing what is lost (who removed which AC and
-- why, every need edit and restore in milestone history, which nothing else holds —
-- activity_log is swept after 30 days — and which tags were archived), then run this file.
--
-- The scope-change CHECK goes back to 0176's form (no need_edited). That is safe here, unlike
-- 0176's own revert (spec-603 t-7), because the refusal above guarantees no need_edited row
-- exists, so no row can fail it — on this VALIDATE or on a later SET NULL.
--
-- Lock profile: users SHARE ROW EXCLUSIVE (dropping the two FKs), then ACCESS EXCLUSIVE on
-- milestone_acs, milestone_events and tags — the migration's order — taken first, so no
-- cycle can form with a user DELETE. Column drops are catalogue-only; the three narrower
-- CHECKs are added VALIDATED and scan milestone_acs and milestone_events (page-only tables).
-- DROP INDEX is catalogue-only. lock_timeout bounds every wait.
--
-- Then un-record the file so the runner would apply it again:
--   psql "$DATABASE_URL" -c "DELETE FROM manual_migrations WHERE filename = '0178_spec608_599_milestone_fixes';"

BEGIN;
SET LOCAL lock_timeout = '5s';

LOCK TABLE "users" IN SHARE ROW EXCLUSIVE MODE;
LOCK TABLE "milestone_acs" IN ACCESS EXCLUSIVE MODE;
LOCK TABLE "milestone_events" IN ACCESS EXCLUSIVE MODE;
LOCK TABLE "tags" IN ACCESS EXCLUSIVE MODE;

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM "milestone_acs" WHERE "status" = 'removed')
     OR EXISTS (SELECT 1 FROM "milestone_events" WHERE "kind" IN ('ac_removed', 'need_edited', 'restored'))
     OR EXISTS (SELECT 1 FROM "tags" WHERE "archived_at" IS NOT NULL) THEN
    RAISE EXCEPTION 'removed milestone ACs, ac_removed / need_edited / restored history rows or archived tags still exist: delete or restore them deliberately before reverting 0178'
      USING ERRCODE = 'P0001';
  END IF;
END $$;

-- 3. tags
DROP INDEX IF EXISTS "tags_memex_id_live_idx";
ALTER TABLE "tags" DROP CONSTRAINT IF EXISTS "tags_archived_stamps_only_when_archived";
ALTER TABLE "tags"
  DROP COLUMN IF EXISTS "archived_by_name",
  DROP COLUMN IF EXISTS "archived_by_user_id",
  DROP COLUMN IF EXISTS "archived_at";

-- 2. milestone_events: back to 0176's scope-change CHECK and 0175's eighteen kinds.
ALTER TABLE "milestone_events" DROP CONSTRAINT IF EXISTS "milestone_events_reason_added_on_scope_change";
ALTER TABLE "milestone_events"
  ADD CONSTRAINT "milestone_events_reason_added_on_scope_change"
  CHECK (
    "reason_added_at" IS NULL
    OR ("kind" IN ('spec_joined', 'spec_left', 'spec_archived') AND "reason" IS NOT NULL)
  );
ALTER TABLE "milestone_events" DROP CONSTRAINT IF EXISTS "milestone_events_kind_valid";
ALTER TABLE "milestone_events"
  ADD CONSTRAINT "milestone_events_kind_valid"
  CHECK ("kind" IN (
    'created', 'started', 'stage_changed', 'spec_joined', 'spec_left', 'rank_changed',
    'target_changed', 'owner_changed', 'assignees_changed', 'archived',
    'ac_accepted', 'ac_acceptance_withdrawn', 'spec_archived', 'spec_restored', 'issue_settled',
    'paused', 'unpaused', 'spec_phase_changed'
  ));

-- 1. milestone_acs: back to 0166's one status.
ALTER TABLE "milestone_acs" DROP CONSTRAINT IF EXISTS "milestone_acs_removal_matches_status";
ALTER TABLE "milestone_acs"
  DROP COLUMN IF EXISTS "removal_reason",
  DROP COLUMN IF EXISTS "removed_by_name",
  DROP COLUMN IF EXISTS "removed_by_user_id",
  DROP COLUMN IF EXISTS "removed_at";
ALTER TABLE "milestone_acs" DROP CONSTRAINT IF EXISTS "milestone_acs_status_valid";
ALTER TABLE "milestone_acs"
  ADD CONSTRAINT "milestone_acs_status_valid"
  CHECK ("status" IN ('active'));

COMMIT;
