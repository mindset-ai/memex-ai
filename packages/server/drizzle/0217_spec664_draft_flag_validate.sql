-- spec-664 t-1 — validate 0216's CHECKs, in their OWN transaction.
--
-- apply-hand-migrations.mjs runs each file in one transaction. Had these VALIDATEs stayed
-- in 0216, each would have scanned documents while 0216 still held ACCESS EXCLUSIVE on it,
-- blocking every document read and write for the scan. Alone here each takes SHARE UPDATE
-- EXCLUSIVE, which blocks neither reads nor writes [std-39]; it waits on, and holds up,
-- only other DDL and vacuum.
--
-- None can fail on a database 0216 migrated: the draft_* columns are NULL on every row
-- (so the channel and attribution CHECKs hold), 0216 moved every Spec out of the draft
-- phase, and it moved every draft-targeted Org addition to specify.
--
-- Cost: one sequential scan of documents per documents CHECK (thousands of rows) and one
-- of org_scaffold_additions (a handful of rows per Org).

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint

ALTER TABLE "documents" VALIDATE CONSTRAINT "documents_draft_channel_valid";
--> statement-breakpoint
ALTER TABLE "documents" VALIDATE CONSTRAINT "documents_draft_attribution_together";
--> statement-breakpoint
ALTER TABLE "documents" VALIDATE CONSTRAINT "documents_spec_not_draft";
--> statement-breakpoint
ALTER TABLE "org_scaffold_additions" VALIDATE CONSTRAINT "org_scaffold_additions_target_phase_valid";
