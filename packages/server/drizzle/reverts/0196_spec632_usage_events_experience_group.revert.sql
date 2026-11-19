-- Reverts 0196_spec632_usage_events_experience_group.sql.
SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
ALTER TABLE "usage_events" DROP COLUMN IF EXISTS "experience_group";
--> statement-breakpoint
SET LOCAL lock_timeout TO DEFAULT;
