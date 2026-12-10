-- Reverts 0223_spec676_stale_test_name_prune.sql.
--
-- ⚠ This drops every prune run record. They are the only account of what the job removed:
-- export them first if they should survive (SELECT * FROM test_name_prune_runs).
-- It does NOT bring back the test_event_latest rows the job deleted; nothing can. A test
-- that reports again gets a new row at its next emission.
--
-- Before running this:
--   • pause or delete the scheduled prune job, and take the step out of deploy.sh, so
--     nothing runs the script against a schema without its table;
--   • revoke the role from every login it was granted to, e.g.
--       REVOKE test_name_pruner FROM "partition_maint";
--
-- The role is cluster-wide. DROP ROLE fails while any database on the cluster still grants
-- it something, which is the right failure on a shared local cluster: the role then stays,
-- holding nothing in this database.
--
-- Then un-record the file so the runner would apply it again:
--   DELETE FROM manual_migrations WHERE filename = '0223_spec676_stale_test_name_prune';

SET LOCAL lock_timeout = '3s';
--> statement-breakpoint

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'test_name_pruner') THEN
    REVOKE ALL ON test_event_latest FROM test_name_pruner;
    IF to_regclass('public.test_name_prune_runs') IS NOT NULL THEN
      REVOKE ALL ON test_name_prune_runs FROM test_name_pruner;
    END IF;
  END IF;
END
$$;
--> statement-breakpoint

DROP TABLE IF EXISTS test_name_prune_runs;
--> statement-breakpoint

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'test_name_pruner') THEN
    BEGIN
      DROP ROLE test_name_pruner;
    EXCEPTION
      WHEN dependent_objects_still_exist THEN
        RAISE NOTICE 'test_name_pruner still holds grants in another database on this cluster — left in place';
    END;
  END IF;
END
$$;
