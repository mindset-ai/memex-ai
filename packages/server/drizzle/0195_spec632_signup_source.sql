-- spec-632 dec-3: carry approved signup source parameters to the account.
--
-- auth_tokens.signup_source holds them with a magic-link token, so a link opened in a
-- different browser keeps them. user_attributions.captured_via separates link-carried
-- rows from the older cookie path, and the partial unique index gives one link-carried
-- row per user however many requests race.
--
-- ── STD-39, LOCK PROFILE ──
--   Both ADD COLUMNs are nullable with no default: catalogue-only, no rewrite.
--   lock_timeout bounds the wait for ACCESS EXCLUSIVE on each table. The tables are taken
--   one at a time in the same order the magic-link path writes them. user_attributions is
--   very small, so a plain unique index build is brief; it holds a write lock only on it.
--
-- Revert: drizzle/reverts/0195_spec632_signup_source.revert.sql

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint

ALTER TABLE "auth_tokens" ADD COLUMN IF NOT EXISTS "signup_source" jsonb;
--> statement-breakpoint

ALTER TABLE "user_attributions" ADD COLUMN IF NOT EXISTS "captured_via" text;
--> statement-breakpoint

CREATE UNIQUE INDEX IF NOT EXISTS "user_attributions_signup_link_user_uniq"
  ON "user_attributions" ("user_id")
  WHERE "captured_via" = 'signup_link';
--> statement-breakpoint

SET LOCAL lock_timeout TO DEFAULT;
