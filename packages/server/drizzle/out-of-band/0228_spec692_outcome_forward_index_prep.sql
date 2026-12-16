-- spec-692 t-3: OUT-OF-BAND prep for drizzle/0228_spec692_outcome_forwarder_cursor.sql.
--
-- Applied BY HAND with psql in autocommit, against int and then prod, BEFORE the release
-- carrying 0228. CONCURRENTLY blocks no reads or writes and cannot run in the transactional
-- migration runner [per std-39 cl-20]. Safe to re-run. If the final row reads valid = f,
-- run DROP INDEX CONCURRENTLY usage_events_outcome_forward_idx; and run this file again.
--
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f 0228_spec692_outcome_forward_index_prep.sql

SET lock_timeout = '5s';
SET statement_timeout = 0;

CREATE INDEX CONCURRENTLY IF NOT EXISTS usage_events_outcome_forward_idx
  ON usage_events (created_at, id)
  WHERE actor_user_id IS NOT NULL AND (name IN ('account.created', 'auth.email_verified', 'setup.completed', 'connect.install_action', 'mcp.connected', 'activation.first_agent_result', 'task.created') OR (name = 'mcp.tool_called' AND props @> '{"first_tool_call": true}'::jsonb));

SELECT c.relname AS index, i.indisvalid AS valid, i.indisready AS ready
FROM pg_class c
JOIN pg_index i ON i.indexrelid = c.oid
WHERE c.relname = 'usage_events_outcome_forward_idx';
