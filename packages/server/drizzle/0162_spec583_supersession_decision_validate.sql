-- spec-583 t-11 — validate 0161's foreign key, in its OWN transaction.
--
-- apply-hand-migrations.mjs runs each file in one transaction. Had this VALIDATE
-- stayed in 0161, it would have scanned doc_comments under the ACCESS EXCLUSIVE lock
-- 0161's ADD COLUMN already held, blocking every comment read and write for the scan.
-- Alone here, it takes SHARE UPDATE EXCLUSIVE, which blocks neither [std-39].
--
-- It cannot fail: 0161's backfill writes only ids joined to `decisions`, and every
-- write since goes through proposeAcSupersession with a live decision id.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint

ALTER TABLE "doc_comments" VALIDATE CONSTRAINT "doc_comments_supersession_decision_id_decisions_id_fk";
