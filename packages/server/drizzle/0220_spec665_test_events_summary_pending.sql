-- spec-665 t-1 (dec-1) — test_events becomes its own queue: rows are accepted "pending"
-- and a drain worker applies their AC summary, roll-up and first-verified later.
--
-- WHAT THIS ADDS
--   summary_pending       boolean NOT NULL DEFAULT false. The accept path inserts true; the
--                         drain worker clears it in the same transaction that applies the
--                         row's summary. Every existing row is already applied, so false is
--                         the right value for history and nothing is backfilled.
--   arrival_seq           bigint, filled from the sequence test_events_arrival_seq on every
--                         new row. One multi-row INSERT stamps one created_at (now() is the
--                         transaction's clock) on all its rows, so created_at cannot say
--                         which of two results for the same test in one batch came LAST.
--                         The sequence can, and the drain collapses "latest wins" by it
--                         (spec-665 ac-9). NULL on historical rows, which are never pending.
--   emission_key_user_id  uuid, the user who minted the emission key that sent the row. The
--                         verified-milestone email and the first-AC-verified ladder are
--                         attributed to that person (spec-453 dec-4, spec-632 dec-4); they
--                         now run in the worker, which no longer has the key in hand, so the
--                         WHO is stamped at write [per std-32]. NULL on historical rows.
--   test_events_summary_pending_idx
--                         (memex_id, arrival_seq) WHERE summary_pending — the queue index.
--                         Partial, so it holds only the backlog: empty in steady state,
--                         however large the table. Serves the per-Memex claim
--                         (ORDER BY arrival_seq … FOR UPDATE SKIP LOCKED), the round-robin
--                         list of Memexes with work, and getPendingDepth().
--
-- ── LOCKS AND COST [per std-39] ─────────────────────────────────────────────────────────
-- Every ADD COLUMN here is catalogue-only on pg11+: a constant default (false) is stored
-- once in pg_attribute, and the two nullable columns have no default at ADD time. No
-- partition is rewritten. The sequence default is attached by a SEPARATE statement after
-- the column exists, so it applies to new rows only — written as one ADD COLUMN … DEFAULT
-- nextval(…) it would be a volatile default, and that DOES rewrite every partition.
--
-- ALTER TABLE takes ACCESS EXCLUSIVE on test_events and each partition for the catalogue
-- update only (milliseconds), under lock_timeout so a busy table fails the deploy fast
-- rather than queueing every emission behind it. Only test_events is locked, so there is
-- no lock-order question against the emission path (std-39 cl-2/cl-3).
--
-- Write cost, consciously taken: each accepted row now costs one more btree entry while it
-- is pending, and one UPDATE when it is drained (not HOT — summary_pending is in the index
-- predicate). That replaces ~6 statements per event in the request path (spec-665 s-1), and
-- the dead tuples leave with their partition (spec-520 t-12), not through DELETE.
--
-- ── THE INDEX: DEPLOYED ENVIRONMENTS BUILD IT OUT OF BAND [per std-39 cl-20] ──────────────
-- A plain CREATE INDEX on the partitioned parent holds SHARE on every partition while it
-- scans all of them (~2.7M rows a day), blocking every emission for the whole build. So on
-- int and prod run drizzle/out-of-band/0220_spec665_summary_pending_index_prep.sql with psql
-- BEFORE the release carrying this file. It adds the columns (idempotently, same
-- statements as below), builds the index CONCURRENTLY per partition and attaches each to
-- the parent. This file then only confirms the result:
--     valid index present     -> nothing to do
--     invalid parent index    -> stop; finish or redo the out-of-band step
--     absent on small table   -> build it here (cold databases, tests, local)
--     absent on a large table -> stop and name the out-of-band step
-- New daily partitions inherit the index automatically: the maintenance script ATTACHes
-- them, and ATTACH builds a missing partitioned index on the (empty) partition.
--
-- RLS [per std-36]: unchanged. test_events carries no RLS (spec-398 ac-10); nothing here
-- enables, forces or adds a policy.
--
-- Revert: drizzle/reverts/0220_spec665_test_events_summary_pending.revert.sql

SET LOCAL lock_timeout = '3s';
--> statement-breakpoint

CREATE SEQUENCE IF NOT EXISTS test_events_arrival_seq AS bigint;
--> statement-breakpoint

ALTER TABLE test_events
  ADD COLUMN IF NOT EXISTS summary_pending boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS arrival_seq bigint,
  ADD COLUMN IF NOT EXISTS emission_key_user_id uuid;
--> statement-breakpoint

ALTER TABLE test_events
  ALTER COLUMN arrival_seq SET DEFAULT nextval('test_events_arrival_seq');
--> statement-breakpoint

-- The request path runs as memex_app and calls nextval() through the column default.
-- 0081's default privileges already cover a sequence the migration user creates; granted
-- explicitly so the dependency is visible here rather than inferred.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'memex_app') THEN
    GRANT USAGE, SELECT ON SEQUENCE test_events_arrival_seq TO memex_app;
  END IF;
END $$;
--> statement-breakpoint

DO $$
DECLARE
  idx_valid   boolean;
  approx_rows bigint;
BEGIN
  SELECT i.indisvalid INTO idx_valid
  FROM pg_class c
  JOIN pg_index i ON i.indexrelid = c.oid
  WHERE c.oid = to_regclass('test_events_summary_pending_idx');

  IF idx_valid IS TRUE THEN
    RETURN;
  END IF;

  IF idx_valid IS FALSE THEN
    RAISE EXCEPTION 'spec-665: test_events_summary_pending_idx exists but is not valid — a partition is still missing its index. Re-run out-of-band/0220_spec665_summary_pending_index_prep.sql.';
  END IF;

  SELECT COALESCE(sum(GREATEST(c.reltuples, 0)), 0)::bigint INTO approx_rows
  FROM pg_inherits inh
  JOIN pg_class c ON c.oid = inh.inhrelid
  WHERE inh.inhparent = 'test_events'::regclass;

  IF approx_rows > 50000 THEN
    RAISE EXCEPTION 'spec-665: test_events has about % rows. Run out-of-band/0220_spec665_summary_pending_index_prep.sql first [per std-39 cl-20].', approx_rows;
  END IF;

  CREATE INDEX test_events_summary_pending_idx
    ON test_events (memex_id, arrival_seq)
    WHERE summary_pending;
END $$;
--> statement-breakpoint

SET LOCAL lock_timeout TO DEFAULT;
