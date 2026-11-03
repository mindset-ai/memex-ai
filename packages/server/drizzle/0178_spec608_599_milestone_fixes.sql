-- spec-608 t-2 (dec-2, dec-4; ac-15, ac-18) with spec-599 (s-2 "Enforcement and storage";
-- ac-20) — the ONE migration of the joint spec-608 + spec-599 build.
--
--   1. milestone_acs (spec-608 dec-2): a milestone AC that no longer belongs is REMOVED,
--      never deleted.
--        • milestone_acs_status_valid widens to active | removed (MILESTONE_AC_STATUSES).
--        • removed_at timestamptz, removed_by_user_id uuid (FK users ON DELETE SET NULL, as
--          actor_user_id), removed_by_name text (the std-32 display snapshot) and
--          removal_reason text — the archive columns' names, as on documents.
--        • milestone_acs_removal_matches_status: an `active` row carries none of the four; a
--          `removed` row carries removed_at and removed_by_name. removed_by_user_id may be
--          NULL beside them: its FK's ON DELETE SET NULL clears it when the remover's user is
--          deleted, exactly as actor_user_id is cleared beside actor_name (0168's shape; a
--          CHECK demanding it would make that user's DELETE fail). removal_reason may be
--          NULL (a removal in Plan needs no reason, ac-13) but never blank (as
--          milestone_events_reason_not_blank).
--        Removing an ACCEPTED AC clears accepted_*, note and exception in the same write: the
--        service does that (spec-608 t-3), and milestone_acs_exception_accepted (0171) is
--        unchanged — it already refuses an exception left behind without accepted_at.
--   2. milestone_events:
--        • milestone_events_kind_valid gains ac_removed (spec-608 dec-2: the removal's
--          history row), need_edited (spec-608 dec-4: a need section edited after Start)
--          and restored (spec-599: an archived milestone restored). They ship together
--          (spec-599 dec-7), so this one CHECK carries all three. Dropped under both names
--          it could carry, as 0175 does [per std-26].
--        • milestone_events_reason_added_on_scope_change (0168, widened by 0176) admits
--          need_edited: an edit after Start is a change that needs a reason, added later
--          from Scope changes as a join, leave or archive is (spec-608 dec-4).
--   3. tags (spec-599 s-2): archived_at timestamptz, archived_by_user_id uuid (FK users ON
--      DELETE SET NULL) and archived_by_name text — the documents archive columns' names,
--      with no reason column (spec-599 dec-4). tags_memex_scope_value_ci_unique is NOT
--      touched: an archived tag keeps reserving its name.
--        • tags_archived_stamps_only_when_archived: a live tag carries no archiver, so a
--          restore that forgets to clear one is refused. archived_by_name is NOT required
--          beside archived_at: resolveActorColumns may stamp a NULL name (a caller with no
--          user), and the archive must not fail on that.
--        • tags_memex_id_live_idx ON tags (memex_id) WHERE archived_at IS NULL — see
--          "THE LIVE-TAG INDEX" below.
--        • THE ONE BACKFILL (spec-599 ac-17, dec-1): a milestone archived BEFORE this release
--          kept a live tag (archiveMilestone archived only the documents row), so a Spec could
--          still be given that tag and join an archived milestone. Every such tag is archived
--          here with its milestone's own stamps (documents.archived_at, archived_by_user_id,
--          archived_by_name), so it reads exactly as one archived through the new
--          archiveMilestone would. Tags already archived are left alone.
-- Otherwise no backfill: every existing AC is active with no removal stamps, no event has a
-- new kind, and every other tag is live with no archive stamps, so every CHECK holds as added.
--
-- ── THE LIVE-TAG INDEX (spec-599 ac-20), DECIDED WITH EXPLAIN, NOT A SIZE GUESS ──
--   Tags are never deleted, so the archived set grows for the life of a Memex, and no size
--   is assumed for either set [std-39]. Every live read (listMemexTags, the pickers, the
--   board filters) asks for `memex_id = $1 AND archived_at IS NULL`. Measured on a seeded
--   local database at develop's head plus this file's columns, 2026-11-02 (one Memex's
--   100 live + 300 archived tags among 80 000 rows; EXPLAIN (ANALYZE, BUFFERS)):
--     without the index: Bitmap Index Scan on tags_memex_id_idx (rows=400) → Bitmap Heap
--       Scan, Filter: (archived_at IS NULL), Rows Removed by Filter: 300, 400 heap blocks.
--       The read fetches every archived row's heap tuple and throws it away; its cost grows
--       with the archived set, which never shrinks.
--     with it: Bitmap Index Scan on tags_memex_id_live_idx (rows=100), no filter, 100 heap
--       blocks — the read touches live rows only, whatever the archived set becomes.
--   The plan needs it, so it is added. It is (memex_id) alone, the shape of
--   tags_memex_id_idx: the live reads sort the one Memex's live rows they return, which a
--   wider key would not make cheaper in rows read. Cost on the write path: one more index
--   tuple per live tag insert, and one fewer when a tag is archived [std-39 cl-7].
--   milestone-fixes-schema.spec-608.integration.test.ts pins both plans; spec-599 t-1 pins
--   the real reads once they filter archived_at.
--
-- ── STD-39, LOCK PROFILE ──
--   apply-hand-migrations.mjs runs the file in ONE transaction; locks are held to COMMIT.
--   • users first, SHARE ROW EXCLUSIVE: what the two new FKs need on their parent (0168's
--     order). A user DELETE writes users and then its ON DELETE SET NULL writes
--     milestone_acs / milestone_events / tags — the same order as this file — and
--     milestone and tag writes take only ROW SHARE on users (the FK check), which this mode
--     does not block. While users is held, user writes (sign-up, profile) queue.
--   • then ACCESS EXCLUSIVE on milestone_acs and milestone_events, in that order (the order
--     milestone writes take them: lockMilestone, then the AC row, then the history row), for
--     the CHECK swaps and the nullable ADD COLUMNs. An ADD COLUMN with no default is
--     catalogue-only, and an FK on a column just added is not checked against existing rows
--     (every value is NULL): measured, no scan of the table.
--   • The milestone CHECKs go on NOT VALID and are then VALIDATEd in this same file (0171 /
--     0175 / 0176's pattern). The runner runs one file per transaction, so here the split
--     buys nothing over a plain ADD: each VALIDATE scans under the lock the file already
--     holds. It is kept for the pattern's sake, and the scans are acceptable [std-39 cl-3]
--     because milestone_acs and milestone_events are page-only tables, never on a hot request
--     path, one row per deliberate milestone act. The VALIDATEs cannot fail: each widened
--     CHECK is strictly wider, and every existing AC row is active with all four columns NULL.
--   • tags LAST, so tag reads — which ride every Spec page — wait only for its own steps,
--     not for the milestone scans. Its ALTER takes ACCESS EXCLUSIVE on tags to COMMIT.
--     Its CHECK's VALIDATE and the index build both read the whole table, and the size of
--     tags is not assumed, so production builds them OUT OF BAND first:
--     out-of-band/0178_spec599_tags_archive_prep.sql adds the columns and the FK
--     (catalogue-only), adds the CHECK NOT VALID and VALIDATEs it under SHARE UPDATE
--     EXCLUSIVE (reads and writes carry on), and builds the index CONCURRENTLY. Then here
--     every tags step is a no-op: ADD COLUMN IF NOT EXISTS, the CHECK added only if absent,
--     VALIDATE of a validated CHECK (Postgres returns at once), CREATE INDEX IF NOT EXISTS.
--     The prep is an OPTIMISATION, not a prerequisite (0145 / 0146's posture): every fresh
--     database (per-worker test DBs, the e2e cold template, a new dev machine) runs this file
--     alone over an empty or small table, where the build is instant.
--   • IF NOT EXISTS MATCHES ON THE NAME ALONE (0142's near-miss, 0146's answer): the last
--     statement asserts the index it skipped to is the valid partial index meant here, so an
--     interrupted CONCURRENTLY build (INVALID, ignored by the planner) fails the deploy
--     instead of shipping a silent no-op.
--   • A DEADLOCK IS POSSIBLE, narrowly, as in 0171: a live transaction that has read tags
--     (ACCESS SHARE) and then writes a milestone_events row (a Spec joining a milestone by
--     tagging) can cycle with this file holding milestone_events and asking for tags. No
--     order avoids every writer (milestone writes take events before reading tags too).
--     Postgres detects it after deadlock_timeout (1s, under the 5s lock_timeout) and aborts
--     one side: if this file, it rolls back whole and the next deploy retries it; if the
--     request, it fails cleanly and its caller retries. The window is the file's run.
--   • THE BACKFILL'S COST is bounded by the milestones table, never by tags [std-39]: it
--     walks milestones (one row per milestone ever made, a deliberate act each) joined to
--     their documents row by primary key, keeps those archived, and touches each one's
--     bound tag by primary key (tags.id = milestones.tag_id): at most one tags row per
--     archived milestone, however many tags the Memexes hold. It runs under the ACCESS
--     EXCLUSIVE lock the tags ALTER already holds, so no tag write interleaves; it reads
--     milestones and documents under ACCESS SHARE only, which conflicts with no row write.
--     It is NOT in the out-of-band prep: the old release keeps archiving milestones until
--     this file runs at deploy, so a prep-time copy could miss one; here it is complete.
--   • lock_timeout bounds every wait: if live traffic holds any of these tables for 5s the
--     file fails fast, nothing is half-applied, and the next deploy retries it.
--   The e2e cold-template build pipes each file through `psql -f` in autocommit, where
--   SET LOCAL only warns and each statement commits alone. Every statement is still correct
--   one at a time, and the explicit LOCKs sit in a DO block so psql does not refuse a bare
--   LOCK outside a transaction (as 0168 / 0171).
--
-- ── WRITE-PATH COST AND GROWTH (std-39) ──
--   No new table. A removal UPDATEs one milestone_acs row by primary key and inserts one
--   ac_removed history row; a need edit after Start inserts one need_edited row; a restore
--   one restored row; a tag archive or restore UPDATEs one tags row. History rows ride
--   milestone_events_milestone_id_created_at_idx and are never swept, like every
--   milestone_events row. The user FKs have no index, like actor_user_id's (0166 / 0168):
--   they fire only on a user delete.
--
-- RLS unchanged [std-36]: milestone_acs, milestone_events and tags each already carry their
-- own memex_id policy and are on RLS_TENANT_TABLES; the new columns sit inside them.
--
-- Revert: drizzle/reverts/0178_spec608_599_milestone_fixes.revert.sql (before 0177's).

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint

DO $$ BEGIN
  LOCK TABLE "users" IN SHARE ROW EXCLUSIVE MODE;
  LOCK TABLE "milestone_acs" IN ACCESS EXCLUSIVE MODE;
  LOCK TABLE "milestone_events" IN ACCESS EXCLUSIVE MODE;
END $$;
--> statement-breakpoint

-- 1. milestone_acs
ALTER TABLE "milestone_acs" DROP CONSTRAINT IF EXISTS "milestone_acs_status_valid";
--> statement-breakpoint
ALTER TABLE "milestone_acs"
  ADD CONSTRAINT "milestone_acs_status_valid"
  CHECK ("status" IN ('active', 'removed')) NOT VALID;
--> statement-breakpoint
ALTER TABLE "milestone_acs"
  ADD COLUMN IF NOT EXISTS "removed_at" timestamptz,
  ADD COLUMN IF NOT EXISTS "removed_by_user_id" uuid
    CONSTRAINT "milestone_acs_removed_by_user_id_users_id_fk"
    REFERENCES "users"("id") ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS "removed_by_name" text,
  ADD COLUMN IF NOT EXISTS "removal_reason" text;
--> statement-breakpoint
ALTER TABLE "milestone_acs" DROP CONSTRAINT IF EXISTS "milestone_acs_removal_matches_status";
--> statement-breakpoint
ALTER TABLE "milestone_acs"
  ADD CONSTRAINT "milestone_acs_removal_matches_status"
  CHECK (
    ("status" = 'removed') = ("removed_at" IS NOT NULL)
    AND ("removed_at" IS NULL) = ("removed_by_name" IS NULL)
    AND ("removed_at" IS NOT NULL OR ("removed_by_user_id" IS NULL AND "removal_reason" IS NULL))
    AND ("removal_reason" IS NULL OR length(btrim("removal_reason")) > 0)
  ) NOT VALID;
--> statement-breakpoint

-- 2. milestone_events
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
    'paused', 'unpaused', 'spec_phase_changed',
    'ac_removed', 'need_edited', 'restored'
  )) NOT VALID;
--> statement-breakpoint
ALTER TABLE "milestone_events" DROP CONSTRAINT IF EXISTS "milestone_events_reason_added_on_scope_change";
--> statement-breakpoint
ALTER TABLE "milestone_events"
  ADD CONSTRAINT "milestone_events_reason_added_on_scope_change"
  CHECK (
    "reason_added_at" IS NULL
    OR ("kind" IN ('spec_joined', 'spec_left', 'spec_archived', 'need_edited') AND "reason" IS NOT NULL)
  ) NOT VALID;
--> statement-breakpoint

-- Validate the four milestone CHECKs (see the lock profile: in this file, by design).
ALTER TABLE "milestone_acs" VALIDATE CONSTRAINT "milestone_acs_status_valid";
--> statement-breakpoint
ALTER TABLE "milestone_acs" VALIDATE CONSTRAINT "milestone_acs_removal_matches_status";
--> statement-breakpoint
ALTER TABLE "milestone_events" VALIDATE CONSTRAINT "milestone_events_kind_valid";
--> statement-breakpoint
ALTER TABLE "milestone_events" VALIDATE CONSTRAINT "milestone_events_reason_added_on_scope_change";
--> statement-breakpoint

-- 3. tags (last: see the lock profile). On production the out-of-band prep has already
-- done each step, and each is a no-op here.
ALTER TABLE "tags"
  ADD COLUMN IF NOT EXISTS "archived_at" timestamptz,
  ADD COLUMN IF NOT EXISTS "archived_by_user_id" uuid
    CONSTRAINT "tags_archived_by_user_id_users_id_fk"
    REFERENCES "users"("id") ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS "archived_by_name" text;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'tags_archived_stamps_only_when_archived' AND conrelid = 'tags'::regclass
  ) THEN
    ALTER TABLE "tags"
      ADD CONSTRAINT "tags_archived_stamps_only_when_archived"
      CHECK ("archived_at" IS NOT NULL OR ("archived_by_user_id" IS NULL AND "archived_by_name" IS NULL)) NOT VALID;
  END IF;
END $$;
--> statement-breakpoint
ALTER TABLE "tags" VALIDATE CONSTRAINT "tags_archived_stamps_only_when_archived";
--> statement-breakpoint
-- The backfill (see "THE ONE BACKFILL" and "THE BACKFILL'S COST" above): an archived
-- milestone's still-live tag is archived with the milestone's own stamps. Idempotent: a
-- tag already archived is skipped.
UPDATE "tags" AS t
   SET "archived_at" = d."archived_at",
       "archived_by_user_id" = d."archived_by_user_id",
       "archived_by_name" = d."archived_by_name"
  FROM "milestones" AS m
  JOIN "documents" AS d ON d."id" = m."document_id" AND d."memex_id" = m."memex_id"
 WHERE t."id" = m."tag_id"
   AND t."memex_id" = m."memex_id"
   AND d."archived_at" IS NOT NULL
   AND t."archived_at" IS NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "tags_memex_id_live_idx"
  ON "tags" ("memex_id") WHERE "archived_at" IS NULL;
--> statement-breakpoint

-- Assert what IF NOT EXISTS left behind — never trust a skip (0146).
DO $$
DECLARE
  idx_valid boolean;
  idx_def   text;
BEGIN
  SELECT i.indisvalid, pg_get_indexdef(i.indexrelid)
    INTO idx_valid, idx_def
    FROM pg_index i
    JOIN pg_class c ON c.oid = i.indexrelid
   WHERE c.relname = 'tags_memex_id_live_idx';
  IF idx_def IS NULL THEN
    RAISE EXCEPTION 'spec-599: tags_memex_id_live_idx does not exist after CREATE INDEX IF NOT EXISTS.';
  END IF;
  IF NOT idx_valid THEN
    RAISE EXCEPTION 'spec-599: tags_memex_id_live_idx exists but is INVALID: a CONCURRENTLY build from '
      'out-of-band/0178_spec599_tags_archive_prep.sql failed part-way. DROP INDEX CONCURRENTLY it, '
      're-run the prep, and confirm indisvalid before deploying.';
  END IF;
  IF idx_def NOT LIKE '%ON public.tags USING btree (memex_id) WHERE (archived_at IS NULL)' THEN
    RAISE EXCEPTION 'spec-599: the name tags_memex_id_live_idx is taken by another index: %', idx_def;
  END IF;
END $$;
