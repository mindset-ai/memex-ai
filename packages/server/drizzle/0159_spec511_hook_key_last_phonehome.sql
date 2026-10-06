-- spec-511 (#801 review M1) — when the memex-checkout PLUGIN last phoned home with
-- this key, as distinct from any use of it.
--
-- The checkout key is not only the plugin's: `memex-ai skill push` authenticates
-- with it too (routes/skills.ts, hook-key-or-session middleware), and that bumps
-- last_used_at without touching last_plugin_version. So "a recently used key with
-- no version" (0158) cannot tell a 0.2.0 plugin from someone who has no plugin at
-- all and pushes skills — a Cursor user, or a Claude Code user who skipped the
-- plugin step — and the out-of-date-plugin notice would tell them to update a
-- plugin they do not have. This column is set ONLY by the edit phone-home
-- (routes/spec-checkout.ts), so the notice's window reads plugin activity alone.
--
-- [per std-39] nullable, no default: a catalog-only ADD COLUMN, no rewrite. NO
-- BACKFILL, deliberately: last_used_at cannot say which past uses were the
-- plugin's. Every key starts NULL = "the plugin has not phoned home since this
-- shipped", and the first phone-home after deploy sets it — 0.2.0 plugins
-- included, which is exactly when the notice can begin to fire for them.
-- lock_timeout bounds the wait for the lock (as 0154 / 0157 / 0158).

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
ALTER TABLE "memex_hook_keys" ADD COLUMN IF NOT EXISTS "last_phonehome_at" timestamp with time zone;
