-- spec-591 t-1 (dec-12; ac-15) — issues.resolution_reason, the won't-fix reason.
--
--   issues.resolution_reason  text, nullable, no default, under
--                             issues_resolution_reason_not_blank: NULL or non-blank.
--                             Sign-off's Won't fix requires it (the service, capped at
--                             ISSUE_RESOLUTION_REASON_MAX in @memex/shared); it stays
--                             optional everywhere else.
--
-- No backfill: no issue has a recorded reason today, so NULL is every row's true value.
--
-- ── STD-39, LOCK PROFILE ──
--   apply-hand-migrations.mjs runs the file in ONE transaction; locks are held to COMMIT.
--   • ACCESS EXCLUSIVE on issues, and nothing else. It is its own file so that this lock
--     is never requested while 0171 holds SHARE ROW EXCLUSIVE on documents (the 0166 /
--     0167 split, for the same deadlock reason): issue writes take issues, then their
--     Spec's documents row.
--   • ADD COLUMN, nullable, no default: catalogue-only on Postgres 11+, no rewrite.
--   • The CHECK goes on NOT VALID and is VALIDATEd in this same file. The whole file is
--     ONE transaction, so that buys nothing over a plain ADD CONSTRAINT: the VALIDATE
--     scans issues under the ACCESS EXCLUSIVE the ADD COLUMN already holds, and issue
--     reads and writes wait for that scan. It is kept for uniformity with 0171, and is
--     acceptable because issues is small (a handful of rows per Spec), so the scan is
--     milliseconds. It cannot fail: the column is new, so every row is NULL.
--   • lock_timeout bounds the wait (as 0166 / 0169 / 0171): if live traffic holds issues
--     for 5s the file fails fast, nothing is half-applied, and the next deploy retries it.
--
-- No index: nothing filters on the reason; it is read with its issue row.
--
-- GROWTH. One nullable column, set once per won't-fix act at sign-off.
--
-- RLS unchanged [std-36]: issues is already a tenant table; the column inherits its policy.
--
-- Revert: drizzle/reverts/0172_spec591_issue_resolution_reason.revert.sql (before 0171's).

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint

ALTER TABLE "issues" ADD COLUMN IF NOT EXISTS "resolution_reason" text;
--> statement-breakpoint

ALTER TABLE "issues" DROP CONSTRAINT IF EXISTS "issues_resolution_reason_not_blank";
--> statement-breakpoint

ALTER TABLE "issues"
  ADD CONSTRAINT "issues_resolution_reason_not_blank"
  CHECK ("resolution_reason" IS NULL OR length(btrim("resolution_reason")) > 0) NOT VALID;
--> statement-breakpoint

ALTER TABLE "issues" VALIDATE CONSTRAINT "issues_resolution_reason_not_blank";
