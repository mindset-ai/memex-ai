-- Reverts 0195_spec632_signup_source.sql. Drops stored link-carried source fields.
SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
DROP INDEX IF EXISTS "user_attributions_signup_link_user_uniq";
--> statement-breakpoint
ALTER TABLE "user_attributions" DROP COLUMN IF EXISTS "captured_via";
--> statement-breakpoint
ALTER TABLE "auth_tokens" DROP COLUMN IF EXISTS "signup_source";
--> statement-breakpoint
SET LOCAL lock_timeout TO DEFAULT;
