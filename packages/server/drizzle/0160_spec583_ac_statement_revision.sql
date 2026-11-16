-- spec-583 t-1 (dec-5 points 2, 7, 8; ac-15) — the schema an IN-PLACE AC revision needs.
--
-- Until now, accepting a supersession retired the criterion and minted a successor
-- with a new handle, which forced every tagged test to be retagged in code. dec-5
-- keeps the handle: the accepted statement replaces the text on the SAME row. Two
-- facts then need a home that the status column used to provide:
--
--   1. WHEN the statement last changed — `acs.statement_changed_at`. Verification
--      reads it (a pass recorded before the change proves nothing about the new
--      statement), so it is a first-class column on the hot path, not a lookup into
--      the proposal comment [std-32: a load-bearing field a reader filters on is a
--      column]. The prior statement itself stays where it already lives — the
--      plan_revision comment body ({before, after, decisionId}) — so acs gets no
--      history column.
--
--   2. THAT it changed, permanently — a new journal kind, `ac_statement_revised`.
--      An in-place revision is not a status change, so it no longer shows up as
--      `ac_status_changed → superseded`; without its own kind the act would leave no
--      record at all. The causing decision and proposal ride the reason text, as
--      they already do for `ac_status_changed` on the supersede path: they are
--      context, and the proposal row is their join (0150).
--
-- NO BACKFILL, deliberately (dec-5 point 8). Every criterion that exists today has
-- never been revised in place, so NULL is its true value. A default would be worse
-- than useless: it would mark every row "revised" and blank the verification state
-- of the whole board the moment the column is read.
--
-- ── STD-39, LOCK PROFILE ──
--
--   1. ADD COLUMN: nullable, no default → Postgres (11+) records it in the catalog
--      and does NOT rewrite `acs`. ACCESS EXCLUSIVE for the catalog write only.
--   2. The kind CHECK is replaced via DROP + ADD ... NOT VALID, then VALIDATE in a
--      separate statement (same pattern as 0150). A validated ADD would hold ACCESS
--      EXCLUSIVE for a full scan; NOT VALID takes it only for the catalog write, and
--      VALIDATE scans under SHARE UPDATE EXCLUSIVE, which blocks neither reads nor
--      writes. VALIDATE cannot fail: the new set is strictly wider than the old one.
--   3. lock_timeout bounds the wait for either lock (as 0154 / 0157 / 0158 / 0159).
--
-- No index: verification reads statement_changed_at off rows it has already fetched
-- by brief_id / id, never filters the table on it.
--
-- GROWTH. One column per criterion; one journal row per accepted revision — rare by
-- construction, since each one passes through a human accept.
--
-- RLS posture unchanged [std-36] — columns and a CHECK on already-policied tables.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint

ALTER TABLE "acs" ADD COLUMN IF NOT EXISTS "statement_changed_at" timestamp with time zone;
--> statement-breakpoint

ALTER TABLE "spec_lifecycle_events" DROP CONSTRAINT IF EXISTS "spec_lifecycle_events_kind_valid";
--> statement-breakpoint

ALTER TABLE "spec_lifecycle_events"
  ADD CONSTRAINT "spec_lifecycle_events_kind_valid"
  CHECK ("kind" IN (
    'test_retired', 'ac_status_changed', 'gate_overridden', 'spec_reopened',
    'ac_statement_revised'
  )) NOT VALID;
--> statement-breakpoint

ALTER TABLE "spec_lifecycle_events" VALIDATE CONSTRAINT "spec_lifecycle_events_kind_valid";
