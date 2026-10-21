-- spec-590 t-3 (dec-9, dec-10, dec-11, dec-12; ac-22, ac-27) — the milestone tables.
--
-- A milestone is a `documents` row (doc_type 'milestone', handle ms-N) plus its own
-- fields, which live in four new tables beside it rather than as nullable columns on
-- documents (dec-11). The two memexes settings are 0167, a file of their own (see the
-- lock profile below).
--
--   1. milestones (1:1 with documents). document_id is PK. (document_id, memex_id) is a
--      FK to documents(id, memex_id) ON DELETE CASCADE, so a milestone's tenant cannot
--      disagree with its document's (the spec-563 shape, 0148), and it is UNIQUE so the
--      three child tables can carry the same pair. tag_id is UNIQUE (one milestone per
--      tag) and ON DELETE RESTRICT (dec-12): a bound tag cannot be deleted; the tag
--      service refuses first and names the milestone. stage CHECK plan | in_progress
--      (spec-591 widens it). rank_key is a fractional key from @memex/shared's
--      keyBetween, `text COLLATE "C"` like documents.board_key, and CHECKed against the
--      same grammar. original_plan is set exactly when started_at is (written once by
--      Start, dec-9), and a started milestone always has a target date (dec-6).
--      `references` is the dec-5 list, read whole.
--      The Spec asks for a PARTIAL index on (memex_id, rank_key). The only natural
--      predicate, "not archived", is documents.archived_at, which an index on this table
--      cannot see, so the index is plain. The table holds tens of rows per Memex.
--   2. milestone_assignees: (milestone_id, user_id) as the primary key, memex_id,
--      added_at.
--   3. milestone_acs (dec-10): business acceptance, kept out of `acs` so every AC surface
--      still means "verified by tests". seq is unique per milestone (ac-N). status is a
--      closed CHECK with the one value this Spec writes, 'active'; acceptance is the
--      accepted_by / accepted_at / note columns, as on acs (spec-591 writes them).
--      std-32 columns, channel NOT NULL.
--   4. milestone_events (dec-9), modelled on spec_lifecycle_events (0149): a closed kind
--      CHECK of the ten day-one kinds, from_value / to_value as jsonb, reason nullable
--      but never blank, std-32 columns with channel NOT NULL. milestone_id, spec_id and
--      actor_user_id are SET NULL so no deletion erases the record; milestone_handle and
--      spec_handle are the snapshots that still read once those links are gone, and a
--      spec_joined / spec_left row must name its Spec. NOT activity_log:
--      activity-log-sweep.ts deletes its rows after 30 days, and this table is never swept.
--
-- TENANT CONSISTENCY. The three child tables reference milestones through the pair
-- (milestone_id, memex_id), so a child row in a different Memex from its milestone is
-- unrepresentable. milestone_events uses `ON DELETE SET NULL (milestone_id)` (a column
-- list, Postgres 15+; prod is Cloud SQL POSTGRES_17): only the link is cleared, memex_id
-- stays, and the row stays in its tenant. With milestone_id NULL the composite FK is not
-- checked (MATCH SIMPLE), which is what lets the record outlive the milestone.
--
-- ── STD-39, LOCK PROFILE ──
--   apply-hand-migrations.mjs runs a file's statements in ONE transaction, and locks
--   accumulate until COMMIT. Nothing here scans or rewrites an existing table.
--   • The only locks on EXISTING tables are the SHARE ROW EXCLUSIVE an inline FK takes
--     on its parent, held to COMMIT. That mode blocks writes to the parent, never reads.
--     They are acquired in this order, by the first CREATE TABLE: documents, memexes,
--     tags, users. Every later FK points at those four again (already held) or at the
--     new milestones table (ours). Validating a FK on an empty table reads nothing, and
--     every index is built on an empty table, so the whole file holds them for
--     milliseconds.
--   • What each parent's live traffic does while it is held: documents, tags and users
--     take app writes all day (doc edits, tag attach/remove, logins); memexes is written
--     rarely (settings, provisioning). Those writes queue behind the lock for the file's
--     duration and then proceed.
--   • A DEADLOCK IS POSSIBLE, narrowly, while the four locks are being acquired: an app
--     transaction that already holds a write lock on a parent LATER in the order (say
--     tags) and then writes one EARLIER (documents) can form a cycle with this file.
--     Postgres detects it after deadlock_timeout (1s, below the 5s lock_timeout) and
--     aborts ONE side. If that is this file, the whole transaction rolls back and the
--     next deploy retries it (everything is IF NOT EXISTS, and nothing is half-applied).
--     If it is the app transaction, that one request fails and is retried by its caller.
--     The window is the few milliseconds of acquisition, and taking no ACCESS EXCLUSIVE
--     lock on an existing table is what keeps reads unaffected throughout.
--   • That is why the memexes ADD COLUMNs are NOT here. ADD COLUMN takes ACCESS
--     EXCLUSIVE on memexes, which every request reads to resolve its Memex; asking for it
--     while holding SHARE ROW EXCLUSIVE on documents / tags / users would let an ordinary
--     "read memexes, then write documents" request deadlock with the deploy. 0167 runs
--     them in a transaction of their own that holds nothing else.
--   • lock_timeout bounds the wait for every lock (as 0160/0161/0163): if live traffic
--     holds a parent for 5s the file fails fast and the next deploy retries.
--   The e2e cold-template build pipes each file through `psql -f` in autocommit, where
--   SET LOCAL only warns and each statement commits alone. Every statement here is
--   still correct one at a time (each table is created before anything references it).
--
-- ── WRITE-PATH COST AND GROWTH (std-39) ──
--   No existing write path changes. milestone_events gains a row only on a deliberate
--   act (a Spec joining or leaving, a stage, rank, target, owner or assignee change):
--   tens to hundreds of rows per milestone per year, kept for the life of the milestone
--   with deliberately no age cap, because phase 2 reads the whole history. Since it is
--   never swept it grows without bound, so every access path is indexed:
--   • (milestone_id, created_at) serves one milestone's history, newest first;
--   • (memex_id, created_at) serves per-Memex reads and the memexes ON DELETE CASCADE,
--     which would otherwise scan every Memex's events;
--   • (spec_id) WHERE spec_id IS NOT NULL serves the SET NULL that a documents DELETE
--     fires, which would otherwise scan this table across all Memexes.
--   The owner / assignee / actor user FKs have no index: they fire only on a user
--   delete, which is rare. On milestone_events that is a scan of a growing table per
--   user delete; accepted for now (user deletion is an admin act, not a request path).
--
-- ── RLS (std-36) ──
--   All four tables: ENABLE, never FORCE, with the `<table>_memex_isolation` policy of
--   0149 (the nullif guard makes an unset tenant a deny instead of a cast error on a
--   fresh session), and listed in RLS_TENANT_TABLES (db/rls-tables.ts), which the
--   pg-policy parity test checks. 0081's default privileges already cover new tables;
--   the GRANTs are explicit anyway, as 0135 explains.
--
-- Revert: drizzle/reverts/0166_spec590_milestones.revert.sql (after 0167's).

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "milestones" (
  "document_id"   uuid PRIMARY KEY,
  "memex_id"      uuid NOT NULL,
  "tag_id"        uuid NOT NULL,
  "owner_user_id" uuid,
  "target_date"   date,
  "stage"         text NOT NULL DEFAULT 'plan',
  "rank_key"      text COLLATE "C" NOT NULL,
  "started_at"    timestamptz,
  "original_plan" jsonb,
  "references"    jsonb NOT NULL DEFAULT '[]'::jsonb,
  CONSTRAINT "milestones_document_id_memex_id_documents_fk"
    FOREIGN KEY ("document_id", "memex_id") REFERENCES "documents"("id", "memex_id") ON DELETE CASCADE,
  CONSTRAINT "milestones_memex_id_memexes_id_fk"
    FOREIGN KEY ("memex_id") REFERENCES "memexes"("id") ON DELETE CASCADE,
  CONSTRAINT "milestones_tag_id_tags_id_fk"
    FOREIGN KEY ("tag_id") REFERENCES "tags"("id") ON DELETE RESTRICT,
  CONSTRAINT "milestones_owner_user_id_users_id_fk"
    FOREIGN KEY ("owner_user_id") REFERENCES "users"("id") ON DELETE SET NULL,
  CONSTRAINT "milestones_document_id_memex_id_key" UNIQUE ("document_id", "memex_id"),
  CONSTRAINT "milestones_tag_id_unique" UNIQUE ("tag_id"),
  CONSTRAINT "milestones_stage_valid" CHECK ("stage" IN ('plan', 'in_progress')),
  CONSTRAINT "milestones_original_plan_iff_started"
    CHECK (("original_plan" IS NULL) = ("started_at" IS NULL)),
  CONSTRAINT "milestones_target_date_once_started"
    CHECK ("started_at" IS NULL OR "target_date" IS NOT NULL),
  CONSTRAINT "milestones_rank_key_valid"
    CHECK (length("rank_key") <= 256 AND ("rank_key" COLLATE "C") ~ '^[0-9A-Za-z]*[1-9A-Za-z]$')
);
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "milestones_memex_id_rank_key_idx"
  ON "milestones" ("memex_id", "rank_key");
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "milestone_assignees" (
  "milestone_id" uuid NOT NULL,
  "user_id"      uuid NOT NULL,
  "memex_id"     uuid NOT NULL,
  "added_at"     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "milestone_assignees_pkey" PRIMARY KEY ("milestone_id", "user_id"),
  CONSTRAINT "milestone_assignees_milestone_memex_fk"
    FOREIGN KEY ("milestone_id", "memex_id") REFERENCES "milestones"("document_id", "memex_id")
    ON DELETE CASCADE,
  CONSTRAINT "milestone_assignees_user_id_users_id_fk"
    FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE,
  CONSTRAINT "milestone_assignees_memex_id_memexes_id_fk"
    FOREIGN KEY ("memex_id") REFERENCES "memexes"("id") ON DELETE CASCADE
);
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "milestone_acs" (
  "id"            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "memex_id"      uuid NOT NULL,
  "milestone_id"  uuid NOT NULL,
  "seq"           integer NOT NULL,
  "statement"     text NOT NULL,
  "status"        text NOT NULL DEFAULT 'active',
  "accepted_by"   text,
  "accepted_at"   timestamptz,
  "note"          text,
  "actor_user_id" uuid,
  "actor_name"    text,
  "channel"       text NOT NULL,
  "created_at"    timestamptz NOT NULL DEFAULT now(),
  "updated_at"    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "milestone_acs_memex_id_memexes_id_fk"
    FOREIGN KEY ("memex_id") REFERENCES "memexes"("id") ON DELETE CASCADE,
  CONSTRAINT "milestone_acs_milestone_memex_fk"
    FOREIGN KEY ("milestone_id", "memex_id") REFERENCES "milestones"("document_id", "memex_id")
    ON DELETE CASCADE,
  CONSTRAINT "milestone_acs_actor_user_id_users_id_fk"
    FOREIGN KEY ("actor_user_id") REFERENCES "users"("id") ON DELETE SET NULL,
  CONSTRAINT "milestone_acs_milestone_id_seq_unique" UNIQUE ("milestone_id", "seq"),
  CONSTRAINT "milestone_acs_status_valid" CHECK ("status" IN ('active')),
  CONSTRAINT "milestone_acs_channel_valid"
    CHECK ("channel" IN ('rest_ui', 'mcp', 'in_app_agent', 'server'))
);
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "milestone_events" (
  "id"               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "memex_id"         uuid NOT NULL,
  "milestone_id"     uuid,
  "milestone_handle" text NOT NULL,
  "spec_id"          uuid,
  "spec_handle"      text,
  "kind"             text NOT NULL,
  "from_value"       jsonb,
  "to_value"         jsonb,
  "reason"           text,
  "actor_user_id"    uuid,
  "actor_name"       text,
  "channel"          text NOT NULL,
  "created_at"       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT "milestone_events_memex_id_memexes_id_fk"
    FOREIGN KEY ("memex_id") REFERENCES "memexes"("id") ON DELETE CASCADE,
  CONSTRAINT "milestone_events_milestone_memex_fk"
    FOREIGN KEY ("milestone_id", "memex_id") REFERENCES "milestones"("document_id", "memex_id")
    ON DELETE SET NULL ("milestone_id"),
  CONSTRAINT "milestone_events_spec_id_documents_id_fk"
    FOREIGN KEY ("spec_id") REFERENCES "documents"("id") ON DELETE SET NULL,
  CONSTRAINT "milestone_events_actor_user_id_users_id_fk"
    FOREIGN KEY ("actor_user_id") REFERENCES "users"("id") ON DELETE SET NULL,
  CONSTRAINT "milestone_events_kind_valid" CHECK ("kind" IN (
    'created', 'started', 'stage_changed', 'spec_joined', 'spec_left', 'rank_changed',
    'target_changed', 'owner_changed', 'assignees_changed', 'archived'
  )),
  CONSTRAINT "milestone_events_scope_change_names_its_spec"
    CHECK ("kind" NOT IN ('spec_joined', 'spec_left') OR "spec_handle" IS NOT NULL),
  CONSTRAINT "milestone_events_reason_not_blank"
    CHECK ("reason" IS NULL OR length(btrim("reason")) > 0),
  CONSTRAINT "milestone_events_channel_valid"
    CHECK ("channel" IN ('rest_ui', 'mcp', 'in_app_agent', 'server'))
);
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "milestone_events_milestone_id_created_at_idx"
  ON "milestone_events" ("milestone_id", "created_at");
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "milestone_events_memex_id_created_at_idx"
  ON "milestone_events" ("memex_id", "created_at");
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "milestone_events_spec_id_idx"
  ON "milestone_events" ("spec_id")
  WHERE "spec_id" IS NOT NULL;
--> statement-breakpoint

-- std-36: ENABLE, never FORCE, on all four.
ALTER TABLE "milestones" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "milestone_assignees" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "milestone_acs" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "milestone_events" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint

DROP POLICY IF EXISTS "milestones_memex_isolation" ON "milestones";
--> statement-breakpoint
CREATE POLICY "milestones_memex_isolation" ON "milestones"
  USING (
    nullif(current_setting('app.memex_id', true), '') IS NOT NULL
    AND "memex_id" = current_setting('app.memex_id', true)::uuid
  )
  WITH CHECK (
    nullif(current_setting('app.memex_id', true), '') IS NOT NULL
    AND "memex_id" = current_setting('app.memex_id', true)::uuid
  );
--> statement-breakpoint

DROP POLICY IF EXISTS "milestone_assignees_memex_isolation" ON "milestone_assignees";
--> statement-breakpoint
CREATE POLICY "milestone_assignees_memex_isolation" ON "milestone_assignees"
  USING (
    nullif(current_setting('app.memex_id', true), '') IS NOT NULL
    AND "memex_id" = current_setting('app.memex_id', true)::uuid
  )
  WITH CHECK (
    nullif(current_setting('app.memex_id', true), '') IS NOT NULL
    AND "memex_id" = current_setting('app.memex_id', true)::uuid
  );
--> statement-breakpoint

DROP POLICY IF EXISTS "milestone_acs_memex_isolation" ON "milestone_acs";
--> statement-breakpoint
CREATE POLICY "milestone_acs_memex_isolation" ON "milestone_acs"
  USING (
    nullif(current_setting('app.memex_id', true), '') IS NOT NULL
    AND "memex_id" = current_setting('app.memex_id', true)::uuid
  )
  WITH CHECK (
    nullif(current_setting('app.memex_id', true), '') IS NOT NULL
    AND "memex_id" = current_setting('app.memex_id', true)::uuid
  );
--> statement-breakpoint

DROP POLICY IF EXISTS "milestone_events_memex_isolation" ON "milestone_events";
--> statement-breakpoint
CREATE POLICY "milestone_events_memex_isolation" ON "milestone_events"
  USING (
    nullif(current_setting('app.memex_id', true), '') IS NOT NULL
    AND "memex_id" = current_setting('app.memex_id', true)::uuid
  )
  WITH CHECK (
    nullif(current_setting('app.memex_id', true), '') IS NOT NULL
    AND "memex_id" = current_setting('app.memex_id', true)::uuid
  );
--> statement-breakpoint

GRANT SELECT, INSERT, UPDATE, DELETE
  ON "milestones", "milestone_assignees", "milestone_acs", "milestone_events"
  TO memex_app;
