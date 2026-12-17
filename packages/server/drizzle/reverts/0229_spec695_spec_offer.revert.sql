-- Reverts 0229_spec695_spec_offer.sql.
--
-- ⚠ Every saved choice is lost, and everyone goes back to the default.
-- Roll the application back first, so nothing selects the column while it goes.
--
-- Then un-record the file so the runner would apply it again:
--   DELETE FROM manual_migrations WHERE filename = '0229_spec695_spec_offer';

SET LOCAL lock_timeout = '3s';
--> statement-breakpoint

ALTER TABLE users
  DROP COLUMN IF EXISTS spec_offer;
