-- spec-632: usage_events(actor_user_id, occurred_at DESC) for per-user journey reads.
--
-- ── STD-39 cl-20: DEPLOYED ENVIRONMENTS BUILD THIS CONCURRENTLY, OUT OF BAND ──
--   Run drizzle/out-of-band/0199_spec632_usage_events_actor_index_prep.sql with psql
--   against int, then prod, BEFORE the release carrying this file. A plain CREATE INDEX
--   blocks writes to usage_events for the whole build.
--
--   This file then only confirms the result:
--     valid index present      -> nothing to do
--     invalid index present    -> stop; an interrupted concurrent build must be redone
--     absent on a small table  -> build it here (cold databases, tests, local)
--     absent on a large table  -> stop and name the out-of-band step
--
-- Write cost: one more btree entry per usage event, justified by the baseline report and
-- reconciliation, which would otherwise scan the table per user.
--
-- Revert: drizzle/reverts/0199_spec632_usage_events_actor_index.revert.sql

DO $$
DECLARE
  idx_valid boolean;
  approx_rows bigint;
BEGIN
  SELECT i.indisvalid INTO idx_valid
  FROM pg_class c
  JOIN pg_index i ON i.indexrelid = c.oid
  WHERE c.oid = to_regclass('usage_events_actor_occurred_idx');

  IF idx_valid IS TRUE THEN
    RETURN;
  END IF;

  IF idx_valid IS FALSE THEN
    RAISE EXCEPTION 'spec-632: usage_events_actor_occurred_idx is INVALID. DROP INDEX CONCURRENTLY it and re-run out-of-band/0199.';
  END IF;

  SELECT GREATEST(reltuples::bigint, 0) INTO approx_rows
  FROM pg_class WHERE oid = 'usage_events'::regclass;

  IF approx_rows > 50000 THEN
    RAISE EXCEPTION 'spec-632: usage_events has about % rows. Run out-of-band/0199 first [per std-39 cl-20].', approx_rows;
  END IF;

  CREATE INDEX usage_events_actor_occurred_idx
    ON usage_events (actor_user_id, occurred_at DESC);
END $$;
