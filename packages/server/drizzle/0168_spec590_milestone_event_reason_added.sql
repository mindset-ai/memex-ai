-- spec-590 t-25 (dec-16; ac-48, ac-50) — who added a scope change's reason later, and when.
--
-- A spec_joined / spec_left row recorded without a reason (an implicit move or join made
-- by tagging, dec-15) can be given one later from the milestone page. That write sets
-- `reason` and stamps three new columns; the row's own actor_user_id, actor_name,
-- channel, kind, values and created_at stay the actor and time of the scope change
-- itself. The who and when are first-class columns (std-32 cl-7), on milestone_events
-- only — never on documents, and never in activity_log, which the retention sweep
-- empties after 30 days (dec-16).
--
--   reason_added_by_user_id  uuid, FK users ON DELETE SET NULL
--   reason_added_by_name     text, the std-32 display snapshot, stamped at write
--   reason_added_at          timestamptz
--
-- Two CHECKs:
--   • milestone_events_reason_added_together — name and time are both null or both set,
--     and a user id never stands without them. The user id alone may be NULL beside a
--     name and time: the FK's ON DELETE SET NULL clears it when that user is deleted,
--     exactly as actor_user_id is cleared beside actor_name. (A CHECK that made all three
--     null-or-set together would make that user's DELETE fail.)
--   • milestone_events_reason_added_on_scope_change — once stamped, the row is a
--     spec_joined / spec_left row that carries a reason.
-- No backfill: every existing row is unstamped, which both CHECKs accept.
--
-- ── STD-39, LOCK PROFILE ──
--   apply-hand-migrations.mjs runs the file in ONE transaction; locks are held to COMMIT.
--   • users first, SHARE ROW EXCLUSIVE (what the new FK needs on its parent). That is the
--     order of the one live path that writes both tables with conflicting modes: a user
--     DELETE writes users, then its ON DELETE SET NULL writes milestone_events. Milestone
--     writes take milestone_events then only ROW SHARE on users (the FK check), which
--     this mode does not block. So no cycle can form with live traffic [std-39 cl-2].
--     The LOCK sits in a DO block so the e2e cold-template build, which pipes each file
--     through `psql -f` in autocommit, does not refuse a bare LOCK outside a transaction.
--   • then milestone_events, ACCESS EXCLUSIVE, for one ALTER TABLE: three nullable ADD
--     COLUMNs with no default (catalogue-only, no rewrite), the FK, and the two CHECKs.
--     Adding a CHECK scans the table under that lock. It is NOT split into NOT VALID +
--     VALIDATE (the 0161/0162, 0163/0164 pattern) on purpose: milestone_events is new in
--     this same release (0166), so when this file runs the table is empty everywhere;
--     and it is a page-only table, never on a request path outside milestones. The scan
--     reads nothing and the lock is held for milliseconds.
--   • lock_timeout bounds every wait (as 0160/0161/0163/0166): if live traffic holds
--     either table for 5s the file fails fast, nothing is half-applied, and the next
--     deploy retries it. While users is held, user writes (sign-up, profile) queue for at
--     most that long.
--
-- ── WRITE-PATH COST AND GROWTH (std-39) ──
--   No new rows: adding a reason UPDATEs one existing row, once (a second add is refused
--   by `reason IS NULL` in the UPDATE's WHERE). No new index: the write finds its row by
--   primary key, and the history reads already ride (milestone_id, created_at). The user
--   FK has no index, like actor_user_id's (0166): it fires only on a user delete.
--
-- RLS unchanged [std-36]: milestone_events is already a tenant table (0166); new
-- columns inherit its policy.
--
-- Revert: drizzle/reverts/0168_spec590_milestone_event_reason_added.revert.sql.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint

DO $$ BEGIN LOCK TABLE "users" IN SHARE ROW EXCLUSIVE MODE; END $$;
--> statement-breakpoint

ALTER TABLE "milestone_events"
  ADD COLUMN IF NOT EXISTS "reason_added_by_user_id" uuid
    CONSTRAINT "milestone_events_reason_added_by_user_id_users_id_fk"
    REFERENCES "users"("id") ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS "reason_added_by_name" text,
  ADD COLUMN IF NOT EXISTS "reason_added_at" timestamptz,
  DROP CONSTRAINT IF EXISTS "milestone_events_reason_added_together",
  ADD CONSTRAINT "milestone_events_reason_added_together" CHECK (
    ("reason_added_at" IS NULL) = ("reason_added_by_name" IS NULL)
    AND ("reason_added_at" IS NOT NULL OR "reason_added_by_user_id" IS NULL)
  ),
  DROP CONSTRAINT IF EXISTS "milestone_events_reason_added_on_scope_change",
  ADD CONSTRAINT "milestone_events_reason_added_on_scope_change" CHECK (
    "reason_added_at" IS NULL
    OR ("kind" IN ('spec_joined', 'spec_left') AND "reason" IS NOT NULL)
  );
