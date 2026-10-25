-- spec-593 t-1 via the joint build's spec-592 t-1 (dec-4, dec-5; ac-11) — HOW a scope
-- change's reason was added later, and archives that can be given one.
--
--   1. milestone_events.reason_added_channel text: the activity channel the reason came
--      from (rest_ui from the page's Add reason, mcp from `milestone reason`), beside
--      0168's reason_added_by_* / reason_added_at [std-32]. The row's own `channel` stays
--      the scope change's. Nullable, NO default: catalogue-only, no rewrite, and rows from
--      before this file carry none (the page reads them as it always has). spec-593
--      t-2's addScopeChangeReason sets it on every new reason; its test pins that.
--   2. milestone_events_reason_added_channel_valid: the activity-channel CHECK
--      (activityChannelCheck in db/schema.ts). NULL passes, as for every nullable column.
--   3. milestone_events_reason_added_channel_with_reason: the channel is set only when
--      reason_added_at is (a channel never stands for a reason nobody added later).
--   4. milestone_events_reason_added_on_scope_change (0168) widens to admit spec_archived:
--      an archive recorded without a reason needs one after Start (dec-4), and gets it the
--      same way a join or leave does.
-- No backfill: every existing row has a NULL channel, which all three CHECKs accept, and
-- the widened CHECK is strictly wider.
--
-- ── STD-39, LOCK PROFILE ──
--   apply-hand-migrations.mjs runs the file in ONE transaction; locks are held to COMMIT.
--   • ACCESS EXCLUSIVE on milestone_events ALONE, taken first and explicitly. No other
--     table is locked (no FK is added, and a CHECK references only its own row), so no
--     lock-order cycle can form with live writers, which take milestone rows and then
--     insert or update milestone_events [std-39 cl-2].
--   • The column add is catalogue-only (nullable, no default).
--   • The CHECKs go on NOT VALID and are then VALIDATEd in this same file (0171's
--     pattern). The runner runs one file per transaction, so the split buys nothing over a
--     plain ADD here: the VALIDATE scans under the lock the file already holds. It is kept
--     for the pattern's sake, and the scan is acceptable [std-39 cl-3]: milestone_events is
--     a low-write, page-only table, one row per deliberate scope, stage or rank act, never
--     on a hot request path, tens to hundreds of rows per milestone. The VALIDATEs cannot
--     fail: every existing channel is NULL, and the widened CHECK is strictly wider.
--   • lock_timeout bounds the wait: if live traffic holds the table for 5s the file fails
--     fast and whole, and the next deploy retries it.
--   The e2e cold-template build pipes each file through `psql -f` in autocommit, where
--   SET LOCAL only warns and each statement commits alone. Every statement is still correct
--   one at a time, and the explicit LOCK sits in a DO block so psql does not refuse a bare
--   LOCK outside a transaction (as 0168 / 0171).
--
-- ── WRITE-PATH COST AND GROWTH (std-39) ──
--   No new rows and no new index: adding a reason still UPDATEs one existing row (two for
--   a move, spec-593 dec-5) found by primary key, now also stamping its channel.
--
-- RLS unchanged [std-36]: the column inherits milestone_events' policy (0166).
--
-- Revert: drizzle/reverts/0176_spec593_reason_channel.revert.sql (before 0175's).

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint

DO $$ BEGIN LOCK TABLE "milestone_events" IN ACCESS EXCLUSIVE MODE; END $$;
--> statement-breakpoint

ALTER TABLE "milestone_events" ADD COLUMN IF NOT EXISTS "reason_added_channel" text;
--> statement-breakpoint

ALTER TABLE "milestone_events" DROP CONSTRAINT IF EXISTS "milestone_events_reason_added_channel_valid";
--> statement-breakpoint
ALTER TABLE "milestone_events"
  ADD CONSTRAINT "milestone_events_reason_added_channel_valid"
  CHECK ("reason_added_channel" IN ('rest_ui', 'mcp', 'in_app_agent', 'server')) NOT VALID;
--> statement-breakpoint

ALTER TABLE "milestone_events" DROP CONSTRAINT IF EXISTS "milestone_events_reason_added_channel_with_reason";
--> statement-breakpoint
ALTER TABLE "milestone_events"
  ADD CONSTRAINT "milestone_events_reason_added_channel_with_reason"
  CHECK ("reason_added_channel" IS NULL OR "reason_added_at" IS NOT NULL) NOT VALID;
--> statement-breakpoint

ALTER TABLE "milestone_events" DROP CONSTRAINT IF EXISTS "milestone_events_reason_added_on_scope_change";
--> statement-breakpoint
ALTER TABLE "milestone_events"
  ADD CONSTRAINT "milestone_events_reason_added_on_scope_change"
  CHECK (
    "reason_added_at" IS NULL
    OR ("kind" IN ('spec_joined', 'spec_left', 'spec_archived') AND "reason" IS NOT NULL)
  ) NOT VALID;
--> statement-breakpoint

-- Validate the three CHECKs (see the lock profile: in this file, by design).
ALTER TABLE "milestone_events" VALIDATE CONSTRAINT "milestone_events_reason_added_channel_valid";
--> statement-breakpoint
ALTER TABLE "milestone_events" VALIDATE CONSTRAINT "milestone_events_reason_added_channel_with_reason";
--> statement-breakpoint
ALTER TABLE "milestone_events" VALIDATE CONSTRAINT "milestone_events_reason_added_on_scope_change";
