-- spec-455 t-2 (dec-2, ac-15) — validate 0163's three CHECKs, in their OWN transaction.
--
-- apply-hand-migrations.mjs runs each file in one transaction. Had these VALIDATEs stayed
-- in 0163, each would have scanned documents under the ACCESS EXCLUSIVE lock 0163's ADD
-- COLUMN already held, blocking every document read and write for the scans. Alone here,
-- VALIDATE CONSTRAINT takes SHARE UPDATE EXCLUSIVE, which blocks neither [std-39] (the
-- 0161/0162 split).
--
-- None can fail:
--   • documents_spec_has_board_key — 0163's backfill keyed every Spec that existed, and
--     every Spec inserted since got a key from the documents_assign_board_key trigger
--     (or carried its own). No path updates board_key to NULL.
--   • documents_board_key_valid — every key so far came from 0163's seed expression
--     (four base-62 digits + 'V') or from board_key_after, which only returns keys in
--     the grammar, at most 256 characters; an explicit key written since was checked
--     by the constraint itself (NOT VALID still checks new writes).
--   • documents_placed_channel_valid — placed_channel is NULL on every row; nothing
--     writes it until placement (t-3), which writes only the std-32 vocabulary.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint

ALTER TABLE "documents" VALIDATE CONSTRAINT "documents_spec_has_board_key";
--> statement-breakpoint

ALTER TABLE "documents" VALIDATE CONSTRAINT "documents_board_key_valid";
--> statement-breakpoint

ALTER TABLE "documents" VALIDATE CONSTRAINT "documents_placed_channel_valid";
