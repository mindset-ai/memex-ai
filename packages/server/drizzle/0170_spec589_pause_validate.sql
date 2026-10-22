-- spec-589 t-1 — validate 0169's widened journal kind CHECK, in its OWN transaction.
--
-- apply-hand-migrations.mjs runs each file in one transaction. Had this VALIDATE stayed
-- in 0169, it would have scanned spec_lifecycle_events while 0169 still held ACCESS
-- EXCLUSIVE on documents (for paused_at) and on the journal (for the CHECK swap),
-- blocking every document read and write for the scan. Alone here it takes SHARE UPDATE
-- EXCLUSIVE on the journal only, which blocks neither reads nor inserts [std-39]; it
-- waits on, and holds up, only other DDL and vacuum.
--
-- It cannot fail: the new set of kinds is strictly wider than the one every existing
-- row was checked against.
--
-- Cost: one sequential scan of spec_lifecycle_events — rare deliberate acts, tens of
-- rows per year per Memex. t-12 records the row count on int and prod before deploy.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint

ALTER TABLE "spec_lifecycle_events" VALIDATE CONSTRAINT "spec_lifecycle_events_kind_valid";
