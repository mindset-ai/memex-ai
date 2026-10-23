-- spec-591 t-1: revert 0172 — issues.resolution_reason.
--
-- DEPLOY THE PREVIOUS RELEASE FIRST: the current code reads and writes the column (every
-- full-row issue read, and sign-off's Won't fix). Run this BEFORE 0171's revert.
--
-- Discards every recorded won't-fix reason. The issues keep their status; the reasons
-- also stand in their `issue_settled` history rows (milestone_events.reason), which 0171's
-- revert does not delete.
--
-- Lock profile: DROP COLUMN is catalogue-only but takes ACCESS EXCLUSIVE on issues until
-- COMMIT, so issues is unreadable for the file's milliseconds. It holds nothing else.
--
-- Then un-record the file so the runner would apply it again:
--   psql "$DATABASE_URL" -c "DELETE FROM manual_migrations WHERE filename = '0172_spec591_issue_resolution_reason';"

BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE "issues" DROP CONSTRAINT IF EXISTS "issues_resolution_reason_not_blank";
ALTER TABLE "issues" DROP COLUMN IF EXISTS "resolution_reason";

COMMIT;
