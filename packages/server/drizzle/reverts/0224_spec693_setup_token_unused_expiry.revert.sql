-- Reverts 0224_spec693_setup_token_unused_expiry.sql.
--
-- ⚠ Every setup token still waiting for its first use stops expiring: with the column gone
-- it is an ordinary, permanent token. Revoke those first if that matters:
--   UPDATE mcp_tokens SET revoked_at = now()
--    WHERE unused_expires_at IS NOT NULL AND revoked_at IS NULL;
-- Roll the application back first, so nothing selects the column while it goes.
--
-- Then un-record the file so the runner would apply it again:
--   DELETE FROM manual_migrations WHERE filename = '0224_spec693_setup_token_unused_expiry';

SET LOCAL lock_timeout = '3s';
--> statement-breakpoint

ALTER TABLE mcp_tokens
  DROP COLUMN IF EXISTS unused_expires_at;
