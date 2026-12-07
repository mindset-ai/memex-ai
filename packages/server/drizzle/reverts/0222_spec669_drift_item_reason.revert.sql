-- Reverts 0222_spec669_drift_item_reason.sql.
--
-- ⚠ This drops every one-line reason written so far. They are not derivable from anything
-- else: export them first if they should survive
--   (SELECT id, reason FROM doc_comments WHERE reason IS NOT NULL).
-- Roll the application back first, so nothing selects the column while it goes.
--
-- Then un-record the file so the runner would apply it again:
--   DELETE FROM manual_migrations WHERE filename = '0222_spec669_drift_item_reason';

SET LOCAL lock_timeout = '3s';
--> statement-breakpoint

ALTER TABLE doc_comments
  DROP COLUMN IF EXISTS reason;
