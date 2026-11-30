-- spec-664 t-1 (dec-1, dec-2; ac-6, ac-10) — Draft becomes a flag beside the phase.
--
-- dec-1: Draft is a deliberate act, like a draft pull request: a flag a person sets on a
-- Spec in ANY phase and clears again, which never moves the phase. The 'draft' phase
-- value is retired for Specs; the pipeline is specify → build → verify → done.
--
--   documents.draft_at          timestamptz, nullable. Set = flagged draft; NULL = not.
--                               The time the open draft flag was set.
--   documents.draft_by_user_id  WHO set it [std-32]. No FK, as grounded_by_user_id and
--                               placed_by_user_id: the column is attribution, and a user
--                               deleted later must not refuse or rewrite it.
--   documents.draft_by_name     the denormalised display snapshot stamped at write, so a
--                               rename cannot rewrite who marked it [std-32].
--   documents.draft_channel     HOW: one of the std-32 surfaces, CHECKed below.
--
-- The four are set together when a Spec is marked draft and cleared together when it is
-- marked ready (services/spec-draft.ts, through mutate() [std-8]); the CHECK
-- documents_draft_attribution_together makes a half-set flag unrepresentable.
-- dec-3: the flag is a label only. Nothing gates on it, so no index: every reader of it
-- already loads the row it sits on (the Specs list, the board, the Spec page).
--
-- dec-2: every Spec sitting in the draft PHASE today got there by default (create_doc
-- over MCP started every Spec there), so this file moves each one to specify, UNFLAGGED.
-- From here on Draft exists only where someone chose it. status_changed_at is left
-- alone on purpose: those Specs have effectively been in the planning phase since that
-- time, so the in-phase age the Insights page reads stays honest. No activity row and no
-- milestone history row is written: it is a vocabulary correction, not a person's act,
-- and draft and specify both counted as "not started" for a milestone [std-55 cl-7], so
-- no Spec stops or starts counting.
--
-- Then documents_spec_not_draft refuses a Spec in the draft phase from any path, ever
-- again. documents_status_valid keeps 'draft' in its set because other document types
-- (free documents, execution plans) still start there.
--
-- org_scaffold_additions: an Org's guidance block targeted at the draft PHASE would never
-- fire again, so its target moves to specify — the phase the draft prompt always mirrored
-- — and the target CHECK drops 'draft' (0078's pattern for plan → specify).
--
-- ── STD-39, LOCK PROFILE ──
--   apply-hand-migrations.mjs runs this file in ONE transaction; locks are held to COMMIT.
--   • ADD COLUMN ×4, nullable, no default: catalogue-only on Postgres 11+, no rewrite.
--     ACCESS EXCLUSIVE on documents for the catalogue write only.
--   • The UPDATE touches only Spec rows in the draft phase (a few hundred at most on
--     prod; the documents_memex_id_idx is not needed — the planner seq-scans documents,
--     which is thousands of rows). Row locks on the matched rows only.
--   • The status DEFAULT moves from 'draft' to 'specify': catalogue-only, no rewrite.
--   • Every new CHECK is added NOT VALID: a catalogue write, no scan. The VALIDATEs live
--     in 0217, in their own transaction, as 0169/0170 do — here they would scan
--     documents while this file still holds ACCESS EXCLUSIVE on it. NOT VALID still
--     enforces every new row and every update from this commit on.
--   • org_scaffold_additions: tiny (a handful of rows per Org). UPDATE + CHECK swap.
--     Lock order documents → org_scaffold_additions; no live path writes both.
--   • lock_timeout bounds every wait: if live traffic holds either table for 5s the file
--     fails fast, nothing is half-applied, and the next deploy retries it.
--
-- GROWTH. Four columns on documents, NULL on every row but the few a person flags.
--
-- RLS unchanged [std-36]: columns and CHECKs on already-policied tables.
--
-- Revert: drizzle/reverts/0216_spec664_draft_flag.revert.sql (covers 0217 too).

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint

ALTER TABLE "documents" ADD COLUMN IF NOT EXISTS "draft_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "documents" ADD COLUMN IF NOT EXISTS "draft_by_user_id" uuid;
--> statement-breakpoint
ALTER TABLE "documents" ADD COLUMN IF NOT EXISTS "draft_by_name" text;
--> statement-breakpoint
ALTER TABLE "documents" ADD COLUMN IF NOT EXISTS "draft_channel" text;
--> statement-breakpoint

ALTER TABLE "documents" DROP CONSTRAINT IF EXISTS "documents_draft_channel_valid";
--> statement-breakpoint
ALTER TABLE "documents"
  ADD CONSTRAINT "documents_draft_channel_valid"
  CHECK ("draft_channel" IN ('rest_ui', 'mcp', 'in_app_agent', 'server')) NOT VALID;
--> statement-breakpoint

-- The when and the how travel together: a flag with no channel, or attribution with no
-- flag, is a defect [std-32]. The user and the name may be NULL (an unattributed act).
ALTER TABLE "documents" DROP CONSTRAINT IF EXISTS "documents_draft_attribution_together";
--> statement-breakpoint
ALTER TABLE "documents"
  ADD CONSTRAINT "documents_draft_attribution_together"
  CHECK (
    ("draft_at" IS NULL) = ("draft_channel" IS NULL)
    AND ("draft_at" IS NOT NULL OR ("draft_by_user_id" IS NULL AND "draft_by_name" IS NULL))
  ) NOT VALID;
--> statement-breakpoint

-- dec-2: the default drafts become what they always were in practice — specify, unflagged.
UPDATE "documents"
   SET "status" = 'specify'
 WHERE "doc_type" = 'spec'
   AND "status" = 'draft';
--> statement-breakpoint

-- A row inserted with no status (raw SQL, a fixture, a future path) gets the first phase,
-- not 'draft': with the CHECK below a 'draft' default would refuse every key-less Spec
-- insert. Every service path names its status (createDocDraft), so other document types
-- are unaffected. SET DEFAULT is catalogue-only.
ALTER TABLE "documents" ALTER COLUMN "status" SET DEFAULT 'specify';
--> statement-breakpoint

ALTER TABLE "documents" DROP CONSTRAINT IF EXISTS "documents_spec_not_draft";
--> statement-breakpoint
ALTER TABLE "documents"
  ADD CONSTRAINT "documents_spec_not_draft"
  CHECK ("doc_type" <> 'spec' OR "status" <> 'draft') NOT VALID;
--> statement-breakpoint

UPDATE "org_scaffold_additions"
   SET "target_phase" = 'specify'
 WHERE "target_phase" = 'draft';
--> statement-breakpoint

ALTER TABLE "org_scaffold_additions" DROP CONSTRAINT IF EXISTS "org_scaffold_additions_target_phase_valid";
--> statement-breakpoint
ALTER TABLE "org_scaffold_additions"
  ADD CONSTRAINT "org_scaffold_additions_target_phase_valid"
  CHECK ("target_phase" IS NULL OR "target_phase" IN ('specify', 'build', 'verify', 'done')) NOT VALID;
