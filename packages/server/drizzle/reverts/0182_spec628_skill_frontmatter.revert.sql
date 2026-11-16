-- spec-628: revert 0182 — documents.skill_frontmatter.
--
-- DEPLOY THE PREVIOUS RELEASE FIRST: the current code writes skill_frontmatter on every
-- Skill create and every edit that supplies a SKILL.md, and reads it on every get_skill.
--
-- DISCARDS: every stored optional SKILL.md frontmatter field (license, compatibility,
-- metadata, allowed-tools). Skills then read back with name and description only, as
-- before 0182.
--
-- Lock profile: DROP COLUMN is catalogue-only; ACCESS EXCLUSIVE on documents for the
-- instant of the change, one table, lock_timeout bounds the wait.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint

ALTER TABLE "documents" DROP COLUMN IF EXISTS "skill_frontmatter";
--> statement-breakpoint

SET LOCAL lock_timeout TO DEFAULT;
