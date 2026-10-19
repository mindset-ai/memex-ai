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
-- resolved, gets its decision id copied out of the fenced JSON. The pattern matches
-- the serializer's unescaped `"decisionId":"<uuid>"`. JSON escaping guarantees a
-- statement quoting that text reads `\"decisionId\":\"…`, which cannot match. The
-- join to `decisions` (same Memex) keeps the FK satisfied and skips an id that no
-- longer resolves. No cross-Spec proposal exists in prod yet (t-9 has not been
-- released), so before the backfill every open proposal is already covered by the
-- criterion branch of the gate; the backfill makes the column true for history too.
--
-- ── STD-39, LOCK PROFILE ──
--   1. ADD COLUMN nullable, no default: catalog-only, no rewrite. The inline FK on an
--      all-NULL column validates without a scan; it takes SHARE ROW EXCLUSIVE on
--      `decisions` for the catalog write only.
--   2. The backfill touches the AC proposals only (served by
--      doc_comments_ac_proposal_idx, partial on ac_id IS NOT NULL): hundreds of rows.
--   3. lock_timeout bounds the wait for either lock (as 0160).
--
-- No index: the gate reads open AC proposals through doc_comments_ac_proposal_idx
-- and filters this column on that small set.
--
-- RLS posture unchanged [std-36] — a column on an already-policied table.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint

ALTER TABLE "doc_comments"
  ADD COLUMN IF NOT EXISTS "supersession_decision_id" uuid
  REFERENCES "decisions"("id") ON DELETE SET NULL;
--> statement-breakpoint

UPDATE "doc_comments" AS c
SET "supersession_decision_id" = d."id"
FROM "decisions" AS d
WHERE c."ac_id" IS NOT NULL
  AND c."comment_type" = 'plan_revision'
  AND c."supersession_decision_id" IS NULL
  AND d."memex_id" = c."memex_id"
  AND d."id"::text = substring(c."content" from '"decisionId":"([0-9a-f-]{36})"');
