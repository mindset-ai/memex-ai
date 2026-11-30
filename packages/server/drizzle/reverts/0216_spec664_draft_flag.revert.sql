-- spec-664 t-1: revert 0216 + 0217 — the draft flag columns and the not-draft CHECK.
--
-- DEPLOY THE PREVIOUS RELEASE FIRST. The current code selects and writes the draft_*
-- columns (every full-row document read, services/spec-draft.ts), so dropping them under
-- it breaks those paths. Roll the service back, then run this.
--
-- Dropping the columns clears every Draft flag. The Specs 0216 moved from the draft phase
-- to specify are NOT moved back: which ones they were is not recorded, and dec-2 holds
-- that they were never drafts by choice. The Org additions moved to specify stay there;
-- the wider target CHECK goes back so 'draft' is admitted again.
--
-- Then un-record both files so the runner would apply them again:
--   psql "$DATABASE_URL" -c "DELETE FROM manual_migrations WHERE filename IN ('0216_spec664_draft_flag', '0217_spec664_draft_flag_validate');"

BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE "documents" DROP CONSTRAINT IF EXISTS "documents_spec_not_draft";
ALTER TABLE "documents" ALTER COLUMN "status" SET DEFAULT 'draft';
ALTER TABLE "documents" DROP CONSTRAINT IF EXISTS "documents_draft_attribution_together";
ALTER TABLE "documents" DROP CONSTRAINT IF EXISTS "documents_draft_channel_valid";
ALTER TABLE "documents" DROP COLUMN IF EXISTS "draft_channel";
ALTER TABLE "documents" DROP COLUMN IF EXISTS "draft_by_name";
ALTER TABLE "documents" DROP COLUMN IF EXISTS "draft_by_user_id";
ALTER TABLE "documents" DROP COLUMN IF EXISTS "draft_at";

ALTER TABLE "org_scaffold_additions" DROP CONSTRAINT IF EXISTS "org_scaffold_additions_target_phase_valid";
ALTER TABLE "org_scaffold_additions"
  ADD CONSTRAINT "org_scaffold_additions_target_phase_valid"
  CHECK ("target_phase" IS NULL OR "target_phase" IN ('draft', 'specify', 'build', 'verify', 'done'));

COMMIT;
