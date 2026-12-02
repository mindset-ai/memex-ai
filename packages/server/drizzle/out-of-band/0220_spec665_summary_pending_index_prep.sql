-- spec-665: OUT-OF-BAND prep for drizzle/0220_spec665_test_events_summary_pending.sql.
--
-- Applied BY HAND with psql in autocommit, against int and then prod, BEFORE the release
-- carrying 0220. CONCURRENTLY blocks no reads or writes and cannot run in the transactional
-- migration runner [per std-39 cl-20]. Safe to re-run: every step is IF NOT EXISTS or skips
-- what is already done.
--
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f 0220_spec665_summary_pending_index_prep.sql
--
-- test_events is partitioned by day, and Postgres cannot build an index CONCURRENTLY on a
-- partitioned parent. The documented recipe is used instead:
--   1. the columns (catalogue-only; identical statements to 0220, which then no-ops);
--   2. the parent index ON ONLY test_events — instant, and INVALID until every partition
--      has its own index attached;
--   3. per partition, CREATE INDEX CONCURRENTLY (the partial predicate makes each one empty,
--      but the build still reads the partition — that is the cost CONCURRENTLY keeps off
--      the emission path);
--   4. ALTER INDEX … ATTACH PARTITION for each. When the last one attaches, the parent
--      index becomes valid on its own.
-- The final query must show valid = t. If a partition build was interrupted, its index is
-- left INVALID: DROP INDEX CONCURRENTLY that one partition index and run this file again.

SET lock_timeout = '3s';
SET statement_timeout = 0;

CREATE SEQUENCE IF NOT EXISTS test_events_arrival_seq AS bigint;

ALTER TABLE test_events
  ADD COLUMN IF NOT EXISTS summary_pending boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS arrival_seq bigint,
  ADD COLUMN IF NOT EXISTS emission_key_user_id uuid;

ALTER TABLE test_events
  ALTER COLUMN arrival_seq SET DEFAULT nextval('test_events_arrival_seq');

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'memex_app') THEN
    GRANT USAGE, SELECT ON SEQUENCE test_events_arrival_seq TO memex_app;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS test_events_summary_pending_idx
  ON ONLY test_events (memex_id, arrival_seq)
  WHERE summary_pending;

-- 3. One concurrent build per partition that has no index attached yet.
SELECT format(
  'CREATE INDEX CONCURRENTLY IF NOT EXISTS %I ON %I.%I (memex_id, arrival_seq) WHERE summary_pending',
  c.relname || '_summary_pending_idx', n.nspname, c.relname)
FROM pg_inherits inh
JOIN pg_class c ON c.oid = inh.inhrelid
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE inh.inhparent = 'test_events'::regclass
  AND NOT EXISTS (
    SELECT 1 FROM pg_inherits ii
    WHERE ii.inhparent = 'test_events_summary_pending_idx'::regclass
      AND ii.inhrelid IN (SELECT indexrelid FROM pg_index WHERE indrelid = c.oid))
ORDER BY c.relname
\gexec

-- 4. Attach each partition's index to the parent index.
SELECT format('ALTER INDEX test_events_summary_pending_idx ATTACH PARTITION %I.%I',
  n.nspname, c.relname || '_summary_pending_idx')
FROM pg_inherits inh
JOIN pg_class c ON c.oid = inh.inhrelid
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE inh.inhparent = 'test_events'::regclass
  AND NOT EXISTS (
    SELECT 1 FROM pg_inherits ii
    WHERE ii.inhparent = 'test_events_summary_pending_idx'::regclass
      AND ii.inhrelid IN (SELECT indexrelid FROM pg_index WHERE indrelid = c.oid))
ORDER BY c.relname
\gexec

SELECT c.relname AS index, i.indisvalid AS valid, i.indisready AS ready
FROM pg_class c
JOIN pg_index i ON i.indexrelid = c.oid
WHERE c.relname = 'test_events_summary_pending_idx';
