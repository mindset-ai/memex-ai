-- spec-692: revert 0226 — retention for the Outcome events store.
--
-- DEPLOY THE PREVIOUS RELEASE FIRST: the current partition job sets role to
-- outcome_events_owner and calls outcome_events_prune().
--
-- Gives outcome_events and every partition back to the migration user, moves the
-- partitions the job made in outcome_events_partitions back to public (so 0225's revert can
-- drop them through the parent), and drops the prune function, the index, the schema and
-- the role. DISCARDS nothing but the function and the index. A role is cluster-wide: if
-- another database on the cluster still uses it, DROP ROLE is skipped with a notice.
--
-- Lock profile: ACCESS EXCLUSIVE on outcome_events and each partition for catalogue
-- changes only; lock_timeout bounds every wait.
--
-- Then un-record the file so the runner would apply it again:
--   DELETE FROM manual_migrations WHERE filename = '0226_spec692_outcome_events_retention';

SET LOCAL lock_timeout = '3s';
--> statement-breakpoint

DROP FUNCTION IF EXISTS outcome_events_prune();
--> statement-breakpoint

DROP INDEX IF EXISTS "outcome_event_refusals_hour_idx";
--> statement-breakpoint

DO $$
DECLARE
  part record;
BEGIN
  IF to_regclass('public.outcome_events') IS NULL THEN
    RETURN;
  END IF;
  ALTER TABLE public.outcome_events OWNER TO CURRENT_USER;
  FOR part IN
    SELECT c.oid::regclass AS rel, n.nspname AS schema, c.relname AS name
    FROM pg_inherits i
    JOIN pg_class c ON c.oid = i.inhrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE i.inhparent = 'public.outcome_events'::regclass
    ORDER BY c.relname
  LOOP
    EXECUTE format('ALTER TABLE %s OWNER TO CURRENT_USER', part.rel);
    IF part.schema = 'outcome_events_partitions' THEN
      EXECUTE format('ALTER TABLE outcome_events_partitions.%I SET SCHEMA public', part.name);
    END IF;
  END LOOP;
END
$$;
--> statement-breakpoint

DROP SCHEMA IF EXISTS outcome_events_partitions;
--> statement-breakpoint

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'outcome_events_owner') THEN
    BEGIN
      DROP ROLE outcome_events_owner;
    EXCEPTION
      WHEN dependent_objects_still_exist THEN
        RAISE NOTICE 'outcome_events_owner is still used elsewhere on this cluster; left in place';
    END;
  END IF;
END
$$;
--> statement-breakpoint

SET LOCAL lock_timeout TO DEFAULT;
