-- spec-660: revert 0218 — the doc_assets table.
--
-- DEPLOY THE PREVIOUS RELEASE FIRST: the current code reads doc_assets on every document read.
--
-- DISCARDS: every asset row (links, diagrams, image manifests). Image BYTES stay in the
-- storage bucket under assets/<memex>/<doc>/… and are orphaned; delete them by prefix if wanted.
--
-- Lock profile: DROP TABLE takes ACCESS EXCLUSIVE on doc_assets only (and SHARE ROW EXCLUSIVE on
-- its FK parents for the instant of the drop); lock_timeout bounds the wait.
--
-- Then un-record the file so the runner would apply it again:
--   DELETE FROM manual_migrations WHERE filename = '0218_spec660_doc_assets';

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint

DROP TABLE IF EXISTS "doc_assets";
--> statement-breakpoint

SET LOCAL lock_timeout TO DEFAULT;
