-- spec-692 t-3: revert 0228 — the Outcome forwarder's cursor and its usage_events index.
--
-- DEPLOY THE PREVIOUS RELEASE FIRST: the current code reads outcome_forwarder_cursors on
-- every forwarder tick when an Outcome sending key is configured.
--
-- DISCARDS: the destination's position. Nothing is lost that cannot be re-sent: the replay
-- (scripts/.ee/outcomes/replay-usage-events.ts) walks usage_events again and the endpoint
-- counts an event id once.
--
-- On a deployed environment drop the index by hand with CONCURRENTLY instead:
--   DROP INDEX CONCURRENTLY IF EXISTS "usage_events_outcome_forward_idx";
--
-- Then un-record the file so the runner would apply it again:
--   DELETE FROM manual_migrations WHERE filename = '0228_spec692_outcome_forwarder_cursor';

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint

DROP INDEX IF EXISTS "usage_events_outcome_forward_idx";
--> statement-breakpoint

DROP TABLE IF EXISTS "outcome_forwarder_cursors";
--> statement-breakpoint

SET LOCAL lock_timeout TO DEFAULT;
