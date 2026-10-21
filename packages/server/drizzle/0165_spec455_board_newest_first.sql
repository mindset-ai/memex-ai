-- spec-455 t-9 (dec-2 revised, dec-5; ac-7, ac-11, ac-16, ac-17, ac-25) — the board
-- starts newest first, and a new Spec lands at the top of its own column.
--
-- WHY. 0163 seeded each band OLDEST created first, which reversed every column of the
-- board: before spec-455 the board listed newest first. dec-2 is revised to seed newest
-- first. And with a newest-first seed, a new Spec keyed at the bottom of the Memex
-- (0163's trigger) would appear under the oldest Spec of its column, unlike the old
-- board, so dec-5 moves it to the top of the column it is created in.
--
-- WHAT THIS FILE DOES, in order:
--   1. `board_key_before(k)`: the SQL twin of `keyBetween(null, k)` — the prepend rule of
--      @memex/shared's board-key module (`before`; see OPEN ENDS there): k is padded with
--      '0' to at least 5 digits, its STEP PREFIX runs through the first digit that is not
--      '0' (never narrower than 5), and that prefix steps down one unit with borrow; a
--      result ending in '0' steps down once more, so it is never a prefix of k. Only a
--      prefix at the floor of its width ('0…01') has no smaller value; it extends to that
--      many zeros + 'z'. NULL is the empty board: 'V'.
--   2. `board_key_between(a, b)`: the SQL twin of `keyBetween(a, b)`, all of it. NULL ends
--      are open: (NULL, NULL) is 'V', (a, NULL) is board_key_after(a), (NULL, b) is
--      board_key_before(b). With both ends it is the in-gap midpoint, ported from the TS
--      `between` step for step: copy the shared prefix; while the parting digits are
--      adjacent, descend under a's digit into the open-topped sub-gap (so the result is
--      never a prefix of b); then the midpoint digit, which is never '0'. A tie (a = b)
--      is the gap of keys that extend a: its midpoint, a || 'V'. Both functions validate
--      exactly as the TS does — base-62, no trailing '0', at most 256 characters in and
--      out, a <= b as bytes — and raise 22023 wherever the TS throws a RangeError.
--      IMMUTABLE, table-free, SECURITY INVOKER, search_path pinned (public, pg_temp), as
--      board_key_after. Parity with the TS is proven over a corpus of a few thousand pairs
--      by board-key-migration.spec-455.integration.test.ts (ac-25).
--   3. The re-seed (dec-2 revised): every Spec of every Memex, archived included, placed
--      or not, gets `boardSeedKey(n)` from a per-Memex row_number() n — the SAME key
--      expression as 0163 (seeds mid-space from 'V001V') — in the bands done, verify,
--      build, specify, draft (any other status after draft), NEWEST created_at first
--      within a band, then id. 0163's overflow guard is repeated first. On int this
--      overwrites 0163's reversed seed and every drag made since; on prod 0163 and 0165
--      run back to back, so prod never shows the reversed board.
--      The same UPDATE clears all four placed_* columns on every re-seeded row: each
--      position is now system-assigned, so nobody placed a Spec there, and attribution
--      left behind would name a placer of a position that no longer exists (as move_doc
--      clears it, 0163).
--   4. `documents_assign_board_key()` gets dec-5's rule. For a Spec inserted with no key:
--        F = the first Spec (by board_key, id) of the new row's Memex with the new row's
--            status; the new key goes in the gap directly above F's key, between it and
--            P = the largest key in that Memex below F's (NULL when F's key is the
--            smallest), i.e. board_key_between(P, F). The new Spec therefore sorts before
--            every Spec of its phase and after every Spec that preceded that phase's
--            first Spec: it tops its column without outranking work in other phases.
--        No Spec has that status: unchanged — board_key_after(max), the bottom key.
--      An explicit key is still kept. The trigger itself is not re-created: 0163's
--      documents_assign_board_key trigger calls the function by name.
--
--   TIES. P is taken as the largest key STRICTLY below F's, not the row immediately
--   before F in (board_key, id) order. The two are the same row unless a Spec of another
--   phase is tied with F on its key and precedes it by id — then the immediate
--   predecessor's key equals F's, and no key lies strictly between them: between(k, k)
--   is k || 'V', which sorts AFTER F and would land the new Spec below the top of its
--   column. Taking the gap below the tied key keeps the user-visible promise (the top of
--   its own column, before F and every Spec of its phase) and never fails; the only
--   cost is that the new Spec also sorts before the other-phase Specs tied with F, which
--   no column shows (a column lists only its own phase). Ties come only from concurrent
--   placements into one gap (dec-1), so this is rare.
--
--   THE CAP. board_key_between raises 22023 when the gap above F needs more than 256
--   characters (a gap narrowed by ~1,300 drops at one spot, or F a 256-wide '0…01'). The
--   insert must not fail, so the trigger catches exactly that SQLSTATE and falls back to
--   the bottom key, board_key_after(max) — the pre-dec-5 rule, which every insert path
--   already relied on. The Spec lands at the bottom of the board; a drag puts it anywhere
--   (placement re-keys a neighbour when a gap is exhausted). Stored keys all satisfy
--   documents_board_key_valid, so the cap is the only 22023 the call can raise. The
--   fallback itself can raise only if the Memex's max is 'z' × 256, exactly as 0163's
--   trigger could.
--
-- ── STD-39, LOCK PROFILE ──
--   apply-hand-migrations.mjs runs a file's statements in ONE transaction, and locks
--   accumulate until COMMIT.
--   • CREATE OR REPLACE FUNCTION ×3: catalogue-only, no table lock.
--   • The guard: one aggregate over the Spec rows under ACCESS SHARE.
--   • The re-seed UPDATE takes ROW EXCLUSIVE on documents — which blocks no reads and no
--     inserts — and a row lock on every Spec row, held to COMMIT, writing one new tuple
--     per Spec row (low thousands across all Memexes in prod; the largest Memex holds
--     hundreds). board_key is indexed (documents_spec_board_key_idx, 0163), so no update
--     is HOT and each touches every documents index once: bounded by the Spec count, a
--     matter of milliseconds to low seconds. While it runs, an edit to a Spec row (a title,
--     a status, a drag) waits for COMMIT; non-Spec documents are not touched. The window
--     sort is over the Spec rows only.
--   • No ACCESS EXCLUSIVE anywhere: unlike 0163, nothing here alters the table.
--   • lock_timeout bounds every wait (as 0163): if a live transaction holds a Spec row
--     for 5s the file fails fast, rolls back whole, and the next deploy retries.
--   • Lock order: documents is the only table locked.
--   • A Spec INSERTED while the re-seed runs is not in the UPDATE's snapshot. It keeps
--     the key its trigger computed (whichever function body its transaction saw) — a
--     valid key, at the bottom of the board or the top of its column — and is never
--     lost or unkeyed. Spec creation is human-rate, so this is a vanishingly small window.
--   The e2e cold-template build pipes each file through `psql -f` in autocommit, where
--   SET LOCAL only warns and each statement commits alone. Every statement here is still
--   correct one at a time: the key functions exist before the trigger function that calls
--   them, and the guard precedes the re-seed.
--
-- ── WRITE-PATH COST (std-39) ──
--   Every INSERT into documents still runs the trigger. For a non-Spec row, or a Spec with
--   a key, it is one comparison. For a key-less Spec it is TWO lookups, both on the
--   partial index (memex_id, board_key) WHERE doc_type = 'spec':
--     • F: min(board_key) for that Memex AND status. The index has no status column, so
--       the planner walks that Memex's index range in key order, filtering on status,
--       until the first match (or aggregates the range) — bounded by that one Memex's
--       Spec count (hundreds at most), never another Memex or another doc type. A Draft
--       or Specify Spec, the phases Specs are created in, sits near the END of the order,
--       so this is the longer walk; at hundreds of rows it is microseconds, and an index
--       with status in it would be one more index for every documents write to maintain
--       for no measurable gain.
--     • P: max(board_key) below F's key — a backward index scan from F, stopping at the
--       first row. (Or, for an empty phase, max(board_key) as before.)
--   Plus the key arithmetic on short strings, and the entry into one plpgsql EXCEPTION
--   block (a subtransaction that writes nothing, so it is never assigned an XID). UPDATEs
--   fire nothing, as before.
--
-- ── RLS (std-36) — WHY THE TRIGGER STAYS SECURITY INVOKER ──
--   0163's argument holds unchanged for the new lookups: as the runtime role memex_app
--   (RLS-subject, ENABLE never FORCE), the documents policy's USING clause filters F, P
--   and the bottom-key max() to rows whose memex_id equals the app.memex_id GUC, and the
--   inserted row must ALSO pass the policy's WITH CHECK (memex_id = app.memex_id), which
--   Postgres evaluates after BEFORE ROW triggers. So every insert that can commit has
--   app.memex_id = NEW.memex_id, and every lookup it ran saw precisely that Memex's rows;
--   an insert under another (or no) tenant computes a key from the wrong view, then fails
--   the WITH CHECK and never lands. As the table owner (migrations, move_doc, local dev,
--   the owner test suite) RLS does not apply and the WHERE memex_id filter scopes each
--   lookup. SECURITY DEFINER would add nothing for a committed row and would hand
--   memex_app a function reading across the tenant wall. Proven under the restricted
--   role by board-key-trigger.spec-455.rls-restricted.test.ts, where another Memex holds
--   rows that would change F, P and the empty-phase answer if the trigger saw them.
--
-- move_doc (0163) is UNCHANGED: a Spec moved in from another Memex still takes the
-- destination's bottom key (dec-5 covers new Specs only).
--
-- ── MIGRATION TESTS ──
--   board-key-migration.spec-455.integration.test.ts executes 0163's seed and then this
--   file's guard and re-seed (found by content) inside a rolled-back transaction, so the
--   statements the tests prove are the statements that ship.
--
-- Revert: drizzle/reverts/0165_spec455_board_newest_first.revert.sql.

SET LOCAL lock_timeout = '5s';
--> statement-breakpoint

-- keyBetween(null, k) in SQL — the prepend rule (`before` in board-key.ts). See item 1
-- of the header.
CREATE OR REPLACE FUNCTION board_key_before(k text)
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
  result text;
  i      integer;
  pass   integer;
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
  -- The step prefix: through the first digit that is not '0', at least 5 wide. A valid
  -- key ends in a non-'0' digit, so that digit always exists.
  w := greatest(5, length(substring(padded COLLATE "C" from '^0*')) + 1);
  result := left(padded, w);
  -- Decrement at width w, with borrow: the rightmost non-'0' digit drops by one and every
  -- digit right of it becomes 'z'. A second pass runs only when the first left a
  -- trailing '0' (the result would otherwise be a prefix of k). NULL is below zero.
  FOR pass IN 1..2 LOOP
    EXIT WHEN pass = 2 AND right(result, 1) <> '0';
    i := w;
    WHILE i >= 1 AND substr(result, i, 1) = '0' LOOP
      i := i - 1;
    END LOOP;
    IF i < 1 THEN
      result := NULL;
      EXIT;
    END IF;
    result := left(result, i - 1)
           || substr(digits, strpos(digits, substr(result, i, 1)) - 1, 1)
           || repeat('z', w - i);
  END LOOP;
  IF result IS NULL OR (result COLLATE "C") ~ '^0*$' THEN
    -- The floor of the width: extend to w zeros + 'z'.
    result := repeat('0', w) || 'z';
  END IF;
  IF length(result) > 256 THEN
    RAISE EXCEPTION 'Board key too long: the gap needs % characters (at most 256); re-key a neighbour', length(result)
      USING ERRCODE = '22023';
  END IF;
  RETURN result;
END;
$$;
--> statement-breakpoint

-- keyBetween(a, b) in SQL — the whole public function. See item 2 of the header.
CREATE OR REPLACE FUNCTION board_key_between(a text, b text)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
PARALLEL SAFE
SET search_path = public, pg_temp
AS $$
DECLARE
  digits constant text := '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
  lo     integer[] := '{}';
  hi     integer[] := '{}';
  k      text;
  i      integer;
  l      integer;
  h      integer;
  result text := '';
BEGIN
  IF b IS NULL THEN
    RETURN board_key_after(a);  -- board_key_after(NULL) is 'V' = keyBetween(null, null)
  END IF;
  IF a IS NULL THEN
    RETURN board_key_before(b);
  END IF;
  -- Validate a, then b, as the TS does (length first, then the grammar).
  FOREACH k IN ARRAY ARRAY[a, b] LOOP
    IF length(k) > 256 THEN
      RAISE EXCEPTION 'Board key too long: % characters (at most 256)', length(k)
        USING ERRCODE = '22023';
    END IF;
    IF (k COLLATE "C") !~ '^[0-9A-Za-z]*[1-9A-Za-z]$' THEN
      RAISE EXCEPTION 'Not a board key: % (expected base-62 digits 0-9A-Za-z, not ending in "0")', k
        USING ERRCODE = '22023';
    END IF;
  END LOOP;
  FOR i IN 1..length(a) LOOP
    lo := lo || (strpos(digits, substr(a, i, 1)) - 1);
  END LOOP;
  IF (a COLLATE "C") = (b COLLATE "C") THEN
    -- A tie: the gap of keys that extend a, whose top is open (62 = one past 'z').
    hi := lo || 62;
  ELSIF (a COLLATE "C") > (b COLLATE "C") THEN
    RAISE EXCEPTION 'Board keys out of order: % > %', a, b
      USING ERRCODE = '22023';
  ELSE
    FOR i IN 1..length(b) LOOP
      hi := hi || (strpos(digits, substr(b, i, 1)) - 1);
    END LOOP;
  END IF;
  -- The shared prefix (a missing digit reads as 0). lo < hi, so they part.
  i := 1;
  WHILE coalesce(lo[i], 0) = coalesce(hi[i], 0) LOOP
    result := result || substr(digits, hi[i] + 1, 1);
    i := i + 1;
  END LOOP;
  l := coalesce(lo[i], 0);
  h := hi[i];
  -- Adjacent digits: descend under lo's digit into the sub-gap below prefix || h, whose
  -- top is open, so the result is never a prefix of b.
  WHILE h - l < 2 LOOP
    result := result || substr(digits, l + 1, 1);
    i := i + 1;
    l := coalesce(lo[i], 0);
    h := 62;
  END LOOP;
  result := result || substr(digits, (l + h) / 2 + 1, 1);
  IF length(result) > 256 THEN
    RAISE EXCEPTION 'Board key too long: the gap needs % characters (at most 256); re-key a neighbour', length(result)
      USING ERRCODE = '22023';
  END IF;
  RETURN result;
END;
$$;
--> statement-breakpoint

-- Seed guard (0163's): boardSeedKey holds 0 <= n < 31·62³; the SQL expression below
-- wraps silently past it, so refuse instead.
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
   || 'V',
    "placed_by_user_id" = NULL,
    "placed_by_name"    = NULL,
    "placed_at"         = NULL,
    "placed_channel"    = NULL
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
                    "created_at" DESC,
                    "id"
         ) AS n
    FROM "documents"
   WHERE "doc_type" = 'spec'
) AS seed
WHERE d."id" = seed."id";
--> statement-breakpoint

-- dec-5: a key-less Spec lands at the top of its own column; an empty phase still takes
-- the bottom key. SECURITY INVOKER on purpose: see the RLS note in the header.
CREATE OR REPLACE FUNCTION documents_assign_board_key()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_first text COLLATE "C";  -- F's key: the top of the new Spec's own column
  v_prev  text COLLATE "C";  -- the largest key below F's
  v_key   text;
BEGIN
  IF NEW.doc_type = 'spec' AND NEW.board_key IS NULL THEN
    SELECT min(board_key) INTO v_first
      FROM documents
     WHERE memex_id = NEW.memex_id
       AND doc_type = 'spec'
       AND status = NEW.status;
    IF v_first IS NOT NULL THEN
      SELECT max(board_key) INTO v_prev
        FROM documents
       WHERE memex_id = NEW.memex_id
         AND doc_type = 'spec'
         AND board_key < v_first;
      BEGIN
        v_key := board_key_between(v_prev, v_first);
      EXCEPTION WHEN invalid_parameter_value THEN
        v_key := NULL;  -- the gap above F needs over 256 characters: the bottom key below
      END;
    END IF;
    IF v_key IS NULL THEN
      v_key := board_key_after((
        SELECT max(board_key)
          FROM documents
         WHERE memex_id = NEW.memex_id
           AND doc_type = 'spec'
      ));
    END IF;
    NEW.board_key := v_key;
  END IF;
  RETURN NEW;
END;
$$;
