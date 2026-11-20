-- spec-635 dec-1 (t-1): lifecycle_sends is the permanent once-only record for lifecycle
-- email: welcome, activation.* and reactivation.*.
--
-- Until now, once-only rested on comms_log rows (hasComm). comms_log is pruned at 90
-- days (spec-6 dec-4), so every lifecycle email re-sent once its row aged out. That
-- caused the 2026-10-20 wave: about 440 repeat sends (spec-597). This table is
-- never pruned. One row per (user, key) means "this user has had, or is treated as
-- having had, this email". The unique constraint is the claim: a send path inserts
-- first, sends only if the insert won, and deletes its claim if the send fails.
--
-- status:
--   sent          the email went out (claimed by a live send, or backfilled from a
--                 surviving comms_log row)
--   assumed       backfill (t-2): eligible during the pruned era with no surviving
--                 record, so treated as sent to avoid a third copy
--   skipped_stale resume pass (t-10): eligible during the pause but past the email's
--                 useful window, so deliberately never sent
--
-- RLS: deliberately excluded, like comms_log (drizzle/0104). This is a cross-tenant,
-- user-keyed row written from background sends that have no tenant GUC
-- [per std-36]. It holds ids, a key and timestamps only. Grants come from the
-- public-schema default privileges set in 0081.
--
-- Cost [per std-39]: one indexed insert per candidate per tick. The unique index
-- serves both the claim and the existence check. CREATE TABLE on a new relation
-- takes no lock on existing tables. Idempotent (IF NOT EXISTS) for the hand-migration
-- runner.

CREATE TABLE IF NOT EXISTS "lifecycle_sends" (
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE cascade,
  "key" text NOT NULL,
  "status" text NOT NULL DEFAULT 'sent',
  "first_sent_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "lifecycle_sends_pkey" PRIMARY KEY ("user_id", "key"),
  CONSTRAINT "lifecycle_sends_status_valid" CHECK ("status" IN ('sent', 'assumed', 'skipped_stale'))
);
