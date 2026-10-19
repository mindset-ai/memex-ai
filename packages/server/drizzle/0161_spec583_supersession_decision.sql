-- spec-583 t-11 (dec-6, ac-32) — the decision a supersession proposal was filed
-- under, as a column.
--
-- dec-6 lets a resolved decision on Spec X propose a change to a criterion on Spec
-- Y. The done-gate must then refuse to close X while such a proposal is
-- unaccepted, not only Y. Y's gate already finds the proposal through the
-- criterion (`acs.brief_id`). X's needs the proposal's CAUSE, which until now lived
-- only inside the comment body ({before, after, decisionId}). The gate asks
-- columns, never prose [std-32: a load-bearing field a reader filters on is a
-- column], so the cause gets one, mirroring `drift_decision_id` (0128).
--
-- ON DELETE SET NULL, like drift_decision_id: a deleted decision must never delete
-- the proposal. The accept refuses one whose decision no longer exists anyway.
--
-- ── BACKFILL ──
-- Every AC proposal row (ac_id IS NOT NULL, comment_type 'plan_revision'), open or
-- resolved, gets its decision id copied out of the fenced JSON. The pattern is
-- ANCHORED ON THE FENCE: the body is headline + the raw, unescaped rationale + the
-- fence + JSON, and a rationale quoting an old proposal's `"decisionId":"<uuid>"`
-- comes first, so an unanchored match would take the rationale's id [PR #864
-- review]. After the fence, the first unescaped `"decisionId":"` is the key itself:
-- `before`/`after` are JSON strings, where a quote reads `\"`. No `::jsonb` cast —
-- one malformed historical body would fail the whole migration; a row the pattern
-- misses keeps NULL. The join to `decisions` (same Memex) keeps the FK satisfied and
-- skips an id that no longer resolves. No cross-Spec proposal exists in prod yet (t-9 has not been
-- released), so before the backfill every open proposal is already covered by the
-- criterion branch of the gate; the backfill makes the column true for history too.
--
-- ── STD-39, LOCK PROFILE ──
--   apply-hand-migrations.mjs runs a file's statements in ONE transaction, and locks
--   accumulate until COMMIT. So this file holds ACCESS EXCLUSIVE on doc_comments from
--   step 1 to the end, and only cheap work happens here:
--   1. ADD COLUMN nullable, no default, NO inline FK: catalog-only, no rewrite.
--   2. The FK is added NOT VALID: catalog-only, no scan.
--   3. The backfill touches the AC proposals only (served by
--      doc_comments_ac_proposal_idx, partial on ac_id IS NOT NULL): hundreds of rows.
--      doc_comments has no trigger, so the UPDATE touches nothing else.
--   4. lock_timeout bounds the wait for every lock (as 0160).
--   The FK's VALIDATE — a full scan of doc_comments — is NOT here: it is 0162, its own
--   file and so its own transaction, where it runs under SHARE UPDATE EXCLUSIVE and
--   blocks neither reads nor writes. Inside this file it would scan under the
--   ACCESS EXCLUSIVE already held [PR #864 review].
--
-- No index: the gate reads open AC proposals through doc_comments_ac_proposal_idx
-- and filters this column on that small set.
--
-- RLS posture unchanged [std-36] — a column on an already-policied table.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint

ALTER TABLE "doc_comments" ADD COLUMN IF NOT EXISTS "supersession_decision_id" uuid;
--> statement-breakpoint

ALTER TABLE "doc_comments" DROP CONSTRAINT IF EXISTS "doc_comments_supersession_decision_id_decisions_id_fk";
--> statement-breakpoint

ALTER TABLE "doc_comments"
  ADD CONSTRAINT "doc_comments_supersession_decision_id_decisions_id_fk"
  FOREIGN KEY ("supersession_decision_id") REFERENCES "decisions"("id") ON DELETE SET NULL
  NOT VALID;
--> statement-breakpoint

UPDATE "doc_comments" AS c
SET "supersession_decision_id" = d."id"
FROM "decisions" AS d
WHERE c."ac_id" IS NOT NULL
  AND c."comment_type" = 'plan_revision'
  AND c."supersession_decision_id" IS NULL
  AND d."memex_id" = c."memex_id"
  AND d."id"::text = substring(c."content" from '~~~proposed-statement.*?"decisionId":"([0-9a-f-]{36})"');
