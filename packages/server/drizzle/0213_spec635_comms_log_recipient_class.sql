-- spec-635 dec-5 (t-5): comms_log.recipient_class marks every logged communication as
-- 'external', 'internal' or 'test', so lifecycle numbers count only real people and
-- Backstage can filter the same way.
--
-- email_recipient_class(email) is the rule in SQL, the twin of classifyRecipient in
-- src/services/external-users.ts (external-users.spec-635.integration.test.ts holds the two to one table of
-- addresses). Backstage can call it directly. A domain is the text after the last @,
-- lower-cased:
--   internal  mindset.ai, memex.ai
--   test      example.com/.org/.net, example.*, *.test, *.invalid, *.local, *.localhost,
--             *.example, the bare names test/invalid/local/localhost/example, no domain
--   external  everything else
--
-- comms_log stores no addresses, so the class comes from users.email. A BEFORE INSERT
-- trigger fills it for every writer: the Postmark sender, Stripe, in-app comms, and an
-- old revision still serving while this deploy rolls out. That is why the column can be
-- NOT NULL without any write path being changed first.
--
-- Cost [per std-39]: comms_log is small (90-day retention, hundreds of rows a day). The
-- trigger adds one primary-key read of users per insert. ADD COLUMN without a default
-- is catalogue-only; the backfill UPDATE rewrites each row once. lock_timeout bounds the
-- wait for the ACCESS EXCLUSIVE lock the ALTERs take.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint

CREATE OR REPLACE FUNCTION email_recipient_class(email text) RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $fn$
  SELECT CASE
    WHEN d IN ('mindset.ai', 'memex.ai') THEN 'internal'
    WHEN d = '' OR d LIKE 'example.%'
      OR d IN ('example.com', 'example.org', 'example.net')
      OR d IN ('test', 'invalid', 'local', 'localhost', 'example')
      OR d LIKE '%.test' OR d LIKE '%.invalid' OR d LIKE '%.local'
      OR d LIKE '%.localhost' OR d LIKE '%.example' THEN 'test'
    ELSE 'external' END
  FROM (SELECT lower(trim(CASE WHEN position('@' in coalesce(email, '')) = 0 THEN ''
                          ELSE substring(email from '[^@]*$') END)) AS d) s
$fn$;
--> statement-breakpoint

ALTER TABLE "comms_log" ADD COLUMN IF NOT EXISTS "recipient_class" text;
--> statement-breakpoint

CREATE OR REPLACE FUNCTION comms_log_set_recipient_class() RETURNS trigger
LANGUAGE plpgsql AS $fn$
BEGIN
  IF NEW.recipient_class IS NULL THEN
    NEW.recipient_class := email_recipient_class((SELECT u.email FROM users u WHERE u.id = NEW.user_id));
  END IF;
  RETURN NEW;
END
$fn$;
--> statement-breakpoint

DROP TRIGGER IF EXISTS comms_log_recipient_class ON "comms_log";
--> statement-breakpoint

CREATE TRIGGER comms_log_recipient_class BEFORE INSERT ON "comms_log"
  FOR EACH ROW EXECUTE FUNCTION comms_log_set_recipient_class();
--> statement-breakpoint

UPDATE "comms_log" c
   SET "recipient_class" = email_recipient_class(u."email")
  FROM "users" u
 WHERE u."id" = c."user_id" AND c."recipient_class" IS NULL;
--> statement-breakpoint

ALTER TABLE "comms_log" ALTER COLUMN "recipient_class" SET NOT NULL;
--> statement-breakpoint

DO $$ BEGIN
  ALTER TABLE "comms_log" ADD CONSTRAINT "comms_log_recipient_class_valid"
    CHECK ("recipient_class" IN ('external', 'internal', 'test'));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint

SET LOCAL lock_timeout TO DEFAULT;
