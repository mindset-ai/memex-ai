-- spec-635 dec-1 (t-2): backfill lifecycle_sends, so that switching once-only from
-- comms_log to lifecycle_sends (0211) cannot re-send anything.
--
-- Two kinds of row:
--
-- 1. 'sent', from every surviving lifecycle row in comms_log (welcome, activation.*,
--    reactivation.*), keeping the earliest send time. These are the emails we can prove.
--
-- 2. 'assumed', for the pruned era. comms_log rows older than the earliest surviving row
--    are gone (90-day retention, spec-6 dec-4), so for anyone whose eligibility for a
--    key began before that horizon we cannot tell whether they got the email. We treat
--    them as having had it. Erring this way can only withhold an email, never repeat
--    one, which is the spec-597 failure this Spec exists to stop. Per key, the moment
--    eligibility begins:
--      welcome                         email_verified_at
--      activation.signed_in_dormant    email_verified_at + 3 days, never mcp.connected
--      activation.connected_inactive   first mcp.connected + 2 days
--      activation.connect_people       created_at + 12 days
--    activation.verified_milestone is not backfilled: users.first_ac_verified_at is its
--    durable gate and was never pruned. The 'assumed' set is a superset of the users
--    currently eligible, which is the safe direction.
--
-- 3. reactivation.dormant (dec-2) is new, but it sends the Win-back template that
--    activation.signed_in_dormant has sent since spec-480 dec-8. Everyone recorded under
--    the old key has already had that email, so they get an 'assumed' row for the new key.
--
-- The horizon is the earliest comms_log row of any type (retention prunes every type by
-- age). With no comms_log rows nothing was pruned, the horizon is NULL, and step 2
-- writes nothing.
--
-- Idempotent: every insert is ON CONFLICT DO NOTHING, so a re-run is a no-op and never
-- downgrades a 'sent' row. Run order: int deploys it first, prod after.
--
-- Cost [per std-39]: one pass over comms_log, users and the mcp.connected slice of
-- usage_events (actor index), at hundreds of rows. Inserts only into lifecycle_sends,
-- a new table nothing else reads under load yet. No lock on existing tables beyond
-- ordinary reads.

INSERT INTO "lifecycle_sends" ("user_id", "key", "status", "first_sent_at")
SELECT c."user_id", c."type", 'sent', min(COALESCE(c."sent_at", c."created_at"))
  FROM "comms_log" c
  JOIN "users" u ON u."id" = c."user_id"
 WHERE c."type" = 'welcome' OR c."type" LIKE 'activation.%' OR c."type" LIKE 'reactivation.%'
 GROUP BY c."user_id", c."type"
ON CONFLICT DO NOTHING;
--> statement-breakpoint

WITH horizon AS (
  SELECT min("created_at") AS at FROM "comms_log"
),
first_connect AS (
  SELECT "actor_user_id" AS user_id, min("occurred_at") AS at
    FROM "usage_events"
   WHERE "name" = 'mcp.connected' AND "actor_user_id" IS NOT NULL
   GROUP BY "actor_user_id"
),
eligible AS (
  SELECT u."id" AS user_id, 'welcome' AS key, u."email_verified_at" AS began
    FROM "users" u
   WHERE u."email_verified_at" IS NOT NULL
  UNION ALL
  SELECT u."id", 'activation.signed_in_dormant', u."email_verified_at" + interval '3 days'
    FROM "users" u
    LEFT JOIN first_connect f ON f.user_id = u."id"
   WHERE u."email_verified_at" IS NOT NULL AND f.user_id IS NULL
  UNION ALL
  SELECT f.user_id, 'activation.connected_inactive', f.at + interval '2 days'
    FROM first_connect f
  UNION ALL
  SELECT u."id", 'activation.connect_people', u."created_at" + interval '12 days'
    FROM "users" u
)
INSERT INTO "lifecycle_sends" ("user_id", "key", "status", "first_sent_at")
SELECT e.user_id, e.key, 'assumed', NULL
  FROM eligible e, horizon h
 WHERE e.began < h.at
ON CONFLICT DO NOTHING;
--> statement-breakpoint

INSERT INTO "lifecycle_sends" ("user_id", "key", "status", "first_sent_at")
SELECT "user_id", 'reactivation.dormant', 'assumed', NULL
  FROM "lifecycle_sends"
 WHERE "key" = 'activation.signed_in_dormant'
ON CONFLICT DO NOTHING;
