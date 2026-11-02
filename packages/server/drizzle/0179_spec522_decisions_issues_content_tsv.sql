-- spec-522 dec-4 + dec-6 — index-serve the ⌘K decisions and issues full-text arms.
--
-- THE DEFECT. runDecisionFts / runIssueFts built `to_tsvector(...)` inline, per row and
-- TWICE (WHERE predicate + ts_rank), over every decision / issue in the Memex on every
-- search. Measured on prod 2026-11-02 for mindset-four (4 364 decisions, avg 3 178 chars,
-- spec-522 s-11): 2 918 ms for a query matching NOTHING, 4 458 ms for `agent` — 2.9 s
-- tokenising every row for the WHERE, then 1.5 s re-tokenising the 2 268 matches in
-- ts_rank. That one statement is nearly the whole ⌘K latency.
--
-- THE FIX. A materialised `content_tsv` column read by both the WHERE and ts_rank, with a
-- GIN index. dec-4 chose materialised over an expression index because an expression
-- index leaves the ts_rank half (~1.5 s) in place and fails silently if the expression
-- ever drifts.
--
-- ── WHY NOT `GENERATED ALWAYS AS … STORED` (dec-6) ──────────────────────────────────────
--
-- That was dec-4's original shape (the doc_sections/0027 pattern). On prod it REWRITES
-- `decisions` (12 950 rows, 245 MB with TOAST + indexes) under ACCESS EXCLUSIVE and
-- rebuilds every index on it — including the HNSW over 12 939 × 1 536-dim embeddings —
-- blocking every READ of decisions (search, get_doc, boards) for the duration [per std-39].
-- Tokenisation alone measured ~6 s single-threaded; the HNSW rebuild was unmeasurable
-- read-only and comes on top.
--
-- So: a plain nullable column (catalog-only, no rewrite), a trigger that keeps it equal to
-- the expression on every write that changes a source column, and a backfill + index
-- build that production gets from out-of-band/0179 — batched and CONCURRENTLY — BEFORE
-- this file reaches it.
--
-- ── RELATIONSHIP TO out-of-band/0179 (the spec-563 0145/0146 pattern) ───────────────────
--
-- Every step below is idempotent. On a database the prep has already run against (int,
-- prod) this file finds the column, the trigger, the filled rows and the valid index, and
-- changes nothing but the function body. On a fresh database (per-worker test DBs, the
-- e2e cold template, a new dev machine — none of which see out-of-band/) the tables are
-- empty or tiny, so the in-file backfill and the plain CREATE INDEX are instant.
--
-- §3 REFUSES rather than backfills a large table: a backfill here would hold this file's
-- locks for its whole duration (lock_timeout bounds the WAIT, not the HOLD — a backfill in
-- a DDL file stalled prod comment reads for 38 s on 2026-10-19). §5 then refuses to finish
-- if anything is left NULL or the index is missing / invalid, because the code that ships
-- with this file reads ONLY content_tsv: an unfilled row would silently drop out of search
-- (ac-3, ac-22). A failed deploy is the intended outcome of skipping the prep.
--
-- ⚠ PARITY. The trigger expressions are copied character-for-character from the inline
-- ones they replace (same coalesce, same ' ' separators, same field order, 'english').
-- Any drift reorders ts_rank. Guarded by search-fts-index.spec-522.integration.test.ts.

-- ── 0. Bound every lock wait (as 0161–0177) ─────────────────────────────────────────────
-- The runner holds ONE transaction for this whole file, so any table lock taken below is
-- held until COMMIT. lock_timeout bounds the WAIT behind a long reader — without it, every
-- read of decisions would queue behind our pending ACCESS EXCLUSIVE with no limit. The e2e
-- cold-template build runs each statement alone in autocommit, where SET LOCAL only warns.
SET LOCAL lock_timeout = '5s';
--> statement-breakpoint

-- ── 1. The columns — catalog-only, no rewrite (nullable, no default) ────────────────────
-- ⚠ `ADD COLUMN IF NOT EXISTS` takes ACCESS EXCLUSIVE EVEN WHEN THE COLUMN EXISTS (measured
-- on pg16, spec-522 PR #938 review H1), and the runner would then hold it through §3–§5.
-- On a database out-of-band/0179 already prepared (int, prod) that would make this
-- "no-op" file block every read of decisions for its whole duration. So the ALTER only
-- runs when the column is genuinely missing (fresh / test / dev databases): on a prepared
-- database this section takes no table lock at all.
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['decisions', 'issues'] LOOP
    IF NOT EXISTS (
      SELECT 1 FROM pg_attribute
       WHERE attrelid = t::regclass AND attname = 'content_tsv' AND NOT attisdropped
    ) THEN
      EXECUTE format('ALTER TABLE %I ADD COLUMN content_tsv tsvector', t);
    END IF;
  END LOOP;
END $$;
--> statement-breakpoint

-- ── 2. Keep them current — fire only when a SOURCE column changes ───────────────────────
-- `UPDATE OF <cols>` matters: decisions take heavy update traffic that never touches the
-- text (status, embeddings, actor stamps). A bare UPDATE trigger would re-tokenise ~3 kB
-- on every one of those writes.
CREATE OR REPLACE FUNCTION decisions_content_tsv_refresh() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW.content_tsv := to_tsvector('english',
    coalesce(NEW.title, '') || ' ' ||
    coalesce(NEW.context, '') || ' ' ||
    coalesce(NEW.resolution, ''));
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION issues_content_tsv_refresh() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW.content_tsv := to_tsvector('english',
    coalesce(NEW.title, '') || ' ' ||
    coalesce(NEW.body, ''));
  RETURN NEW;
END $$;
--> statement-breakpoint
-- CREATE [OR REPLACE] TRIGGER takes SHARE ROW EXCLUSIVE on the table (blocks writes), so it
-- too runs only when the trigger is missing. Replacing the FUNCTION bodies above takes no
-- table lock, which is how an expression change would reach a prepared database.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_trigger
                  WHERE tgrelid = 'decisions'::regclass
                    AND tgname = 'decisions_content_tsv_refresh' AND NOT tgisinternal) THEN
    CREATE TRIGGER decisions_content_tsv_refresh
      BEFORE INSERT OR UPDATE OF title, context, resolution ON decisions
      FOR EACH ROW EXECUTE FUNCTION decisions_content_tsv_refresh();
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger
                  WHERE tgrelid = 'issues'::regclass
                    AND tgname = 'issues_content_tsv_refresh' AND NOT tgisinternal) THEN
    CREATE TRIGGER issues_content_tsv_refresh
      BEFORE INSERT OR UPDATE OF title, body ON issues
      FOR EACH ROW EXECUTE FUNCTION issues_content_tsv_refresh();
  END IF;
END $$;
--> statement-breakpoint

-- ── 3. Backfill — only a SMALL remainder; refuse a large one ────────────────────────────
-- Threshold 2 000 rows: comfortably above any fresh / test / dev database, well below
-- int's and prod's tables. Above it, out-of-band/0179 was skipped — refuse and say so.
DO $$
DECLARE
  missing_decisions bigint;
  missing_issues    bigint;
BEGIN
  SELECT count(*) INTO missing_decisions FROM decisions WHERE content_tsv IS NULL;
  SELECT count(*) INTO missing_issues    FROM issues    WHERE content_tsv IS NULL;
  IF missing_decisions > 2000 OR missing_issues > 2000 THEN
    RAISE EXCEPTION
      'spec-522: % decisions and % issues have no content_tsv. Run '
      'drizzle/out-of-band/0179_spec522_content_tsv_prep.sql against this database '
      '(batched backfill + non-blocking GIN index build) BEFORE deploying — backfilling '
      'here would hold this migration''s locks for the whole backfill.',
      missing_decisions, missing_issues;
  END IF;
  -- Assigning a source column to itself fires `UPDATE OF` and recomputes via the
  -- trigger, so the expression lives in exactly one place.
  UPDATE decisions SET title = title WHERE content_tsv IS NULL;
  UPDATE issues    SET title = title WHERE content_tsv IS NULL;
END $$;
--> statement-breakpoint

-- ── 4. The indexes — skipped (no table lock) where out-of-band/0179 already built them ───
-- A plain CREATE INDEX takes SHARE (blocks writes) for the build, so it only runs when the
-- name is free: fresh / test / dev databases, where the table is tiny. §5 then checks that
-- whatever holds the name is the index we meant.
DO $$
BEGIN
  IF to_regclass('decisions_content_tsv_idx') IS NULL THEN
    CREATE INDEX decisions_content_tsv_idx ON decisions USING gin (content_tsv);
  END IF;
  IF to_regclass('issues_content_tsv_idx') IS NULL THEN
    CREATE INDEX issues_content_tsv_idx ON issues USING gin (content_tsv);
  END IF;
END $$;
--> statement-breakpoint

-- ── 5. Assert what §1–§4 left behind — never trust a skip ───────────────────────────────
DO $$
DECLARE
  idx       record;
  nulls     bigint;
BEGIN
  FOR idx IN
    SELECT t.tbl, c.oid, i.indisvalid, pg_get_indexdef(c.oid) AS def
      FROM (VALUES ('decisions', 'decisions_content_tsv_idx'),
                   ('issues',    'issues_content_tsv_idx')) AS t(tbl, name)
      LEFT JOIN pg_class c ON c.relname = t.name
      LEFT JOIN pg_index i ON i.indexrelid = c.oid
  LOOP
    IF idx.oid IS NULL THEN
      RAISE EXCEPTION 'spec-522: the GIN index on %.content_tsv does not exist.', idx.tbl;
    END IF;
    IF NOT idx.indisvalid THEN
      RAISE EXCEPTION
        'spec-522: the GIN index on %.content_tsv is INVALID — an interrupted CONCURRENTLY '
        'build. DROP INDEX CONCURRENTLY it and re-run out-of-band/0179.', idx.tbl;
    END IF;
    -- IF NOT EXISTS matches on the name alone (0142's near-miss) — confirm the name holds
    -- the index we meant.
    IF idx.def NOT LIKE '%USING gin (content_tsv)%' THEN
      RAISE EXCEPTION 'spec-522: the index name is taken by something else: %', idx.def;
    END IF;
  END LOOP;

  SELECT count(*) INTO nulls FROM decisions WHERE content_tsv IS NULL;
  IF nulls > 0 THEN
    RAISE EXCEPTION 'spec-522: % decisions still have a NULL content_tsv.', nulls;
  END IF;
  SELECT count(*) INTO nulls FROM issues WHERE content_tsv IS NULL;
  IF nulls > 0 THEN
    RAISE EXCEPTION 'spec-522: % issues still have a NULL content_tsv.', nulls;
  END IF;
END $$;
