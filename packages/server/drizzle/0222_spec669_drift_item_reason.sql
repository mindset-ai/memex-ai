-- spec-669 t-11 (dec-8 point 5) — one plain sentence saying why a drift item exists.
--
-- WHAT THIS ADDS
--   doc_comments.reason  text, nullable. The one-line reason the Inbox's Drift tab shows
--                        on each item's row ("The handler returns 403 where the rule says
--                        404"). Written by whoever files the item: the agent, through the
--                        three filing verbs (standard flag-drift, standard propose-change,
--                        ac_supersession propose), which require it; or the server, for the
--                        drift it files itself.
--
-- NULL means the item was filed before this column existed. The Inbox then shows the first
-- sentence of the item's body. Nothing is backfilled: the body is still there, and a
-- generated sentence would be a guess presented as the filer's reason.
--
-- Only drift and plan_revision comments carry a reason. Ordinary comments leave it NULL.
--
-- ── LOCKS AND COST [per std-39] ─────────────────────────────────────────────────────────
-- ADD COLUMN of a nullable column with no default is catalogue-only on pg11+: no rewrite,
-- no scan. It takes ACCESS EXCLUSIVE on `doc_comments` for the catalogue update only
-- (milliseconds), under lock_timeout so a busy table fails the deploy fast rather than
-- queueing every comment read behind it. No index: the column is read with the row and
-- never filtered or sorted on. Growth: one short sentence per drift item.
--
-- RLS [per std-36]: unchanged. `doc_comments` keeps its existing tenant policy; a new
-- column needs no policy of its own.
--
-- Revert: drizzle/reverts/0222_spec669_drift_item_reason.revert.sql

SET LOCAL lock_timeout = '3s';
--> statement-breakpoint

ALTER TABLE doc_comments
  ADD COLUMN IF NOT EXISTS reason text;
--> statement-breakpoint

SET LOCAL lock_timeout TO DEFAULT;
