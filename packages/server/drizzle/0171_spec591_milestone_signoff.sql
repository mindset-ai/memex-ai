-- spec-591 t-1 (dec-7, dec-8, dec-9, dec-10; ac-15) — milestone sign-off and Done.
--
--   1. milestones: milestones_stage_valid widens to plan | in_progress | sign_off | done
--      (the shared MILESTONE_STAGES list, @memex/shared). done_at (timestamptz) and
--      done_record (jsonb, the dec-10 snapshot) are new, under
--      milestones_done_iff_stage_done: both set exactly when stage = 'done'. Mark done
--      writes both; reopen clears both (dec-9). rank_key is untouched, so a reopened
--      milestone returns to its place.
--   2. milestone_events: milestone_events_kind_valid gains ac_accepted,
--      ac_acceptance_withdrawn, spec_archived, spec_restored and issue_settled (dec-8).
--      stage_changed already covers every forward and backward move.
--   3. milestone_acs: exception text, under milestone_acs_exception_accepted: NULL, or
--      non-blank with accepted_at set (dec-7). And UNIQUE (id, memex_id), which the two
--      new tables' composite FKs reference (0166 gave milestone_acs none).
--   4. milestone_ac_specs (new, dec-7): one row per covering Spec. UNIQUE
--      (milestone_ac_id, spec_id). FKs (milestone_ac_id, memex_id) → milestone_acs and
--      (spec_id, memex_id) → documents, both ON DELETE CASCADE (spec-590's composite
--      shape: no link can cross Memexes even though FK checks bypass RLS). std-32
--      columns, channel NOT NULL. A link may name only a Spec carrying the milestone's
--      tag; the service checks that.
--   5. milestone_ac_evidence (new, dec-7): one row per evidence note, never edited.
--      body plain text, non-blank, at most 2000 characters (MILESTONE_AC_EVIDENCE_MAX in
--      @memex/shared; a test pins the two together). Composite FK to milestone_acs,
--      ON DELETE CASCADE. std-32 columns. Removal is a SOFT delete: removed_at,
--      removed_by_user_id and removed_by_name, under milestone_ac_evidence_removed_together
--      — the 0168 shape: name and time set together, and a user id never without them; the
--      id alone may be cleared by its users FK's ON DELETE SET NULL, as actor_user_id is.
--
-- No backfill: no milestone has left In progress, no AC has been accepted, and both new
-- tables are empty.
--
-- ── STD-39, LOCK PROFILE ──
--   apply-hand-migrations.mjs runs the file in ONE transaction; locks are held to COMMIT.
--   • First, explicitly, SHARE ROW EXCLUSIVE on documents, memexes and users: what the new
--     tables' FKs take on their parents (0166's order). That mode blocks writes to those
--     tables, never reads. Taking them FIRST, before any milestone table, means a live
--     request that writes documents and then touches a milestone table (the tag service,
--     a Spec archive) waits on this file without holding anything it wants.
--   • Then ACCESS EXCLUSIVE on milestones, milestone_acs and milestone_events, in that
--     order (the order milestone writes take them: lockMilestone, then the AC or event
--     row), for the CHECK swaps, the nullable ADD COLUMNs (catalogue-only, no rewrite),
--     and the UNIQUE index on milestone_acs. These are the small page-only milestone
--     tables: tens of rows per Memex, hundreds of events.
--   • A DEADLOCK IS POSSIBLE, narrowly, as in 0166: a milestone write that has already
--     locked its milestones row (lockMilestone) and then writes documents (rename,
--     archive) can cycle with this file holding documents and asking for milestones.
--     No order avoids both kinds of writer. Postgres detects it after deadlock_timeout
--     (1s, under the 5s lock_timeout) and aborts one side: if this file, it rolls back
--     whole and the next deploy retries it; if the request, it fails cleanly and its
--     caller retries. The window is the milliseconds the file runs.
--   • The CHECKs on existing tables go on NOT VALID and are then VALIDATEd in this same
--     file. apply-hand-migrations.mjs runs a whole file in ONE transaction, so here that
--     buys nothing over a plain ADD CONSTRAINT: the VALIDATE scans under the ACCESS
--     EXCLUSIVE the file already holds (0161/0162 and 0169/0170 gain from the split only
--     because their VALIDATE is a separate file). It is kept for uniformity with that
--     pattern, and it is acceptable because the three milestone tables it scans
--     (milestones, milestone_acs, milestone_events) are tiny. Each VALIDATE cannot fail:
--     every widened CHECK is strictly wider, and every existing row has stage plan /
--     in_progress, NULL done_at / done_record and NULL exception.
--   • issues.resolution_reason is NOT here. Its ADD COLUMN takes ACCESS EXCLUSIVE on
--     issues; asking for that while this file holds documents would let an ordinary
--     "write an issue, then touch its Spec" request deadlock with the deploy. 0172 runs
--     it in a transaction that holds nothing else (the 0166 / 0167 split).
--   • lock_timeout bounds every wait (as 0166 / 0168 / 0169): if live traffic holds any
--     of these tables for 5s the file fails fast, nothing is half-applied, and the next
--     deploy retries it.
--   The e2e cold-template build pipes each file through `psql -f` in autocommit, where
--   SET LOCAL only warns and each statement commits alone. Every statement is still
--   correct one at a time; the explicit LOCK sits in a DO block so psql does not refuse
--   a bare LOCK outside a transaction (as 0168).
--
-- ── WRITE-PATH COST AND GROWTH (std-39) ──
--   No existing write path changes. Every new row is a deliberate act — a person, or an
--   agent's covering link or evidence note: a handful per milestone AC and per sign-off.
--   done_record is one jsonb object per Done milestone, a few KB at most. Rows are kept
--   for the life of the milestone, with no age cap, because phase 2 reads them.
--   Indexes:
--   • milestone_ac_specs: the UNIQUE (milestone_ac_id, spec_id) index leads with
--     milestone_ac_id, so it serves an AC's links and the milestone_acs ON DELETE
--     CASCADE; a separate plain index on milestone_ac_id would duplicate it. A plain
--     index on spec_id serves the documents ON DELETE CASCADE, which would otherwise scan
--     the table across every Memex on each Spec delete.
--   • milestone_ac_evidence: a plain index on milestone_ac_id (an AC's notes, and the
--     cascade).
--   The user FKs (actor, remover) have no index: they fire only on a user delete, which
--   is rare (as 0166 / 0168). The memexes FKs have none either: a Memex delete is rarer
--   still, and both tables are tiny.
--
-- ── RLS (std-36) ──
--   Both new tables: ENABLE, never FORCE, with the `<table>_memex_isolation` policy of
--   0149 / 0166 (the nullif guard makes an unset tenant a deny), GRANTs to memex_app, and
--   listed in RLS_TENANT_TABLES (db/rls-tables.ts), which the pg-policy parity test
--   checks. The columns added to the three milestone tables inherit their 0166 policies.
--
-- Revert: drizzle/reverts/0171_spec591_milestone_signoff.revert.sql (after 0172's).

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint

DO $$ BEGIN
  LOCK TABLE "documents" IN SHARE ROW EXCLUSIVE MODE;
  LOCK TABLE "memexes" IN SHARE ROW EXCLUSIVE MODE;
  LOCK TABLE "users" IN SHARE ROW EXCLUSIVE MODE;
END $$;
--> statement-breakpoint

-- 1. milestones
ALTER TABLE "milestones" DROP CONSTRAINT IF EXISTS "milestones_stage_valid";
--> statement-breakpoint
ALTER TABLE "milestones"
  ADD CONSTRAINT "milestones_stage_valid"
  CHECK ("stage" IN ('plan', 'in_progress', 'sign_off', 'done')) NOT VALID;
--> statement-breakpoint
ALTER TABLE "milestones"
  ADD COLUMN IF NOT EXISTS "done_at" timestamptz,
  ADD COLUMN IF NOT EXISTS "done_record" jsonb;
--> statement-breakpoint
ALTER TABLE "milestones" DROP CONSTRAINT IF EXISTS "milestones_done_iff_stage_done";
--> statement-breakpoint
ALTER TABLE "milestones"
  ADD CONSTRAINT "milestones_done_iff_stage_done"
  CHECK (
    ("done_at" IS NOT NULL) = ("stage" = 'done')
    AND ("done_record" IS NOT NULL) = ("stage" = 'done')
  ) NOT VALID;
--> statement-breakpoint

-- 3. milestone_acs (before milestone_events: the order milestone writes take them)
ALTER TABLE "milestone_acs" ADD COLUMN IF NOT EXISTS "exception" text;
--> statement-breakpoint
ALTER TABLE "milestone_acs" DROP CONSTRAINT IF EXISTS "milestone_acs_exception_accepted";
--> statement-breakpoint
ALTER TABLE "milestone_acs"
  ADD CONSTRAINT "milestone_acs_exception_accepted"
  CHECK ("exception" IS NULL OR (length(btrim("exception")) > 0 AND "accepted_at" IS NOT NULL)) NOT VALID;
--> statement-breakpoint
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'milestone_acs_id_memex_id_key') THEN
    ALTER TABLE "milestone_acs" ADD CONSTRAINT "milestone_acs_id_memex_id_key" UNIQUE ("id", "memex_id");
  END IF;
END $$;
--> statement-breakpoint

-- 2. milestone_events
ALTER TABLE "milestone_events" DROP CONSTRAINT IF EXISTS "milestone_events_kind_valid";
--> statement-breakpoint
ALTER TABLE "milestone_events"
  ADD CONSTRAINT "milestone_events_kind_valid"
  CHECK ("kind" IN (
    'created', 'started', 'stage_changed', 'spec_joined', 'spec_left', 'rank_changed',
    'target_changed', 'owner_changed', 'assignees_changed', 'archived',
    'ac_accepted', 'ac_acceptance_withdrawn', 'spec_archived', 'spec_restored', 'issue_settled'
  )) NOT VALID;
--> statement-breakpoint

-- Validate the four CHECKs (see the lock profile: in this file, by design).
ALTER TABLE "milestones" VALIDATE CONSTRAINT "milestones_stage_valid";
--> statement-breakpoint
ALTER TABLE "milestones" VALIDATE CONSTRAINT "milestones_done_iff_stage_done";
--> statement-breakpoint
ALTER TABLE "milestone_acs" VALIDATE CONSTRAINT "milestone_acs_exception_accepted";
--> statement-breakpoint
ALTER TABLE "milestone_events" VALIDATE CONSTRAINT "milestone_events_kind_valid";
--> statement-breakpoint

-- 4. milestone_ac_specs
CREATE TABLE IF NOT EXISTS "milestone_ac_specs" (
  "id"              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "memex_id"        uuid NOT NULL,
  "milestone_ac_id" uuid NOT NULL,
  "spec_id"         uuid NOT NULL,
  "added_at"        timestamptz NOT NULL DEFAULT now(),
  "actor_user_id"   uuid,
  "actor_name"      text,
  "channel"         text NOT NULL,
  CONSTRAINT "milestone_ac_specs_memex_id_memexes_id_fk"
    FOREIGN KEY ("memex_id") REFERENCES "memexes"("id") ON DELETE CASCADE,
  CONSTRAINT "milestone_ac_specs_milestone_ac_memex_fk"
    FOREIGN KEY ("milestone_ac_id", "memex_id") REFERENCES "milestone_acs"("id", "memex_id")
    ON DELETE CASCADE,
  CONSTRAINT "milestone_ac_specs_spec_memex_fk"
    FOREIGN KEY ("spec_id", "memex_id") REFERENCES "documents"("id", "memex_id")
    ON DELETE CASCADE,
  CONSTRAINT "milestone_ac_specs_actor_user_id_users_id_fk"
    FOREIGN KEY ("actor_user_id") REFERENCES "users"("id") ON DELETE SET NULL,
  CONSTRAINT "milestone_ac_specs_milestone_ac_id_spec_id_unique" UNIQUE ("milestone_ac_id", "spec_id"),
  CONSTRAINT "milestone_ac_specs_channel_valid"
    CHECK ("channel" IN ('rest_ui', 'mcp', 'in_app_agent', 'server'))
);
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "milestone_ac_specs_spec_id_idx" ON "milestone_ac_specs" ("spec_id");
--> statement-breakpoint

-- 5. milestone_ac_evidence
CREATE TABLE IF NOT EXISTS "milestone_ac_evidence" (
  "id"                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "memex_id"           uuid NOT NULL,
  "milestone_ac_id"    uuid NOT NULL,
  "body"               text NOT NULL,
  "created_at"         timestamptz NOT NULL DEFAULT now(),
  "actor_user_id"      uuid,
  "actor_name"         text,
  "channel"            text NOT NULL,
  "removed_at"         timestamptz,
  "removed_by_user_id" uuid,
  "removed_by_name"    text,
  CONSTRAINT "milestone_ac_evidence_memex_id_memexes_id_fk"
    FOREIGN KEY ("memex_id") REFERENCES "memexes"("id") ON DELETE CASCADE,
  CONSTRAINT "milestone_ac_evidence_milestone_ac_memex_fk"
    FOREIGN KEY ("milestone_ac_id", "memex_id") REFERENCES "milestone_acs"("id", "memex_id")
    ON DELETE CASCADE,
  CONSTRAINT "milestone_ac_evidence_actor_user_id_users_id_fk"
    FOREIGN KEY ("actor_user_id") REFERENCES "users"("id") ON DELETE SET NULL,
  CONSTRAINT "milestone_ac_evidence_removed_by_user_id_users_id_fk"
    FOREIGN KEY ("removed_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL,
  CONSTRAINT "milestone_ac_evidence_body_valid"
    CHECK (length(btrim("body")) > 0 AND char_length("body") <= 2000),
  CONSTRAINT "milestone_ac_evidence_removed_together" CHECK (
    ("removed_at" IS NULL) = ("removed_by_name" IS NULL)
    AND ("removed_at" IS NOT NULL OR "removed_by_user_id" IS NULL)
  ),
  CONSTRAINT "milestone_ac_evidence_channel_valid"
    CHECK ("channel" IN ('rest_ui', 'mcp', 'in_app_agent', 'server'))
);
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "milestone_ac_evidence_milestone_ac_id_idx"
  ON "milestone_ac_evidence" ("milestone_ac_id");
--> statement-breakpoint

-- std-36: ENABLE, never FORCE, on both.
ALTER TABLE "milestone_ac_specs" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "milestone_ac_evidence" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint

DROP POLICY IF EXISTS "milestone_ac_specs_memex_isolation" ON "milestone_ac_specs";
--> statement-breakpoint
CREATE POLICY "milestone_ac_specs_memex_isolation" ON "milestone_ac_specs"
  USING (
    nullif(current_setting('app.memex_id', true), '') IS NOT NULL
    AND "memex_id" = current_setting('app.memex_id', true)::uuid
  )
  WITH CHECK (
    nullif(current_setting('app.memex_id', true), '') IS NOT NULL
    AND "memex_id" = current_setting('app.memex_id', true)::uuid
  );
--> statement-breakpoint

DROP POLICY IF EXISTS "milestone_ac_evidence_memex_isolation" ON "milestone_ac_evidence";
--> statement-breakpoint
CREATE POLICY "milestone_ac_evidence_memex_isolation" ON "milestone_ac_evidence"
  USING (
    nullif(current_setting('app.memex_id', true), '') IS NOT NULL
    AND "memex_id" = current_setting('app.memex_id', true)::uuid
  )
  WITH CHECK (
    nullif(current_setting('app.memex_id', true), '') IS NOT NULL
    AND "memex_id" = current_setting('app.memex_id', true)::uuid
  );
--> statement-breakpoint

GRANT SELECT, INSERT, UPDATE, DELETE ON "milestone_ac_specs", "milestone_ac_evidence" TO memex_app;
