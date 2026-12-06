-- spec-669 t-1 (dec-1) — a Standard's short name and one plain-language sentence.
--
-- WHAT THIS ADDS
--   documents.short_name     text, nullable. A few words that name the rule the way a
--                            person would say it ("Hide what you can't see").
--   documents.plain_summary  text, nullable. One plain-language sentence saying what the
--                            rule asks for. The Standards page shows these two on each
--                            card in place of the full formal title.
--
-- Both are written by the agent that creates or changes the Standard, or by a person in
-- the web app; the server never generates them on a request path (std-30 cl-6). NULL means
-- "not written yet", and the page falls back to the title. Nothing is backfilled here: the
-- one-off backfill is operator tooling that runs after the release (spec-669 t-9).
--
-- `documents.description` is NOT reused: it is the Skill dispatch key (spec-300 dec-12)
-- and one column with two meanings is how a reader gets the wrong one.
--
-- Only Standards use the columns today. They sit on `documents` because that is where a
-- Standard's title lives, and they ride the list read the page already makes.
--
-- ── LOCKS AND COST [per std-39] ─────────────────────────────────────────────────────────
-- ADD COLUMN of a nullable column with no default is catalogue-only on pg11+: no rewrite,
-- no scan. It takes ACCESS EXCLUSIVE on `documents` for the catalogue update only
-- (milliseconds), under lock_timeout so a busy table fails the deploy fast rather than
-- queueing every document read behind it. No index: the columns are read with the row and
-- never filtered or sorted on. No growth concern: two short strings on a table with one
-- row per document.
--
-- RLS [per std-36]: unchanged. `documents` keeps its existing tenant policy; a new column
-- needs no policy of its own, and nothing here enables, forces or adds one.
--
-- Revert: drizzle/reverts/0221_spec669_standard_plain_terms.revert.sql

SET LOCAL lock_timeout = '3s';
--> statement-breakpoint

ALTER TABLE documents
  ADD COLUMN IF NOT EXISTS short_name text,
  ADD COLUMN IF NOT EXISTS plain_summary text;
--> statement-breakpoint

SET LOCAL lock_timeout TO DEFAULT;
