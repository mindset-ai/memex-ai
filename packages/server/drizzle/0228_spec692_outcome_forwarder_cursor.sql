-- spec-692 t-3 (dec-7) — Memex sends its own onboarding events: the second forwarder
-- destination's own cursor, and the narrow index it reads usage_events through.
--
-- ── WHAT THIS ADDS ──────────────────────────────────────────────────────────────────────
--
-- 1. outcome_forwarder_cursors — one row per destination ('outcome_events' today). The
--    Mixpanel forwarder keeps using usage_events.forwarded_at; this destination keeps its
--    own position here, so neither can hold the other up (ac-17).
--      after_created_at, after_id   the last usage_events row this destination has dealt
--                                   with, as a keyset position on (created_at, id). Copied
--                                   from the row in SQL, never through a JS Date, so the
--                                   microseconds survive and no row is re-read or skipped.
--      lease_until, lease_holder    one server instance drains at a time. A tick takes the
--                                   lease with one conditional UPDATE; a crashed holder's
--                                   lease simply expires.
--    WHY created_at AND NOT occurred_at. occurred_at can be a browser's clock
--    (connect.install_action), so a late row could land behind a cursor that had already
--    passed it. created_at is the server's insert time; the reader also stays a lag behind
--    now() so a row whose transaction has not committed yet is not passed over.
--    The position only moves forward: the UPDATE that advances it is conditional on the
--    new position being greater.
--    RLS: deliberately excluded, like lifecycle_sends (0211). It is a single global row
--    per destination, read by a background loop with no tenant. It holds a timestamp, a
--    row id and a lease, nothing about any person [per std-36]. Grants come from the
--    public-schema default privileges set in 0081.
--
-- 2. usage_events_outcome_forward_idx — a PARTIAL index on (created_at, id) over only the
--    rows this destination can send: the forwarded event names with an actor, and for
--    mcp.tool_called only the row flagged first_tool_call. Every other row (and every
--    mcp.tool_called after a person's first) is outside it, so the index stays small and
--    the forwarder's read is an index range scan bounded by LIMIT, never a table scan
--    [per std-39]. The predicate is written ONCE in code too
--    (OUTCOME_FORWARD_CANDIDATE_SQL in services/.ee/outcomes/forwarder-sink.ts) and a test
--    holds the two equal, because the planner only uses a partial index when the query
--    states its predicate.
--
-- ── STD-39 cl-20: DEPLOYED ENVIRONMENTS BUILD THE INDEX CONCURRENTLY, OUT OF BAND ──
--   Run drizzle/out-of-band/0228_spec692_outcome_forward_index_prep.sql with psql against
--   int, then prod, BEFORE the release carrying this file. A plain CREATE INDEX blocks
--   writes to usage_events for the whole build.
--   This file then only confirms the result:
--     valid index present      -> nothing to do
--     invalid index present    -> stop; an interrupted concurrent build must be redone
--     absent on a small table  -> build it here (cold databases, tests, local)
--     absent on a large table  -> stop and name the out-of-band step
--
-- Cost [per std-39]: CREATE TABLE on a new relation takes no lock on any existing table.
-- The index adds one btree entry per onboarding-step event (a handful per person), not per
-- usage event. The forwarder reads at most one batch (200 rows) per tick through it, and
-- writes one row (the cursor) per tick.
--
-- Revert: drizzle/reverts/0228_spec692_outcome_forwarder_cursor.revert.sql

CREATE TABLE IF NOT EXISTS "outcome_forwarder_cursors" (
  "destination" text PRIMARY KEY,
  "after_created_at" timestamp with time zone NOT NULL,
  "after_id" uuid NOT NULL,
  "lease_until" timestamp with time zone,
  "lease_holder" text,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint

DO $$
DECLARE
  idx_valid boolean;
  approx_rows bigint;
BEGIN
  SELECT i.indisvalid INTO idx_valid
  FROM pg_class c
  JOIN pg_index i ON i.indexrelid = c.oid
  WHERE c.oid = to_regclass('usage_events_outcome_forward_idx');

  IF idx_valid IS TRUE THEN
    RETURN;
  END IF;

  IF idx_valid IS FALSE THEN
    RAISE EXCEPTION 'spec-692: usage_events_outcome_forward_idx is INVALID. DROP INDEX CONCURRENTLY it and re-run out-of-band/0228.';
  END IF;

  SELECT GREATEST(reltuples::bigint, 0) INTO approx_rows
  FROM pg_class WHERE oid = 'usage_events'::regclass;

  IF approx_rows > 50000 THEN
    RAISE EXCEPTION 'spec-692: usage_events has about % rows. Run out-of-band/0228 first [per std-39 cl-20].', approx_rows;
  END IF;

  CREATE INDEX usage_events_outcome_forward_idx
    ON usage_events (created_at, id)
    WHERE actor_user_id IS NOT NULL AND (name IN ('account.created', 'auth.email_verified', 'setup.completed', 'connect.install_action', 'mcp.connected', 'activation.first_agent_result', 'task.created') OR (name = 'mcp.tool_called' AND props @> '{"first_tool_call": true}'::jsonb));
END $$;
