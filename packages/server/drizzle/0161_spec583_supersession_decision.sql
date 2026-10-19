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
--   1. ADD COLUMN nullable, no default, NO inline FK: catalog-only, no rewrite.
--   2. The FK is added NOT VALID (catalog only; SHARE ROW EXCLUSIVE on both tables
--      for the catalog write) and VALIDATEd last, under SHARE UPDATE EXCLUSIVE, which
--      blocks neither reads nor writes — 0160's pattern, rather than relying on an
--      inline REFERENCES to skip its scan.
--   3. The backfill touches the AC proposals only (served by
--      doc_comments_ac_proposal_idx, partial on ac_id IS NOT NULL): hundreds of rows.
--      SET LOCAL puts the file in ONE transaction, so the ACCESS EXCLUSIVE from step 1
--      is held through the backfill too: acceptable at that size, and why the
--      backfill is bounded by the partial index. doc_comments has no trigger, so the
--      UPDATE touches nothing else.
--   4. lock_timeout bounds the wait for every lock (as 0160).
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
--> statement-breakpoint

ALTER TABLE "doc_comments" VALIDATE CONSTRAINT "doc_comments_supersession_decision_id_decisions_id_fk";
