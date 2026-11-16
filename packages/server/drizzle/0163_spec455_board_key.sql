-- spec-455 t-2 (dec-2, dec-3; ac-11, ac-15, ac-16, ac-17) — the board key: one manual
-- order for every Spec on a Memex's board, plus who placed it last.
--
-- WHAT THIS FILE DOES, in order:
--   1. documents gains `board_key text COLLATE "C"` and four placement-attribution
--      columns (placed_by_user_id, placed_by_name, placed_at, placed_channel), all
--      nullable. The column-level "C" collation makes every ORDER BY, max() and index on
--      the key compare BYTES — the order `@memex/shared`'s board-key module defines — with
--      no per-query COLLATE to forget. placed_by_user_id carries no FK, like
--      grounded_by_user_id (0112) and archived_by_user_id (0131); placed_by_name is the
--      std-32 denormalised snapshot; placed_channel is CHECKed against the std-32 channel
--      vocabulary. Placement (t-3) fills the four; nothing here writes them.
--   2. `board_key_after(k)`: the SQL twin of `keyBetween(k, null)` — the append rule,
--      one unit above k at fixed width (at least 5 digits), so appends never grow keys —
--      and 'V' (= keyBetween(null, null)) for an empty board. IMMUTABLE and table-free.
--      It validates exactly as the TS does (base-62, no trailing '0', at most 256
--      characters in and out) and raises 22023 where the TS throws a RangeError.
--   3. The seed backfill (dec-2): every Spec of every Memex, archived included, gets
--      `boardSeedKey(n)` from a per-Memex row_number() n, in the bands done, verify,
--      build, specify, draft (any other status after draft), oldest created_at first
--      within a band, then id. That reversed every column (before spec-455 the board
--      listed newest first), so 0165 RE-SEEDS every Spec newest created_at first within
--      a band (dec-2 revised). 0165 runs after this file on every database; this SQL is
--      left exactly as int ran it. The key expression is the one board-key.ts documents:
--      seeds start mid-space ('V001V' for n = 1), leaving as much room for prepends
--      above the first Spec as for appends below the last. A guard refuses n ≥ 31·62³
--      before the UPDATE runs, because the SQL wraps silently where boardSeedKey throws.
--   4. Three CHECKs, all NOT VALID here and VALIDATEd by 0164:
--      documents_spec_has_board_key (doc_type <> 'spec' OR board_key IS NOT NULL);
--      documents_board_key_valid (every key is in the generator's grammar and at most
--      256 characters — one malformed key would otherwise become its Memex's max and
--      make every later insert or move into that Memex raise); and the placed_channel
--      vocabulary.
--   5. A BEFORE INSERT trigger gives a key-less Spec the bottom key of its Memex,
--      `board_key_after(max(board_key))`, whatever code path inserts it — services,
--      seeds, test helpers, raw SQL. Without it the CHECK would refuse every existing
--      insert path. An explicit key is kept. Two concurrent inserts can compute the
--      same key; that is accepted (ties break on id, dec-1, and there is deliberately
--      no unique index).
--   6. The partial index (memex_id, board_key) WHERE doc_type = 'spec' serves that
--      max() and t-3's top / bottom / neighbour lookups; non-Spec writes pay nothing.
--   7. `move_doc` (0094) is replaced. Its body is byte-for-byte 0094's except the one
--      UPDATE that flips memex_id, which now also sets a Spec's board_key to the
--      TARGET Memex's bottom key. It is computed in that same statement, inside the
--      SECURITY DEFINER function's one transaction, from the target's rows — never
--      under the source tenant, and the row is never in either Memex without a key.
--      The same UPDATE clears a Spec's four placed_* columns: the system assigned the
--      new position, so nobody placed it there.
--
-- ── STD-39, LOCK PROFILE ──
--   apply-hand-migrations.mjs runs a file's statements in ONE transaction, and locks
--   accumulate until COMMIT. The first ADD COLUMN takes ACCESS EXCLUSIVE on documents
--   and it is held to the end of this file, so documents is unreadable for the whole
--   file. Only bounded work happens under it:
--   • ADD COLUMN ×5: nullable, no default, no inline FK — catalogue-only, no rewrite.
--   • The backfill UPDATE writes one new tuple per Spec row (low thousands across all
--     Memexes in prod; the largest Memex holds hundreds). It runs BEFORE the index
--     exists, so the only index maintenance is the existing indexes'. The window sort
--     is over the Spec rows only.
--   • The three CHECKs are NOT VALID: catalogue-only, no scan. Their VALIDATE (a full
--     scan) is 0164, its own transaction, under SHARE UPDATE EXCLUSIVE, which blocks
--     neither reads nor writes — inside this file it would scan under the ACCESS
--     EXCLUSIVE already held (the 0161/0162 split).
--   • CREATE INDEX is PLAIN, not CONCURRENTLY, following 0131: CONCURRENTLY cannot run
--     inside the runner's transaction (it would have to go out-of-band like 0138/0145),
--     and documents is bounded by the number of docs across all Memexes, a build of
--     milliseconds over the Spec rows the partial predicate keeps. We hold ACCESS
--     EXCLUSIVE already, so CONCURRENTLY would buy nothing inside this file anyway.
--   • CREATE FUNCTION / CREATE TRIGGER / CREATE OR REPLACE move_doc: catalogue-only.
--   • lock_timeout bounds the wait for every lock (as 0160/0161): if live traffic
--     holds documents for 5s the file fails fast and the next deploy retries.
--   • Lock order: documents is the only table locked. move_doc's replacement locks no
--     table at creation.
--   The e2e cold-template build pipes each file through `psql -f` in autocommit, where
--   SET LOCAL only warns and each statement commits alone. Every statement here is
--   still correct one at a time: the guard and backfill precede the CHECK, and the
--   trigger exists before any later insert.
--
-- ── WRITE-PATH COST (std-39) ──
--   Every INSERT into documents now runs the trigger. For a non-Spec row it is one
--   comparison. For a key-less Spec it is one max() over that Memex's Specs, which the
--   new partial index serves: the planner may read it as a backward scan stopping at
--   the first row, or (as it chose on a small local table) aggregate over the index
--   range for memex_id = $1 — either way bounded by that one Memex's Spec count (the
--   largest holds hundreds), never a scan of other Memexes or other doc types. Plus
--   the key arithmetic on one short string. UPDATEs fire nothing.
--
-- ── RLS (std-36) — WHY THE TRIGGER IS SECURITY INVOKER ──
--   The trigger's max() must see exactly the inserting Memex's Specs. It does, without
--   SECURITY DEFINER:
--   • As the runtime role memex_app (RLS-subject, ENABLE never FORCE), the documents
--     policy's USING clause filters the max() to rows whose memex_id equals the
--     app.memex_id GUC. The row being inserted must ALSO pass the policy's WITH CHECK
--     (memex_id = app.memex_id), which Postgres evaluates after BEFORE ROW triggers.
--     So every insert that can commit has app.memex_id = NEW.memex_id, and the max()
--     it ran saw precisely that Memex's rows. An insert under another (or no) tenant
--     computes a key from the wrong view, then fails the WITH CHECK and never lands.
--   • As the table owner (migrations, move_doc, local dev, the owner test suite), RLS
--     does not apply and the max() sees the real rows; the WHERE memex_id filter scopes
--     it.
--   SECURITY DEFINER would add nothing for a committed row and would hand memex_app a
--   function that reads across the tenant wall, so the trigger stays INVOKER. It and
--   board_key_after pin search_path regardless (public, pg_temp). Proven under the
--   restricted role by board-key-trigger.spec-455.rls-restricted.test.ts.
--
-- ── MIGRATION TESTS ──
--   board-key-migration.spec-455.integration.test.ts executes this file's guard and
--   backfill statements (found by content) inside a rolled-back transaction, so the
--   statements the tests prove are the statements that ship.
--
-- Revert: drizzle/reverts/0163_spec455_board_key.revert.sql (covers 0164 too).

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint

ALTER TABLE "documents" ADD COLUMN IF NOT EXISTS "board_key" text COLLATE "C";
--> statement-breakpoint

ALTER TABLE "documents" ADD COLUMN IF NOT EXISTS "placed_by_user_id" uuid;
--> statement-breakpoint

ALTER TABLE "documents" ADD COLUMN IF NOT EXISTS "placed_by_name" text;
--> statement-breakpoint

ALTER TABLE "documents" ADD COLUMN IF NOT EXISTS "placed_at" timestamp with time zone;
--> statement-breakpoint

ALTER TABLE "documents" ADD COLUMN IF NOT EXISTS "placed_channel" text;
--> statement-breakpoint

-- keyBetween(k, null) in SQL — the append rule of packages/shared/src/board-key.ts
-- (`after`; see OPEN ENDS there). k is padded with '0' to at least 5 digits (which
-- keeps its value); its STEP PREFIX runs up to and including the first digit that is
-- not 'z', and is never narrower than 5. That prefix is incremented by one unit with
-- carry, and a result ending in '0' (only after a carry) takes '1' as its last digit.
-- Only an all-'z' key has no larger prefix; it extends to k || '1'. So appends stay at
-- 5 characters, and an append after a long key comes back to 5 instead of inheriting
-- its width. NULL is the empty board: keyBetween(null, null) = 'V'.
CREATE OR REPLACE FUNCTION board_key_after(k text)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
PARALLEL SAFE
SET search_path = public, pg_temp
AS $$
DECLARE
  digits constant text := '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
  w      integer;
  padded text;
  i      integer;
  result text;
BEGIN
  IF k IS NULL THEN
    RETURN 'V';
  END IF;
  IF length(k) > 256 THEN
    RAISE EXCEPTION 'Board key too long: % characters (at most 256)', length(k)
      USING ERRCODE = '22023';
  END IF;
  IF (k COLLATE "C") !~ '^[0-9A-Za-z]*[1-9A-Za-z]$' THEN
    RAISE EXCEPTION 'Not a board key: % (expected base-62 digits 0-9A-Za-z, not ending in "0")', k
      USING ERRCODE = '22023';
  END IF;
  padded := rpad(k, greatest(length(k), 5), '0');
  -- The step prefix: through the first digit that is not 'z', at least 5 wide.
  i := length(substring(padded COLLATE "C" from '^z*')) + 1;
  IF i > length(padded) THEN
    result := k || '1';
  ELSE
    w := greatest(5, i);
    padded := left(padded, w);
    -- The rightmost digit of the prefix that is not 'z' takes the carry; it is at
    -- position i at the latest.
    i := w;
    WHILE substr(padded, i, 1) = 'z' LOOP
      i := i - 1;
    END LOOP;
    result := left(padded, i - 1)
           || substr(digits, strpos(digits, substr(padded, i, 1)) + 1, 1)
           || repeat('0', w - i);
    IF right(result, 1) = '0' THEN
      result := left(result, w - 1) || '1';
    END IF;
  END IF;
  IF length(result) > 256 THEN
    RAISE EXCEPTION 'Board key too long: the gap needs % characters (at most 256); re-key a neighbour', length(result)
      USING ERRCODE = '22023';
  END IF;
  RETURN result;
END;
$$;
--> statement-breakpoint

-- Seed guard: boardSeedKey holds 0 <= n < 31·62³ (seeds start mid-space at 'V000V');
-- the SQL expression below wraps silently past it, so refuse instead (no Memex is
-- anywhere near 7,388,168 Specs).
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM "documents"
     WHERE "doc_type" = 'spec'
     GROUP BY "memex_id"
    HAVING count(*) >= 7388168
  ) THEN
    RAISE EXCEPTION 'board key seed overflow: a Memex holds 31*62^3 or more Specs';
  END IF;
END;
$$;
--> statement-breakpoint

UPDATE "documents" AS d
SET "board_key" =
      substr('0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz', ((seed.n + 7388168) / 238328)::int % 62 + 1, 1)
   || substr('0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz', ((seed.n + 7388168) / 3844)::int % 62 + 1, 1)
   || substr('0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz', ((seed.n + 7388168) / 62)::int % 62 + 1, 1)
   || substr('0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz', ((seed.n + 7388168) % 62)::int + 1, 1)
   || 'V'
FROM (
  SELECT "id",
         row_number() OVER (
           PARTITION BY "memex_id"
           ORDER BY CASE "status"
                      WHEN 'done'    THEN 0
                      WHEN 'verify'  THEN 1
                      WHEN 'build'   THEN 2
                      WHEN 'specify' THEN 3
                      WHEN 'draft'   THEN 4
                      ELSE 5
                    END,
                    "created_at",
                    "id"
         ) AS n
    FROM "documents"
   WHERE "doc_type" = 'spec'
) AS seed
WHERE d."id" = seed."id";
--> statement-breakpoint

ALTER TABLE "documents" DROP CONSTRAINT IF EXISTS "documents_spec_has_board_key";
--> statement-breakpoint

ALTER TABLE "documents"
  ADD CONSTRAINT "documents_spec_has_board_key"
  CHECK ("doc_type" <> 'spec' OR "board_key" IS NOT NULL)
  NOT VALID;
--> statement-breakpoint

-- Every key in the column is one board_key_after accepts. One malformed row — a byte
-- above 'z' sorts above every real key — would become its Memex's max() and make every
-- later Spec insert or move into that Memex raise 22023. The C collation makes the
-- regex ranges byte ranges.
ALTER TABLE "documents" DROP CONSTRAINT IF EXISTS "documents_board_key_valid";
--> statement-breakpoint

ALTER TABLE "documents"
  ADD CONSTRAINT "documents_board_key_valid"
  CHECK ("board_key" IS NULL OR (length("board_key") <= 256
         AND ("board_key" COLLATE "C") ~ '^[0-9A-Za-z]*[1-9A-Za-z]$'))
  NOT VALID;
--> statement-breakpoint

ALTER TABLE "documents" DROP CONSTRAINT IF EXISTS "documents_placed_channel_valid";
--> statement-breakpoint

ALTER TABLE "documents"
  ADD CONSTRAINT "documents_placed_channel_valid"
  CHECK ("placed_channel" IN ('rest_ui', 'mcp', 'in_app_agent', 'server'))
  NOT VALID;
--> statement-breakpoint

-- A key-less Spec lands at the bottom of its Memex. SECURITY INVOKER on purpose: see
-- the RLS note in the header.
CREATE OR REPLACE FUNCTION documents_assign_board_key()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.doc_type = 'spec' AND NEW.board_key IS NULL THEN
    NEW.board_key := board_key_after((
      SELECT max(board_key)
        FROM documents
       WHERE memex_id = NEW.memex_id
         AND doc_type = 'spec'
    ));
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint

DROP TRIGGER IF EXISTS "documents_assign_board_key" ON "documents";
--> statement-breakpoint

CREATE TRIGGER "documents_assign_board_key"
  BEFORE INSERT ON "documents"
  FOR EACH ROW
  EXECUTE FUNCTION documents_assign_board_key();
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS "documents_spec_board_key_idx"
  ON "documents" ("memex_id", "board_key")
  WHERE "doc_type" = 'spec';
--> statement-breakpoint

-- 0094's move_doc, unchanged but for the UPDATE that moves the row: a Spec also takes
-- the TARGET Memex's bottom key there, and loses its placement attribution. The
-- subquery reads the target's Specs with owner privileges (SECURITY DEFINER), before
-- the moved row joins them.
CREATE OR REPLACE FUNCTION move_doc(
  p_doc_id        uuid,
  p_from_memex_id uuid,
  p_to_memex_id   uuid,
  p_user_id       uuid
)
RETURNS TABLE (
  new_handle            text,
  revoked_share_tokens  integer,
  removed_decision_deps integer,
  removed_task_deps     integer
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_doc_type   text;
  v_handle     text;
  v_prefix     text;
  v_attempt    integer := 0;
  v_done       boolean := false;
BEGIN
  IF p_from_memex_id = p_to_memex_id THEN
    RAISE EXCEPTION 'source and target memex must differ' USING ERRCODE = 'MX003';
  END IF;

  -- Lock the doc in the source memex; 404 if it isn't there.
  SELECT doc_type INTO v_doc_type
    FROM documents
   WHERE id = p_doc_id AND memex_id = p_from_memex_id
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'document % not found in source memex', p_doc_id USING ERRCODE = 'MX001';
  END IF;

  -- Authorization: the caller must be allowed in BOTH source and target Memex.
  -- (memexes / namespaces / org_memberships are not RLS-scoped tables.)
  IF NOT _memex_member(p_from_memex_id, p_user_id) THEN
    RAISE EXCEPTION 'not authorized in source memex' USING ERRCODE = 'MX002';
  END IF;
  IF NOT _memex_member(p_to_memex_id, p_user_id) THEN
    RAISE EXCEPTION 'not authorized in target memex' USING ERRCODE = 'MX002';
  END IF;

  -- Per doc-30 / spec-105: specs → spec-N, standards → std-N, everything else → doc-N.
  v_prefix := CASE v_doc_type WHEN 'spec' THEN 'spec' WHEN 'standard' THEN 'std' ELSE 'doc' END;

  -- Re-mint the handle in the TARGET memex. The MAX+1 read is racy against a
  -- concurrent create/move into the same memex; retry on the unique violation
  -- (documents_memex_id_handle_unique). Owner-context read sees the real target
  -- rows (the app role would be RLS-filtered to the source and mint wrong).
  WHILE NOT v_done LOOP
    v_attempt := v_attempt + 1;
    SELECT v_prefix || '-' || (
             coalesce(max(cast(substring(handle from (v_prefix || '-([0-9]+)')) as integer)), 0) + 1
           )
      INTO v_handle
      FROM documents
     WHERE memex_id = p_to_memex_id;
    BEGIN
      -- spec-455 (dec-2, ac-17): a Spec takes the TARGET's bottom key in this same
      -- statement; a key from the source Memex's order would land it arbitrarily.
      -- The system assigned that position, so nobody placed it there: the placement
      -- attribution (dec-3) is cleared rather than left naming a placer of the old one.
      UPDATE documents
         SET memex_id = p_to_memex_id, handle = v_handle,
             board_key = CASE WHEN v_doc_type = 'spec'
                              THEN board_key_after((
                                     SELECT max(t.board_key)
                                       FROM documents t
                                      WHERE t.memex_id = p_to_memex_id
                                        AND t.doc_type = 'spec'
                                   ))
                              ELSE board_key
                         END,
             placed_by_user_id = CASE WHEN v_doc_type = 'spec' THEN NULL ELSE placed_by_user_id END,
             placed_by_name    = CASE WHEN v_doc_type = 'spec' THEN NULL ELSE placed_by_name END,
             placed_at         = CASE WHEN v_doc_type = 'spec' THEN NULL ELSE placed_at END,
             placed_channel    = CASE WHEN v_doc_type = 'spec' THEN NULL ELSE placed_channel END
       WHERE id = p_doc_id;
      v_done := true;
    EXCEPTION WHEN unique_violation THEN
      IF v_attempt >= 25 THEN
        RAISE;  -- give up after persistent contention rather than spin forever
      END IF;
    END;
  END LOOP;

  -- Re-point every doc-scoped artifact carrying a denormalised memex_id (dec-2).
  -- doc_comments covers ALL comment targets via the denormalised doc_id (dec-3).
  -- standard_clauses holds a Standard doc's body (matters for the dedupe merge,
  -- where personal Memexes carry seeded default Standards).
  UPDATE standard_clauses SET memex_id = p_to_memex_id WHERE doc_id     = p_doc_id;
  UPDATE doc_comments  SET memex_id = p_to_memex_id WHERE doc_id        = p_doc_id;
  UPDATE decisions     SET memex_id = p_to_memex_id WHERE doc_id        = p_doc_id;
  UPDATE tasks         SET memex_id = p_to_memex_id WHERE doc_id        = p_doc_id;
  UPDATE acs           SET memex_id = p_to_memex_id WHERE brief_id      = p_doc_id;
  UPDATE issues        SET memex_id = p_to_memex_id WHERE doc_id        = p_doc_id;
  UPDATE doc_members   SET memex_id = p_to_memex_id WHERE doc_id        = p_doc_id;
  UPDATE doc_assignees SET memex_id = p_to_memex_id WHERE doc_id        = p_doc_id;
  UPDATE document_tags SET memex_id = p_to_memex_id WHERE document_id   = p_doc_id;
  UPDATE clause_refs   SET memex_id = p_to_memex_id WHERE source_doc_id = p_doc_id;
  -- doc_sections, conversations, messages, ac_parent_links, task_satisfies_ac
  -- carry no memex_id — they follow via their FK chain to the moved rows.

  -- Any dep edge that now straddles two memexes is structurally invalid (the
  -- blocked party can't see the blocker across the tenant wall). Silent-delete,
  -- return the counts so the UI can surface a toast. Whole-Spec moves keep
  -- intra-Spec edges intact; only edges to OTHER specs left behind can straddle.
  WITH del AS (
    DELETE FROM decision_deps dd
     USING tasks w, decisions d
     WHERE dd.task_id = w.id AND dd.decision_id = d.id
       AND w.memex_id <> d.memex_id
       AND (w.doc_id = p_doc_id OR d.doc_id = p_doc_id)
    RETURNING 1
  ) SELECT count(*) INTO removed_decision_deps FROM del;

  WITH del AS (
    DELETE FROM task_deps wd
     USING tasks w1, tasks w2
     WHERE wd.task_id = w1.id AND wd.depends_on_id = w2.id
       AND w1.memex_id <> w2.memex_id
       AND (w1.doc_id = p_doc_id OR w2.doc_id = p_doc_id)
    RETURNING 1
  ) SELECT count(*) INTO removed_task_deps FROM del;

  -- Public share URLs are source-scoped and would break after the move; revoke them.
  WITH upd AS (
    UPDATE share_tokens SET revoked = TRUE
     WHERE document_id = p_doc_id AND revoked = FALSE
    RETURNING 1
  ) SELECT count(*) INTO revoked_share_tokens FROM upd;

  new_handle := v_handle;
  RETURN NEXT;
END;
$$;
--> statement-breakpoint

-- CREATE OR REPLACE keeps 0094's owner and grants; restated so this file alone states
-- the posture: memex_app may CALL the move, nothing more.
REVOKE ALL ON FUNCTION move_doc(uuid, uuid, uuid, uuid) FROM PUBLIC;
--> statement-breakpoint

GRANT EXECUTE ON FUNCTION move_doc(uuid, uuid, uuid, uuid) TO memex_app;
