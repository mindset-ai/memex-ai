-- spec-522 dec-6 — OUT-OF-BAND prep for drizzle/0179_spec522_decisions_issues_content_tsv.sql.
--
-- Applied BY HAND with psql (autocommit — NOT through the hand-migration runner, which wraps
-- a file in one transaction and so can neither COMMIT between batches nor run CREATE INDEX
-- CONCURRENTLY). Run it against int, then prod, each BEFORE the release carrying 0179
-- reaches that env. Wrapper: packages/server/scripts/spec-522-apply-0179-prep.sh.
--
-- What it does, in the only safe order:
--   §1 add content_tsv (nullable, no default — catalog-only, no rewrite). Takes ACCESS
--      EXCLUSIVE for milliseconds; lock_timeout makes it give up rather than queue every
--      reader of decisions behind a long-running transaction. On a timeout, re-run.
--   §2 install the triggers FIRST, so every write from here on fills the column itself and
--      the backfill only ever chases a shrinking set.
--   §3 backfill in batches of 500, one transaction each (COMMIT inside the DO block):
--      row locks only, nothing held across batches. Idempotent and resumable — it only
--      touches `content_tsv IS NULL`, so an interrupted run is finished by re-running.
--   §4 CREATE INDEX CONCURRENTLY — blocks no reads and no writes.
--   §5 the verification table. The deliverable: every row MUST read nulls = 0, valid = t.
--
-- Rows are not HOT-updated (a wide new value), so each batch also inserts into every index
-- on the table, the HNSW one included. Measure the first batches on int before prod.
--
-- §1–§2 create exactly the objects 0179's §1–§2 create (same column, same function
-- bodies, same triggers), so the in-band file later finds them in place and skips them
-- without taking a table lock. Keep the function bodies identical: 0179 replaces them.

\set ON_ERROR_STOP on
\timing on

\echo '══ BEFORE ══'
SELECT 'decisions' AS tbl,
       (SELECT count(*) FROM information_schema.columns
         WHERE table_name = 'decisions' AND column_name = 'content_tsv') AS has_column,
       (SELECT count(*) FROM decisions) AS rows
UNION ALL
SELECT 'issues',
       (SELECT count(*) FROM information_schema.columns
         WHERE table_name = 'issues' AND column_name = 'content_tsv'),
       (SELECT count(*) FROM issues);

\echo '══ §1 columns ══'
SET lock_timeout = '3s';
ALTER TABLE decisions ADD COLUMN IF NOT EXISTS content_tsv tsvector;
ALTER TABLE issues ADD COLUMN IF NOT EXISTS content_tsv tsvector;
RESET lock_timeout;

\echo '══ §2 triggers ══'
CREATE OR REPLACE FUNCTION decisions_content_tsv_refresh() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW.content_tsv := to_tsvector('english',
    coalesce(NEW.title, '') || ' ' ||
    coalesce(NEW.context, '') || ' ' ||
    coalesce(NEW.resolution, ''));
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION issues_content_tsv_refresh() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW.content_tsv := to_tsvector('english',
    coalesce(NEW.title, '') || ' ' ||
    coalesce(NEW.body, ''));
  RETURN NEW;
END $$;

SET lock_timeout = '3s';
CREATE OR REPLACE TRIGGER decisions_content_tsv_refresh
  BEFORE INSERT OR UPDATE OF title, context, resolution ON decisions
  FOR EACH ROW EXECUTE FUNCTION decisions_content_tsv_refresh();
CREATE OR REPLACE TRIGGER issues_content_tsv_refresh
  BEFORE INSERT OR UPDATE OF title, body ON issues
  FOR EACH ROW EXECUTE FUNCTION issues_content_tsv_refresh();
RESET lock_timeout;

\echo '══ §3 backfill — 500 rows per transaction ══'
-- `SET title = title` fires `UPDATE OF title`, so the trigger computes the value: the
-- expression lives in one place. SKIP LOCKED steps around rows a live transaction holds;
-- the loop then comes back for them (it exits only when NO NULL row remains), because a
-- write that does not touch a source column does NOT fire the trigger and would leave
-- the row NULL.
DO $$
DECLARE
  n       integer;
  total   integer := 0;
  stalls  integer := 0;
BEGIN
  LOOP
    UPDATE decisions SET title = title
     WHERE id IN (SELECT id FROM decisions WHERE content_tsv IS NULL
                  LIMIT 500 FOR UPDATE SKIP LOCKED);
    GET DIAGNOSTICS n = ROW_COUNT;
    COMMIT;
    IF n > 0 THEN
      total := total + n;
      stalls := 0;
      RAISE NOTICE 'decisions: % filled', total;
    ELSIF NOT EXISTS (SELECT 1 FROM decisions WHERE content_tsv IS NULL) THEN
      EXIT;
    ELSE
      -- Every remaining NULL row is locked by a live transaction. Wait for it rather
      -- than exit: an UPDATE that does not touch a source column (status, embedding)
      -- does NOT fire the trigger, so that row would otherwise stay NULL.
      stalls := stalls + 1;
      IF stalls > 60 THEN
        RAISE EXCEPTION 'spec-522: % rows of decisions stayed locked for 60 s — re-run the prep.',
          (SELECT count(*) FROM decisions WHERE content_tsv IS NULL);
      END IF;
      PERFORM pg_sleep(1);
    END IF;
  END LOOP;
END $$;

DO $$
DECLARE
  n       integer;
  total   integer := 0;
  stalls  integer := 0;
BEGIN
  LOOP
    UPDATE issues SET title = title
     WHERE id IN (SELECT id FROM issues WHERE content_tsv IS NULL
                  LIMIT 500 FOR UPDATE SKIP LOCKED);
    GET DIAGNOSTICS n = ROW_COUNT;
    COMMIT;
    IF n > 0 THEN
      total := total + n;
      stalls := 0;
      RAISE NOTICE 'issues: % filled', total;
    ELSIF NOT EXISTS (SELECT 1 FROM issues WHERE content_tsv IS NULL) THEN
      EXIT;
    ELSE
      -- Every remaining NULL row is locked by a live transaction. Wait for it rather
      -- than exit: an UPDATE that does not touch a source column (status, embedding)
      -- does NOT fire the trigger, so that row would otherwise stay NULL.
      stalls := stalls + 1;
      IF stalls > 60 THEN
        RAISE EXCEPTION 'spec-522: % rows of issues stayed locked for 60 s — re-run the prep.',
          (SELECT count(*) FROM issues WHERE content_tsv IS NULL);
      END IF;
      PERFORM pg_sleep(1);
    END IF;
  END LOOP;
END $$;

\echo '══ §4 GIN indexes, CONCURRENTLY — do NOT interrupt (an aborted build leaves an INVALID index) ══'
CREATE INDEX CONCURRENTLY IF NOT EXISTS decisions_content_tsv_idx ON decisions USING gin (content_tsv);
CREATE INDEX CONCURRENTLY IF NOT EXISTS issues_content_tsv_idx ON issues USING gin (content_tsv);

\echo '══ §5 VERIFY — every row MUST read nulls = 0 and is_valid = t ══'
SELECT t.tbl,
       CASE t.tbl WHEN 'decisions' THEN (SELECT count(*) FROM decisions WHERE content_tsv IS NULL)
                  ELSE                  (SELECT count(*) FROM issues    WHERE content_tsv IS NULL) END AS nulls,
       i.indisvalid AS is_valid,
       pg_get_indexdef(c.oid) AS indexdef
  FROM (VALUES ('decisions', 'decisions_content_tsv_idx'),
               ('issues',    'issues_content_tsv_idx')) AS t(tbl, name)
  LEFT JOIN pg_class c ON c.relname = t.name
  LEFT JOIN pg_index i ON i.indexrelid = c.oid;
