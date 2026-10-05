-- spec-511 t-11 — the memex-checkout plugin version that last used each hook key.
--
-- spec-511's folds rename the tools the plugin used to recognise by name; plugin
-- 0.3.0 reads the server's checkout signal instead (#792) and reports its own
-- version on every phone-home. A 0.2.0 plugin sends none, so a key whose last use
-- recorded NULL is a user still on the old plugin. That count is the gate for the
-- folds that rename the ARMING tools (t-12/t-13): after them a 0.2.0 plugin can no
-- longer bind a thread to a Spec at all.
--
-- One value per KEY (one key per user, spec-430), overwritten on each use, rather
-- than a column on every spec_checkout_edits row: the question is "who is on which
-- version now", not a history.
--
-- [per std-39] nullable, no default: a catalog-only ADD COLUMN, no rewrite, no
-- backfill (every existing key reads NULL = "no version reported yet", which is
-- exactly true). memex_hook_keys is small and read on every phone-home; the lock
-- is held for milliseconds, and lock_timeout bounds the wait for it (as 0154/0157).

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
ALTER TABLE "memex_hook_keys" ADD COLUMN IF NOT EXISTS "last_plugin_version" text;
