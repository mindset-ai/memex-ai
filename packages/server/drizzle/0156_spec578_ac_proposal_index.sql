-- spec-578 issue-2 (PR #752 post-merge review) — index EVERY supersession proposal by
-- ac_id, not only the open ones.
--
-- 0150 added doc_comments_open_ac_proposal_idx PARTIAL on
-- `ac_id IS NOT NULL AND resolved_at IS NULL`: right for the done-gate, which only asks
-- about open proposals. spec-578 dec-13 then made the Spec's AC read fetch open AND
-- resolved proposals in one query (the accepted proposal pairs a superseded AC with its
-- successor). A query without the resolved_at predicate cannot use that partial index,
-- so the planner scanned the Memex's whole comment set through
-- doc_comments_memex_doc_created_at_idx and filtered ac_id row by row — on an endpoint
-- AcPanel polls.
--
-- This index keeps the cheap part of 0150 (partial on `ac_id IS NOT NULL`: only
-- proposals carry an ac_id, so it stays tiny and costs nothing on ordinary comment
-- writes) and drops the resolved_at predicate so both readers can use it. The done-gate's
-- `ac_id = $1 AND resolved_at IS NULL` is served by it as well, so 0150's index is
-- redundant and is dropped.
--
-- In-band (not out-of-band CONCURRENTLY), as 0150 was for the same table. Being partial
-- limits the index's SIZE, not its build: CREATE INDEX still reads every doc_comments
-- row, under a SHARE lock that blocks comment writes while it runs. 0150 built the same
-- shape in-band without incident, so the expected pause is seconds; if doc_comments has
-- grown by an order of magnitude since, move this to drizzle/out-of-band/ with
-- CONCURRENTLY instead (and verify it landed — out-of-band files are applied by hand).
CREATE INDEX IF NOT EXISTS "doc_comments_ac_proposal_idx"
  ON "doc_comments" ("ac_id")
  WHERE "ac_id" IS NOT NULL;
--> statement-breakpoint
DROP INDEX IF EXISTS "doc_comments_open_ac_proposal_idx";
