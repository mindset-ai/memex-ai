-- spec-628 t-1 (dec-2; ac-8) — a Skill keeps its optional SKILL.md frontmatter.
--
-- documents.skill_frontmatter json: every parsed SKILL.md frontmatter key other than
-- `name` (stored as `title`) and `description` (its own column) — `license`,
-- `compatibility`, `metadata`, `allowed-tools` (dec-1). createSkill and editSkill-with-
-- skill_md write it in the same UPDATE that writes description / skill_capabilities;
-- get_skill passes it to reconstructSkillMd. NULL means "no optional fields".
--
-- json, NOT jsonb: the key order as parsed from the YAML (top-level and inside
-- `metadata`) is stored verbatim, and get_skill re-emits the SKILL.md in that order;
-- js-yaml itself orders integer-like keys first. jsonb would re-sort object keys (by
-- length, then bytes). Nothing queries or indexes inside this column, so jsonb's
-- operators and GIN support buy nothing here. Values are stored as their JSON form.
--
-- Nullable, NO default, NO backfill: existing Skills stay NULL and read back exactly as
-- before this file (the fields they were submitted with were never stored and cannot be
-- recovered server-side). Every other docType leaves it NULL, like skill_capabilities
-- (0124).
--
-- ── STD-39, LOCK PROFILE ──
--   apply-hand-migrations.mjs runs the file in ONE transaction. ADD COLUMN of a nullable
--   column with no default is catalogue-only (no table rewrite, no scan), but it still
--   takes ACCESS EXCLUSIVE on documents, a hot table, for the instant of the catalogue
--   change. One table, one statement, so no lock-order cycle can form. lock_timeout
--   bounds the wait behind live traffic: the file fails fast and whole, and the next
--   deploy retries it. The e2e cold-template build runs files through `psql -f` in
--   autocommit, where SET LOCAL only warns; the ALTER is correct on its own.
--
-- RLS unchanged [std-36]: the column inherits documents' policy.
--
-- Revert: drizzle/reverts/0182_spec628_skill_frontmatter.revert.sql

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint

ALTER TABLE "documents" ADD COLUMN IF NOT EXISTS "skill_frontmatter" json;
--> statement-breakpoint

SET LOCAL lock_timeout TO DEFAULT;
