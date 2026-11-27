-- spec-646 dec-1 — Pulse is removed as a concept, so 'pulse' is no longer a Memex feature
-- slug (MEMEX_FEATURE_SLUGS in @memex/shared). Strip it from every stored feature state,
-- both where it was switched on (features.pulse) and where an admin switched it off
-- (off.pulse), so no row carries a key the code no longer knows.
--
-- NULL feature_state means every feature is on and holds no keys, so it is left alone.
-- Idempotent: `#-` on an absent path is a no-op and the WHERE skips rows without the key,
-- so a re-run writes nothing.
--
-- ── STD-39, COST + LOCK PROFILE ──
--   memexes is small (one row per Memex, thousands at most). The WHERE matches only rows
--   whose feature_state names pulse, so the UPDATE rewrites those rows once and takes
--   ROW EXCLUSIVE on memexes plus row locks on the matched rows; readers are not blocked.
--   lock_timeout bounds the wait behind any long transaction. memexes is not a tenant
--   table, so RLS is unaffected [std-36].
--
-- No revert: the removed keys only ever recorded that a deleted page was switched on.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint

UPDATE "memexes"
SET "feature_state" = "feature_state" #- '{features,pulse}' #- '{off,pulse}'
WHERE "feature_state" IS NOT NULL
  AND (("feature_state" -> 'features') ? 'pulse' OR ("feature_state" -> 'off') ? 'pulse');
--> statement-breakpoint

SET LOCAL lock_timeout TO DEFAULT;
