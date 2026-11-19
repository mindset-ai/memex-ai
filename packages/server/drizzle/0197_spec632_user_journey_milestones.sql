-- spec-632 dec-4: once-per-user rungs of the activation ladder.
--
-- The primary key makes "first" atomic: INSERT ... ON CONFLICT DO NOTHING has one winner
-- under any concurrency. Growth is bounded at one row per user per rung, so no retention
-- job is needed [per std-39 cl-4]. New table, so nothing else is locked beyond the brief
-- FK check against users.
--
-- Global like users and usage_events: no tenant RLS [per std-35 cl-25].
--
-- Revert: drizzle/reverts/0197_spec632_user_journey_milestones.revert.sql

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "user_journey_milestones" (
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "milestone" text NOT NULL,
  "reached_at" timestamp with time zone NOT NULL DEFAULT now(),
  PRIMARY KEY ("user_id", "milestone")
);
--> statement-breakpoint

SET LOCAL lock_timeout TO DEFAULT;
