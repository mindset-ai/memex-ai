-- spec-629 — the retryable default-content state of a Memex made by workspace setup.
--
-- setup_seed_state is 'pending' from the moment setup commits until the default facets and
-- Standards are all in place, then 'done'. NULL means setup did not create this Memex, which
-- is every existing Memex, so no backfill. setup_seed_claimed_at is a short lease: one
-- request seeds at a time, and a crashed one stops blocking the retry once it expires.
--
-- ── STD-39, LOCK PROFILE ──
--   • ADD COLUMN of a nullable column with no default is catalogue-only.
--   • ADD CONSTRAINT scans memexes under ACCESS EXCLUSIVE to validate; every row is NULL
--     here and the table is small (the same shape as 0183).
--   • One table, so no lock-order cycle can form, and lock_timeout bounds the wait. The e2e
--     cold-template build runs statements in autocommit, where SET LOCAL only warns.
--   • No index: the only reader starts from the caller's own org memberships.
--
-- memexes is not a tenant table, so RLS is unaffected [std-36].
--
-- Revert: drizzle/reverts/0185_spec629_memex_setup_seed.revert.sql

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint

ALTER TABLE "memexes" ADD COLUMN IF NOT EXISTS "setup_seed_state" text;
--> statement-breakpoint

ALTER TABLE "memexes" ADD COLUMN IF NOT EXISTS "setup_seed_claimed_at" timestamp with time zone;
--> statement-breakpoint

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'memexes_setup_seed_state_valid'
  ) THEN
    ALTER TABLE "memexes"
      ADD CONSTRAINT "memexes_setup_seed_state_valid"
      CHECK ("setup_seed_state" IS NULL OR "setup_seed_state" IN ('pending', 'done'));
  END IF;
END $$;
--> statement-breakpoint

SET LOCAL lock_timeout TO DEFAULT;
