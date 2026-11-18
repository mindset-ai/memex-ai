-- spec-632: OUT-OF-BAND prep for drizzle/0199_spec632_usage_events_actor_index.sql.
--
-- Applied BY HAND with psql in autocommit, against int and then prod, BEFORE the release
-- carrying 0199. CONCURRENTLY blocks no reads or writes and cannot run in the transactional
-- migration runner [per std-39 cl-20]. Safe to re-run. If the final row reads valid = f,
-- run DROP INDEX CONCURRENTLY usage_events_actor_occurred_idx; and run this file again.
--
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f 0199_spec632_usage_events_actor_index_prep.sql

SET lock_timeout = '5s';
SET statement_timeout = 0;

CREATE INDEX CONCURRENTLY IF NOT EXISTS usage_events_actor_occurred_idx
  ON usage_events (actor_user_id, occurred_at DESC);

SELECT c.relname AS index, i.indisvalid AS valid, i.indisready AS ready
FROM pg_class c
JOIN pg_index i ON i.indexrelid = c.oid
WHERE c.relname = 'usage_events_actor_occurred_idx';
