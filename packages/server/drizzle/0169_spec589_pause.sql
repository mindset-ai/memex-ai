-- spec-589 t-1 (dec-4; ac-13) — the schema a pause needs: one fast flag on documents,
-- and three journal kinds that carry the who, why and history.
--
--   documents.paused_at        timestamptz, nullable, no default. The ONLY new column.
--                              Set = paused; NULL = not paused. It holds the time of the
--                              pause that is open now, and re-pausing keeps it. Shared by
--                              the two doc types that can pause: Specs (this Spec) and
--                              milestones (spec-592). No reason / actor columns (dec-4
--                              rejected option A): the resolver already loads the whole
--                              row on every agent call, so the gate reads this flag for
--                              free, and the reason is looked up only for paused rows.
--   spec_lifecycle_events.kind gains 'paused', 'unpaused' and 'pause_overridden'
--                              (dec-1's proceed). Not spec-prefixed, so a milestone can
--                              use them. The table already carries who, when, channel and
--                              a non-blank reason (CHECK), and is never swept (0149).
--
-- What these three kinds MEAN is owned by spec-589 (c-3): later Specs may add kinds of
-- their own, but changing these goes through a decision on spec-589 or its successor.
--
-- No backfill: no Spec is paused today, so NULL is every row's true value.
--
-- ── STD-39, LOCK PROFILE ──
--   apply-hand-migrations.mjs runs this file in ONE transaction; locks are held to COMMIT.
--   • documents first, then spec_lifecycle_events — the order the live paths that write
--     both take them: pause / unpause / proceed and the done-reopen (`updateDocStatus`)
--     lock or update documents, then insert the journal row. Journal-only writers (the
--     done-gate override, test retirements) take the OPPOSITE order: their INSERT takes
--     ROW EXCLUSIVE on the journal, then its brief_id FK check takes ROW SHARE on
--     documents. So a deadlock with this file IS possible: such an INSERT holding the
--     journal while this file holds documents and asks for the journal. It is bounded —
--     the window is a single statement on a rare, deliberate act; Postgres's deadlock
--     detector aborts one side after deadlock_timeout; and lock_timeout below caps every
--     wait. If the side aborted is this file, it rolls back whole and the next deploy
--     retries it; if it is the live act, that act fails cleanly and can be repeated.
--     No order avoids both kinds of writer, so this one follows the commoner path.
--   • ADD COLUMN, nullable, no default: catalogue-only on Postgres 11+, no rewrite.
--     ACCESS EXCLUSIVE on documents for the catalogue write only.
--   • The kind CHECK is replaced with DROP + ADD ... NOT VALID (0160's pattern): ACCESS
--     EXCLUSIVE on spec_lifecycle_events for the catalogue write only, no scan.
--   • The VALIDATE is NOT in this file. It lives in 0170, in its own transaction, as
--     0161/0162 and 0163/0164 do: here it would scan the journal while this file still
--     holds ACCESS EXCLUSIVE on documents, blocking every document read for the scan.
--     Alone in 0170 it takes SHARE UPDATE EXCLUSIVE on the journal only, which blocks
--     neither reads nor inserts. Between the two commits the CHECK is already enforced
--     for every new row; NOT VALID only defers checking the rows that already exist.
--   • lock_timeout bounds every wait (as 0160 / 0166 / 0168): if live traffic holds
--     either table for 5s the file fails fast, nothing is half-applied, and the next
--     deploy retries it.
--
-- No index: the gate reads paused_at off the row the resolver already fetched; the
-- latest-pause lookup and the override check ride the existing
-- spec_lifecycle_events_brief_id_created_at_idx (0149).
--
-- GROWTH. One column. Journal rows: one per pause, unpause or proceed — rare,
-- deliberate acts with a typed reason, tens per year per Memex. Never swept (0149).
--
-- RLS unchanged [std-36]: a column and a CHECK on already-policied tables; the
-- spec_lifecycle_events_memex_isolation policy (0149) works row by row on memex_id, so
-- the new kinds inherit it.
--
-- Revert: drizzle/reverts/0169_spec589_pause.revert.sql (covers 0170 too).

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint

ALTER TABLE "documents" ADD COLUMN IF NOT EXISTS "paused_at" timestamp with time zone;
--> statement-breakpoint

ALTER TABLE "spec_lifecycle_events" DROP CONSTRAINT IF EXISTS "spec_lifecycle_events_kind_valid";
--> statement-breakpoint

ALTER TABLE "spec_lifecycle_events"
  ADD CONSTRAINT "spec_lifecycle_events_kind_valid"
  CHECK ("kind" IN (
    'test_retired', 'ac_status_changed', 'gate_overridden', 'spec_reopened',
    'ac_statement_revised',
    'paused', 'unpaused', 'pause_overridden'
  )) NOT VALID;
