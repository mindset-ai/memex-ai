-- Reverts 0221_spec669_standard_plain_terms.sql.
--
-- ⚠ This drops every short name and plain sentence written so far. They are not derivable
-- from anything else: export them first if they should survive
--   (SELECT handle, short_name, plain_summary FROM documents WHERE short_name IS NOT NULL
--      OR plain_summary IS NOT NULL).
-- Roll the application back first, so nothing selects the columns while they go.
--
-- Then un-record the file so the runner would apply it again:
--   DELETE FROM manual_migrations WHERE filename = '0221_spec669_standard_plain_terms';

SET LOCAL lock_timeout = '3s';
--> statement-breakpoint

ALTER TABLE documents
  DROP COLUMN IF EXISTS short_name,
  DROP COLUMN IF EXISTS plain_summary;
