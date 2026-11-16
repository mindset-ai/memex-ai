-- spec-592 t-1 (dec-3, dec-4; ac-10) — a milestone's pause history and its member Specs'
-- phase history, in milestone_events.
--
--   1. milestone_events_kind_valid gains three kinds (unprefixed, like the table's others):
--        paused / unpaused     — a milestone paused or unpaused (dec-3). Its state is the
--                                milestone's documents.paused_at (0169, shared with Specs);
--                                these rows are the history. A `paused` row's to_value
--                                carries { specs: [handles] }, the Specs paused with it.
--        spec_phase_changed    — a member Spec's phase change, { from: {phase}, to: {phase} }
--                                with spec_id / spec_handle (dec-4), which the burn-up reads.
--   2. milestone_events_pause_has_reason: a `paused` / `unpaused` row always carries a
--      reason (dec-3: a pause is never silent). milestone_events_reason_not_blank (0166)
--      already refuses a blank one.
--   3. milestone_events_phase_change_names_its_spec: a `spec_phase_changed` row names its
--      Spec by handle, so it still reads once spec_id is gone (the scope-change CHECK's
--      shape, 0166).
-- No new column (documents.paused_at exists, 0169), no table, no index: every read rides
-- milestone_events_milestone_id_created_at_idx. No backfill: no row has the new kinds.
--
-- The kind CHECK is dropped under both names it could carry [per std-26]: the explicit
-- one 0166 / 0171 gave it, and the Postgres-generated `milestone_events_kind_check` an
-- inline column CHECK would have had, so an environment built any other way cannot keep
-- a second, narrower CHECK beside the new one.
--
-- ── STD-39, LOCK PROFILE ──
--   apply-hand-migrations.mjs runs the file in ONE transaction; locks are held to COMMIT.
--   • ACCESS EXCLUSIVE on milestone_events ALONE, taken first and explicitly. No other
--     table is locked (a CHECK references nothing outside its row), so no lock-order cycle
--     can form with live writers, which take milestone rows and then insert or update
--     milestone_events [std-39 cl-2].
--   • The CHECKs go on NOT VALID and are then VALIDATEd in this same file (0171's pattern).
--     The runner runs one file per transaction, so the split buys nothing over a plain ADD
--     here: the VALIDATE scans under the lock the file already holds. It is kept for the
--     pattern's sake, and the scan is acceptable [std-39 cl-3]: milestone_events is a
--     low-write, page-only table, one row per deliberate scope, stage or rank act, never on
--     a hot request path, tens to hundreds of rows per milestone. The VALIDATEs cannot
--     fail: the kind list is strictly wider, and no existing row has a new kind.
--   • lock_timeout bounds the wait: if live traffic holds the table for 5s the file fails
--     fast and whole, and the next deploy retries it.
--   The e2e cold-template build pipes each file through `psql -f` in autocommit, where
--   SET LOCAL only warns and each statement commits alone. Every statement is still correct
--   one at a time, and the explicit LOCK sits in a DO block so psql does not refuse a bare
--   LOCK outside a transaction (as 0168 / 0171).
--
-- ── WRITE-PATH COST AND GROWTH (std-39) ──
--   No existing write path changes here. The rows these kinds admit are written by
--   spec-592's pause service (one per pause or unpause) and by updateDocStatus for a
--   member Spec (~4 per member Spec per milestone): hundreds of rows per milestone over its
--   life, all on (milestone_id, created_at), never swept, like every milestone_events row.
--
-- RLS unchanged [std-36]: CHECKs on an already-policied tenant table (0166).
--
-- Revert: drizzle/reverts/0175_spec592_milestone_pause_phase.revert.sql (after 0176's).

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint

DO $$ BEGIN LOCK TABLE "milestone_events" IN ACCESS EXCLUSIVE MODE; END $$;
--> statement-breakpoint

ALTER TABLE "milestone_events" DROP CONSTRAINT IF EXISTS "milestone_events_kind_valid";
--> statement-breakpoint
ALTER TABLE "milestone_events" DROP CONSTRAINT IF EXISTS "milestone_events_kind_check";
--> statement-breakpoint
ALTER TABLE "milestone_events"
  ADD CONSTRAINT "milestone_events_kind_valid"
  CHECK ("kind" IN (
    'created', 'started', 'stage_changed', 'spec_joined', 'spec_left', 'rank_changed',
    'target_changed', 'owner_changed', 'assignees_changed', 'archived',
    'ac_accepted', 'ac_acceptance_withdrawn', 'spec_archived', 'spec_restored', 'issue_settled',
    'paused', 'unpaused', 'spec_phase_changed'
  )) NOT VALID;
--> statement-breakpoint

ALTER TABLE "milestone_events" DROP CONSTRAINT IF EXISTS "milestone_events_pause_has_reason";
--> statement-breakpoint
ALTER TABLE "milestone_events"
  ADD CONSTRAINT "milestone_events_pause_has_reason"
  CHECK ("kind" NOT IN ('paused', 'unpaused') OR "reason" IS NOT NULL) NOT VALID;
--> statement-breakpoint

ALTER TABLE "milestone_events" DROP CONSTRAINT IF EXISTS "milestone_events_phase_change_names_its_spec";
--> statement-breakpoint
ALTER TABLE "milestone_events"
  ADD CONSTRAINT "milestone_events_phase_change_names_its_spec"
  CHECK ("kind" <> 'spec_phase_changed' OR "spec_handle" IS NOT NULL) NOT VALID;
--> statement-breakpoint

-- Validate the three CHECKs (see the lock profile: in this file, by design).
ALTER TABLE "milestone_events" VALIDATE CONSTRAINT "milestone_events_kind_valid";
--> statement-breakpoint
ALTER TABLE "milestone_events" VALIDATE CONSTRAINT "milestone_events_pause_has_reason";
--> statement-breakpoint
ALTER TABLE "milestone_events" VALIDATE CONSTRAINT "milestone_events_phase_change_names_its_spec";
