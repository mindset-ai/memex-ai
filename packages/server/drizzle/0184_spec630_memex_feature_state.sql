-- spec-630 — memexes.feature_state: which optional features a Memex has switched on.
--
-- NULL means every feature is on, which is every existing Memex, so no backfill. The
-- shape is MemexFeatureState in @memex/shared. jsonb because the whole value is replaced
-- and read as one; nothing indexes inside it. Nothing writes the column yet.
--
-- ── STD-39, LOCK PROFILE ──
--   A file of its own, split from 0183 (see there). ADD COLUMN of a nullable column with
--   no default is catalogue-only: no rewrite, no scan. It takes ACCESS EXCLUSIVE on
--   memexes, which every request reads, for the instant of the change. One table, so no
--   lock-order cycle can form, and lock_timeout bounds the wait. The e2e cold-template
--   build runs statements in autocommit, where SET LOCAL only warns.
--
-- memexes is not a tenant table, so RLS is unaffected [std-36].
--
-- Revert: drizzle/reverts/0184_spec630_memex_feature_state.revert.sql

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint

ALTER TABLE "memexes" ADD COLUMN IF NOT EXISTS "feature_state" jsonb;
--> statement-breakpoint

SET LOCAL lock_timeout TO DEFAULT;
