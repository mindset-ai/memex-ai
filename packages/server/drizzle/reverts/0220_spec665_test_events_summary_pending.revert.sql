-- Reverts 0220_spec665_test_events_summary_pending.sql.
--
-- ⚠ Drain first. Rows still summary_pending = true have NOT had their AC summary, roll-up
-- or first-verified applied; dropping the column forgets that they are owed it. Run the
-- ingest worker until getPendingDepth() is 0 for every Memex (or the `ingest_backlog` log
-- line reports total 0) before reverting, and roll the accept path back first so no new
-- pending rows arrive.
--
-- On a deployed environment drop the index with CONCURRENTLY by hand first.
DROP INDEX IF EXISTS test_events_summary_pending_idx;
ALTER TABLE test_events ALTER COLUMN arrival_seq DROP DEFAULT;
ALTER TABLE test_events
  DROP COLUMN IF EXISTS summary_pending,
  DROP COLUMN IF EXISTS arrival_seq,
  DROP COLUMN IF EXISTS emission_key_user_id;
DROP SEQUENCE IF EXISTS test_events_arrival_seq;
