-- spec-632 dec-6: reconciliation history and the baseline timeline.
--
-- journey_reconciliation_runs gains one row per scheduled run and the job trims it to a
-- fixed count [per std-39 cl-4]. journey_baseline_marks gains a row only for the baseline
-- start and each onboarding release. Both are new, operator-only tables holding counts,
-- with no tenant data, so they carry no tenant RLS.
--
-- Revert: drizzle/reverts/0198_spec632_journey_reconciliation.revert.sql

CREATE TABLE IF NOT EXISTS "journey_reconciliation_runs" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "env" text NOT NULL,
  "window_start" timestamp with time zone NOT NULL,
  "window_end" timestamp with time zone NOT NULL,
  "cohort_size" integer NOT NULL,
  "passing" boolean NOT NULL,
  "results" jsonb NOT NULL,
  "created_at" timestamp with time zone NOT NULL DEFAULT now()
);
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "journey_reconciliation_runs_created_idx"
  ON "journey_reconciliation_runs" ("created_at" DESC);
--> statement-breakpoint

CREATE TABLE IF NOT EXISTS "journey_baseline_marks" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "env" text NOT NULL,
  "kind" text NOT NULL,
  "label" text NOT NULL,
  "at" timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "journey_baseline_marks_kind_valid" CHECK ("kind" IN ('baseline_start', 'release'))
);
--> statement-breakpoint

CREATE UNIQUE INDEX IF NOT EXISTS "journey_baseline_marks_one_start"
  ON "journey_baseline_marks" ("env")
  WHERE "kind" = 'baseline_start';
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "journey_baseline_marks_env_at_idx"
  ON "journey_baseline_marks" ("env", "at");
